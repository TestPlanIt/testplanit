import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

vi.mock("~/server/auth", () => ({
  authOptions: {},
  getServerAuthSession: vi.fn(),
}));

vi.mock("~/lib/api-token-auth", () => ({
  extractBearerToken: vi.fn(),
  authenticateApiTokenForMethod: vi.fn(),
}));

vi.mock("~/lib/db", () => ({
  baseDb: {
    projects: {
      findFirst: vi.fn(),
    },
    testRuns: {
      findFirst: vi.fn(),
    },
    repositoryCases: {
      findMany: vi.fn(),
    },
  },
}));

vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: vi.fn(),
}));

vi.mock("~/lib/services/llmStepDerivation", () => ({
  enqueueDeriveCaseSteps: vi.fn(),
}));

import {
  extractBearerToken,
  authenticateApiTokenForMethod,
} from "~/lib/api-token-auth";
import { getServerAuthSession } from "~/server/auth";
import { baseDb } from "~/lib/db";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { enqueueDeriveCaseSteps } from "~/lib/services/llmStepDerivation";

const mockSession = { user: { id: "user-123" } };

function makeRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/test-cases/derive-steps", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

const validBody = {
  projectId: 10,
  testRunId: 99,
  cases: [
    { testCaseId: 1, name: "should log in" },
    { testCaseId: 2, name: "should log out" },
  ],
};

