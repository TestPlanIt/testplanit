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
    jUnitTestResult: { findFirst: vi.fn() },
    attachments: { create: vi.fn() },
  },
}));

import { authenticateRequest } from "~/lib/api-token-auth";
import { baseDb } from "~/lib/db";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { getServerAuthSession } from "~/server/auth";
import { POST } from "./route";

const session = { user: { id: "user-1" } };

const body = {
  junitTestResultId: 5,
  url: "/api/storage/uploads/attachments/a.txt",
  name: "a.txt",
  mimeType: "text/plain",
  size: 12,
};

const request = (payload: unknown = body) =>
  ({
    json: async () => payload,
    headers: new Headers(),
    method: "POST",
  }) as unknown as NextRequest;

describe("POST /api/junit/attachment", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (getServerAuthSession as any).mockResolvedValue(session);
    (authenticateRequest as any).mockResolvedValue({
      authenticated: true,
      user: { userId: "user-1", access: "USER" },
    });
    (userHasAreaPermission as any).mockResolvedValue(true);
    (baseDb.jUnitTestResult.findFirst as any).mockResolvedValue({
      id: 5,
      testSuite: { testRun: { projectId: 10 } },
    });
    (baseDb.attachments.create as any).mockResolvedValue({
      id: 1,
      size: BigInt(12),
    });
  });

  it("passes the session to the shared session-or-token check", async () => {
    const req = request();
    await POST(req);
    expect(authenticateRequest).toHaveBeenCalledWith(req, session);
  });

  it("returns 401 without a session or a valid token", async () => {
    (authenticateRequest as any).mockResolvedValue({
      authenticated: false,
      error: "Unauthorized",
      status: 401,
    });
    const response = await POST(request());
    expect(response.status).toBe(401);
    expect((await response.json()).error).toBe("Authentication required");
  });

  it("returns 403 for a read-only API token", async () => {
    (authenticateRequest as any).mockResolvedValue({
      authenticated: false,
      error: "Token is read-only; write operations are not permitted.",
      errorCode: "READ_ONLY_TOKEN",
      status: 403,
    });
    const response = await POST(request());
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("READ_ONLY_TOKEN");
    expect(baseDb.attachments.create).not.toHaveBeenCalled();
  });

  it("looks the result up through a run outside the trash", async () => {
    await POST(request());
    expect(baseDb.jUnitTestResult.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 5,
          testSuite: {
            testRun: { isDeleted: false, project: { isDeleted: false } },
          },
        },
      })
    );
  });

  it("returns 404 when the result is missing or its run is in the trash", async () => {
    (baseDb.jUnitTestResult.findFirst as any).mockResolvedValue(null);
    const response = await POST(request());
    expect(response.status).toBe(404);
    expect(baseDb.attachments.create).not.toHaveBeenCalled();
  });

  it("requires Add/Edit on Test Runs in the result's project", async () => {
    (userHasAreaPermission as any).mockResolvedValue(false);
    const response = await POST(request());
    expect(response.status).toBe(403);
    expect(userHasAreaPermission).toHaveBeenCalledWith(
      "user-1",
      10,
      "TestRuns",
      "canAddEdit"
    );
    expect(baseDb.attachments.create).not.toHaveBeenCalled();
  });

  // The route writes through the unrestricted client, so the completed-run
  // lock in the access rules does not reach it.
  it("refuses an attachment for a result of a completed run", async () => {
    (baseDb.jUnitTestResult.findFirst as any).mockResolvedValue({
      id: 5,
      testSuite: { testRun: { projectId: 10, isCompleted: true } },
    });
    const response = await POST(request());
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("RUN_COMPLETED");
    expect(baseDb.attachments.create).not.toHaveBeenCalled();
  });

  it("creates the attachment for a user with Add/Edit on Test Runs", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(baseDb.attachments.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        junitTestResult: { connect: { id: 5 } },
        createdBy: { connect: { id: "user-1" } },
      }),
    });
    expect((await response.json()).data.size).toBe("12");
  });
});
