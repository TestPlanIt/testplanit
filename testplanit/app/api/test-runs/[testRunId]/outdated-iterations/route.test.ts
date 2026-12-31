import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateRequest: vi.fn(),
  runFindFirst: vi.fn(),
  findRunCaseDataChanges: vi.fn(),
  canReadSensitive: vi.fn(),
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
vi.mock("~/lib/services/sensitiveValuesAccess", () => ({
  userCanReadSensitiveInProject: mocks.canReadSensitive,
}));

import { GET } from "./route";

const call = (query = "", testRunId = "42") =>
  (GET as any)(new NextRequest(`http://localhost/x${query}`), {
    params: Promise.resolve({ testRunId }),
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
    mocks.canReadSensitive.mockResolvedValue(false);
  });

  it("lists the run's cases whose copy is out of date", async () => {
    const res = await call();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ cases: [changed] });
    expect(mocks.findRunCaseDataChanges).toHaveBeenCalledWith(run, "baseDb", {
      testRunCaseId: undefined,
      withSensitiveValues: false,
    });
  });

  it("asks about one case when it is named", async () => {
    await call("?testRunCaseId=9");

    expect(mocks.findRunCaseDataChanges).toHaveBeenCalledWith(run, "baseDb", {
      testRunCaseId: 9,
      withSensitiveValues: false,
    });
  });

  it("counts sensitive values for a caller who can read them in the run and on the test case", async () => {
    mocks.canReadSensitive.mockResolvedValue(true);

    await call();

    expect(mocks.canReadSensitive.mock.calls.map(([asked]) => asked)).toEqual([
      { userId: "user-1", projectId: 7, area: "TestRunResultRestrictedFields" },
      { userId: "user-1", projectId: 7, area: "TestCaseRestrictedFields" },
    ]);
    expect(mocks.findRunCaseDataChanges).toHaveBeenCalledWith(run, "baseDb", {
      testRunCaseId: undefined,
      withSensitiveValues: true,
    });
  });

  it.each([["TestRunResultRestrictedFields"], ["TestCaseRestrictedFields"]])(
    "leaves sensitive values out for a caller without Read Sensitive on %s",
    async (missing) => {
      mocks.canReadSensitive.mockImplementation(
        async ({ area }: { area: string }) => area !== missing
      );

      await call();

      expect(mocks.findRunCaseDataChanges).toHaveBeenCalledWith(run, "baseDb", {
        testRunCaseId: undefined,
        withSensitiveValues: false,
      });
    }
  );

  it("reads the run only while its project is not in the Trash", async () => {
    await call();

    expect(mocks.runFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 42, isDeleted: false, project: { isDeleted: false } },
      })
    );
  });

  it("rejects an id that no record can have", async () => {
    expect((await call("", "2147483648")).status).toBe(400);
    expect(mocks.runFindFirst).not.toHaveBeenCalled();
    expect((await call("?testRunCaseId=2147483648")).status).toBe(400);
    expect(mocks.findRunCaseDataChanges).not.toHaveBeenCalled();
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