describe("POST /api/test-cases/derive-steps", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getServerAuthSession).mockResolvedValue(mockSession as never);
    vi.mocked(enqueueDeriveCaseSteps).mockResolvedValue(true);
    vi.mocked(baseDb.projects.findFirst).mockResolvedValue({ id: 10 } as never);
    vi.mocked(userHasAreaPermission).mockResolvedValue(true);
    vi.mocked(baseDb.testRuns.findFirst).mockResolvedValue({ id: 99 } as never);
    // Both cases belong to the project by default.
    vi.mocked(baseDb.repositoryCases.findMany).mockResolvedValue([
      { id: 1 },
      { id: 2 },
    ] as never);
  });

  it("enqueues derivation for project-owned cases (session auth)", async () => {
    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ enqueued: true });

    expect(enqueueDeriveCaseSteps).toHaveBeenCalledTimes(1);
    const arg = vi.mocked(enqueueDeriveCaseSteps).mock.calls[0][0];
    expect(arg).toMatchObject({
      projectId: 10,
      testRunId: 99,
      userId: "user-123",
      overwrite: false,
    });
    expect(arg.cases).toHaveLength(2);
  });

  it("passes captured commands through to the worker", async () => {
    const res = await POST(
      makeRequest({
        projectId: 10,
        testRunId: 99,
        cases: [
          {
            testCaseId: 1,
            name: "should log in",
            commands: ['navigateTo {"url":"/login"}', "elementClick"],
          },
        ],
      })
    );
    expect(res.status).toBe(200);
    const arg = vi.mocked(enqueueDeriveCaseSteps).mock.calls[0][0];
    expect(arg.cases[0]).toMatchObject({
      testCaseId: 1,
      commands: ['navigateTo {"url":"/login"}', "elementClick"],
    });
  });

  it("authenticates via API token when there is no session", async () => {
    vi.mocked(getServerAuthSession).mockResolvedValue(null as never);
    vi.mocked(extractBearerToken).mockReturnValue("tpi_xxx");
    vi.mocked(authenticateApiTokenForMethod).mockResolvedValue({
      authenticated: true,
      userId: "token-user",
    } as never);

    const res = await POST(makeRequest({ ...validBody, overwrite: true }));
    expect(res.status).toBe(200);
    const arg = vi.mocked(enqueueDeriveCaseSteps).mock.calls[0][0];
    expect(arg.userId).toBe("token-user");
    expect(arg.overwrite).toBe(true);
  });

  it.each([
    [
      "READ_ONLY_TOKEN",
      403,
      "Token is read-only; write operations are not permitted.",
    ],
    ["INVALID_TOKEN", 401, "Invalid API token"],
  ])(
    "answers a token refused as %s with %s and enqueues nothing",
    async (errorCode, status, error) => {
      vi.mocked(getServerAuthSession).mockResolvedValue(null as never);
      vi.mocked(extractBearerToken).mockReturnValue("tpi_xxx");
      vi.mocked(authenticateApiTokenForMethod).mockResolvedValue({
        authenticated: false,
        error,
        errorCode,
      } as never);

      const res = await POST(makeRequest(validBody));
      expect(res.status).toBe(status);
      await expect(res.json()).resolves.toEqual({ error, code: errorCode });
      expect(baseDb.projects.findFirst).not.toHaveBeenCalled();
      expect(enqueueDeriveCaseSteps).not.toHaveBeenCalled();
    }
  );

  it("returns 403 and enqueues nothing without Add/Edit on the project's Test Case Repository", async () => {
    vi.mocked(userHasAreaPermission).mockResolvedValue(false);

    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({ error: "Forbidden" });
    expect(userHasAreaPermission).toHaveBeenCalledWith(
      "user-123",
      10,
      "TestCaseRepository",
      "canAddEdit"
    );
    expect(baseDb.testRuns.findFirst).not.toHaveBeenCalled();
    expect(baseDb.repositoryCases.findMany).not.toHaveBeenCalled();
    expect(enqueueDeriveCaseSteps).not.toHaveBeenCalled();
  });

  it("checks the permission of the token's user", async () => {
    vi.mocked(getServerAuthSession).mockResolvedValue(null as never);
    vi.mocked(extractBearerToken).mockReturnValue("tpi_xxx");
    vi.mocked(authenticateApiTokenForMethod).mockResolvedValue({
      authenticated: true,
      userId: "token-user",
    } as never);
    vi.mocked(userHasAreaPermission).mockResolvedValue(false);

    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({ error: "Forbidden" });
    expect(userHasAreaPermission).toHaveBeenCalledWith(
      "token-user",
      10,
      "TestCaseRepository",
      "canAddEdit"
    );
    expect(enqueueDeriveCaseSteps).not.toHaveBeenCalled();
  });

  it("returns 403 and enqueues nothing for a deleted or unknown project", async () => {
    vi.mocked(baseDb.projects.findFirst).mockResolvedValue(null as never);

    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({ error: "Forbidden" });
    expect(baseDb.projects.findFirst).toHaveBeenCalledWith({
      where: { id: 10, isDeleted: false },
      select: { id: true },
    });
    expect(userHasAreaPermission).not.toHaveBeenCalled();
    expect(baseDb.repositoryCases.findMany).not.toHaveBeenCalled();
    expect(enqueueDeriveCaseSteps).not.toHaveBeenCalled();
  });

  it("returns 404 and enqueues nothing when the run is not one of the project's", async () => {
    vi.mocked(baseDb.testRuns.findFirst).mockResolvedValue(null as never);

    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: "Test run not found" });
    expect(baseDb.testRuns.findFirst).toHaveBeenCalledWith({
      where: { id: 99, projectId: 10, isDeleted: false },
      select: { id: true },
    });
    expect(baseDb.repositoryCases.findMany).not.toHaveBeenCalled();
    expect(enqueueDeriveCaseSteps).not.toHaveBeenCalled();
  });

  it("drops cases that do not belong to the project (cross-project guard)", async () => {
    vi.mocked(baseDb.repositoryCases.findMany).mockResolvedValue([
      { id: 1 },
    ] as never); // only case 1 is owned

    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(200);
    const arg = vi.mocked(enqueueDeriveCaseSteps).mock.calls[0][0];
    expect(arg.cases.map((c: { testCaseId: number }) => c.testCaseId)).toEqual([
      1,
    ]);
  });

  it("returns enqueued:false (no enqueue) when no case belongs to the project", async () => {
    vi.mocked(baseDb.repositoryCases.findMany).mockResolvedValue([] as never);

    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ enqueued: false });
    expect(enqueueDeriveCaseSteps).not.toHaveBeenCalled();
  });

  it("returns 401 when unauthenticated", async () => {
    vi.mocked(getServerAuthSession).mockResolvedValue(null as never);
    vi.mocked(extractBearerToken).mockReturnValue(undefined as never);

    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(401);
    expect(enqueueDeriveCaseSteps).not.toHaveBeenCalled();
  });

  it("returns 400 for an invalid body", async () => {
    const res = await POST(makeRequest({ projectId: 10 })); // missing testRunId + cases
    expect(res.status).toBe(400);
    expect(enqueueDeriveCaseSteps).not.toHaveBeenCalled();
  });
});
