import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateRequest: vi.fn(),
  runFindFirst: vi.fn(),
  findRunCaseDataChanges: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: vi.fn(async () => null) }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));
vi.mock("~/lib/api-token-auth", () => ({
  authenticateRequest: mocks.authenticateRequest,
}));
vi.mock("~/lib/db", () => ({ baseDb: "baseDb" }));
vi.mock("~/lib/auth/utils", () => ({
  getEnhancedDb: vi.fn(async () => ({
    testRuns: { findFirst: mocks.runFindFirst },
  })),
}));
vi.mock("~/lib/services/runCaseDataChanges", () => ({
  findRunCaseDataChanges: mocks.findRunCaseDataChanges,
}));

import { GET } from "./route";

const call = (query = "") =>
  (GET as any)(new NextRequest(`http://localhost/x${query}`), {
    params: Promise.resolve({ testRunId: "42" }),
  });

const run = { id: 42, projectId: 7, isCompleted: false };
const changed = {
  testRunCaseId: 9,
  repositoryCaseId: 3,
  parametersAdded: ["locale"],
  parametersRemoved: [],
  parametersChanged: [],
  rowsBefore: 3,
  rowsNow: 4,
  rowValuesChanged: false,
};

describe("GET /api/test-runs/[testRunId]/outdated-iterations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateRequest.mockResolvedValue({
      authenticated: true,
      user: { userId: "user-1", access: "USER" },
    });
    mocks.runFindFirst.mockResolvedValue(run);
    mocks.findRunCaseDataChanges.mockResolvedValue([changed]);
  });

  it("lists the run's cases whose copy is out of date", async () => {
    const res = await call();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ cases: [changed] });
    expect(mocks.findRunCaseDataChanges).toHaveBeenCalledWith(run, "baseDb", {
      testRunCaseId: undefined,
    });
  });

  it("asks about one case when it is named", async () => {
    await call("?testRunCaseId=9");

    expect(mocks.findRunCaseDataChanges).toHaveBeenCalledWith(run, "baseDb", {
      testRunCaseId: 9,
    });
  });

  it("rejects a case id that is not a positive whole number", async () => {
    expect((await call("?testRunCaseId=abc")).status).toBe(400);
    expect(mocks.findRunCaseDataChanges).not.toHaveBeenCalled();
  });

  it("refuses a caller who is not signed in", async () => {
    mocks.authenticateRequest.mockResolvedValue({
      authenticated: false,
      error: "Unauthorized",
      errorCode: "UNAUTHORIZED",
      status: 401,
    });

    expect((await call()).status).toBe(401);
  });

  it("answers 404 for a run the caller cannot read", async () => {
    mocks.runFindFirst.mockResolvedValue(null);

    expect((await call()).status).toBe(404);
    expect(mocks.findRunCaseDataChanges).not.toHaveBeenCalled();
  });
});
