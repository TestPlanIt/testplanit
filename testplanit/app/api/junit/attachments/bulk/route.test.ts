import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/server/auth", () => ({
  authOptions: {},
  getServerAuthSession: vi.fn(),
}));

vi.mock("~/lib/api-token-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: vi.fn(),
}));

vi.mock("~/lib/db", () => ({
  baseDb: {
    jUnitTestResult: { findMany: vi.fn() },
    attachments: { create: vi.fn() },
  },
}));

const mockS3Send = vi.fn().mockResolvedValue({});
vi.mock("~/lib/s3Client", () => ({
  getS3Client: () => ({ send: mockS3Send }),
}));
vi.mock("@aws-sdk/client-s3", () => ({
  PutObjectCommand: vi.fn(function (this: any, input: unknown) {
    this.input = input;
  }),
}));

import { PutObjectCommand } from "@aws-sdk/client-s3";
import { authenticateRequest } from "~/lib/api-token-auth";
import { baseDb } from "~/lib/db";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { getServerAuthSession } from "~/server/auth";
import { POST } from "./route";

const session = { user: { id: "user-1" } };

const file = (name: string) =>
  new File([new Blob(["content"], { type: "text/plain" })], name, {
    type: "text/plain",
  });

function request(
  files: File[],
  mappings: Array<{ fileName: string; junitTestResultId: number }>
): NextRequest {
  const formData = new FormData();
  for (const f of files) formData.append("files", f);
  formData.append("mappings", JSON.stringify(mappings));
  return {
    formData: async () => formData,
    headers: new Headers(),
    method: "POST",
  } as unknown as NextRequest;
}

const result = (id: number, projectId: number) => ({
  id,
  testSuite: { testRun: { projectId } },
});

describe("POST /api/junit/attachments/bulk", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.AWS_BUCKET_NAME = "test-bucket";
    (getServerAuthSession as any).mockResolvedValue(session);
    (authenticateRequest as any).mockResolvedValue({
      authenticated: true,
      user: { userId: "user-1", access: "USER" },
    });
    (userHasAreaPermission as any).mockResolvedValue(true);
    (baseDb.jUnitTestResult.findMany as any).mockResolvedValue([result(5, 10)]);
    (baseDb.attachments.create as any).mockImplementation(async () => ({
      id: 99,
    }));
  });

  it("returns 401 without a session or a valid token", async () => {
    (authenticateRequest as any).mockResolvedValue({
      authenticated: false,
      error: "Unauthorized",
      status: 401,
    });
    const response = await POST(
      request([file("a.txt")], [{ fileName: "a.txt", junitTestResultId: 5 }])
    );
    expect(response.status).toBe(401);
  });

  it("returns 403 for a read-only API token", async () => {
    (authenticateRequest as any).mockResolvedValue({
      authenticated: false,
      error: "Token is read-only; write operations are not permitted.",
      errorCode: "READ_ONLY_TOKEN",
      status: 403,
    });
    const response = await POST(
      request([file("a.txt")], [{ fileName: "a.txt", junitTestResultId: 5 }])
    );
    expect(response.status).toBe(403);
    expect(mockS3Send).not.toHaveBeenCalled();
  });

  it("only counts results whose run is outside the trash", async () => {
    await POST(
      request([file("a.txt")], [{ fileName: "a.txt", junitTestResultId: 5 }])
    );
    expect(baseDb.jUnitTestResult.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: { in: [5] },
          testSuite: {
            testRun: { isDeleted: false, project: { isDeleted: false } },
          },
        },
      })
    );
  });

  it("refuses the whole upload when the user cannot add or edit runs in one of the projects", async () => {
    (baseDb.jUnitTestResult.findMany as any).mockResolvedValue([
      result(5, 10),
      result(6, 11),
    ]);
    (userHasAreaPermission as any).mockImplementation(
      async (_u: string, projectId: number) => projectId === 10
    );

    const response = await POST(
      request(
        [file("a.txt"), file("b.txt")],
        [
          { fileName: "a.txt", junitTestResultId: 5 },
          { fileName: "b.txt", junitTestResultId: 6 },
        ]
      )
    );

    expect(response.status).toBe(403);
    expect(userHasAreaPermission).toHaveBeenCalledWith(
      "user-1",
      11,
      "TestRuns",
      "canAddEdit"
    );
    expect(mockS3Send).not.toHaveBeenCalled();
    expect(baseDb.attachments.create).not.toHaveBeenCalled();
  });

  // The route writes through the unrestricted client, so the completed-run
  // lock in the access rules does not reach it.
  it("refuses the whole upload when one result belongs to a completed run", async () => {
    const completed = result(6, 10);
    (completed.testSuite.testRun as { isCompleted?: boolean }).isCompleted =
      true;
    (baseDb.jUnitTestResult.findMany as any).mockResolvedValue([
      result(5, 10),
      completed,
    ]);

    const response = await POST(
      request(
        [file("a.txt"), file("b.txt")],
        [
          { fileName: "a.txt", junitTestResultId: 5 },
          { fileName: "b.txt", junitTestResultId: 6 },
        ]
      )
    );

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("RUN_COMPLETED");
    expect(mockS3Send).not.toHaveBeenCalled();
    expect(baseDb.attachments.create).not.toHaveBeenCalled();
  });

  it("checks each project once", async () => {
    (baseDb.jUnitTestResult.findMany as any).mockResolvedValue([
      result(5, 10),
      result(6, 10),
    ]);
    await POST(
      request(
        [file("a.txt"), file("b.txt")],
        [
          { fileName: "a.txt", junitTestResultId: 5 },
          { fileName: "b.txt", junitTestResultId: 6 },
        ]
      )
    );
    expect(userHasAreaPermission).toHaveBeenCalledTimes(1);
  });

  it("reports a result in the trash or missing as not found, per file", async () => {
    (baseDb.jUnitTestResult.findMany as any).mockResolvedValue([result(5, 10)]);
    const response = await POST(
      request(
        [file("a.txt"), file("b.txt")],
        [
          { fileName: "a.txt", junitTestResultId: 5 },
          { fileName: "b.txt", junitTestResultId: 6 },
        ]
      )
    );
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.results).toEqual([
      expect.objectContaining({ fileName: "a.txt", success: true }),
      expect.objectContaining({
        fileName: "b.txt",
        success: false,
        error: "JUnit test result 6 not found",
      }),
    ]);
  });

  it("keeps the storage key free of path and special characters from the file name", async () => {
    await POST(
      request(
        [file("../../other/key?.txt")],
        [{ fileName: "../../other/key?.txt", junitTestResultId: 5 }]
      )
    );
    const input = (PutObjectCommand as any).mock.calls[0][0];
    expect(input.Key).toMatch(
      /^uploads\/attachments\/junit_5_\d+_[0-9a-f]{32}_\.\._\.\._other_key_\.txt$/
    );
  });
});
