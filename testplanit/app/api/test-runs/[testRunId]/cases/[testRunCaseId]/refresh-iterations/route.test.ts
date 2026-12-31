import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateRequest: vi.fn(),
  userCanAddEditArea: vi.fn(),
  runFindFirst: vi.fn(),
  updateRunCaseData: vi.fn(),
  captureAuditEvent: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: vi.fn(async () => null) }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: unknown) => handler,
}));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));
vi.mock("~/lib/api-token-auth", () => ({
  authenticateRequest: mocks.authenticateRequest,
}));
vi.mock("~/lib/services/projectPermissions", () => ({
  userCanAddEditArea: mocks.userCanAddEditArea,
}));
vi.mock("~/lib/auth/utils", () => ({
  getEnhancedDb: vi.fn(async () => ({
    testRuns: { findFirst: mocks.runFindFirst },
  })),
}));
vi.mock("~/lib/audit/auditedTransaction", () => ({
  auditedTransaction: async (fn: (tx: unknown) => unknown) => fn("tx"),
}));
vi.mock("~/lib/services/runCaseDataChanges", () => ({
  updateRunCaseData: mocks.updateRunCaseData,
}));
vi.mock("~/lib/services/auditLog", () => ({
  captureAuditEvent: mocks.captureAuditEvent,
}));

import { POST } from "./route";

const call = (testRunCaseId = "9", testRunId = "42") =>
  (POST as any)(new Request("http://localhost/x", { method: "POST" }), {
    params: Promise.resolve({ testRunId, testRunCaseId }),
  });

describe("POST /api/test-runs/[testRunId]/cases/[testRunCaseId]/refresh-iterations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateRequest.mockResolvedValue({
      authenticated: true,
      user: { userId: "user-1", access: "USER" },
    });
    mocks.userCanAddEditArea.mockResolvedValue(true);
    mocks.runFindFirst.mockResolvedValue({ id: 42, projectId: 7 });
    mocks.updateRunCaseData.mockResolvedValue({
      outcome: "updated",
      iterationCount: 4,
      difference: {
        parametersAdded: ["locale"],
        parametersRemoved: [],
        parametersChanged: [],
        rowsBefore: 3,
        rowsNow: 4,
        rowValuesChanged: false,
      },
    });
    mocks.captureAuditEvent.mockResolvedValue(undefined);
  });

  it("updates the case's iterations and records what changed", async () => {
    const res = await call();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, iterationCount: 4 });
    expect(mocks.updateRunCaseData).toHaveBeenCalledWith(42, 9, "tx");
    expect(mocks.captureAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "BULK_UPDATE",
        entityType: "TestRunCaseIteration",
        entityId: "9",
        projectId: 7,
        metadata: expect.objectContaining({
          testRunId: 42,
          iterationCount: 4,
          parametersAdded: ["locale"],
        }),
      })
    );
  });

  it("refuses a caller who is not signed in", async () => {
    mocks.authenticateRequest.mockResolvedValue({
      authenticated: false,
      error: "Unauthorized",
      errorCode: "UNAUTHORIZED",
      status: 401,
    });

    expect((await call()).status).toBe(401);
    expect(mocks.updateRunCaseData).not.toHaveBeenCalled();
  });

  it("answers 404 for a run the caller cannot read", async () => {
    mocks.runFindFirst.mockResolvedValue(null);

    expect((await call()).status).toBe(404);
    expect(mocks.updateRunCaseData).not.toHaveBeenCalled();
  });

  it("refuses a caller without Add/Edit on test runs", async () => {
    mocks.userCanAddEditArea.mockResolvedValue(false);

    expect((await call()).status).toBe(403);
    expect(mocks.updateRunCaseData).not.toHaveBeenCalled();
  });

  it("answers 404 for a case that is not in the run", async () => {
    mocks.updateRunCaseData.mockResolvedValue({ outcome: "notFound" });

    expect((await call()).status).toBe(404);
  });

  it.each([
    ["hasResults", "CASE_HAS_RESULTS"],
    ["locked", "RUN_LOCKED"],
    ["completed", "RUN_COMPLETED"],
  ])("refuses with 409 when the outcome is %s", async (outcome, code) => {
    mocks.updateRunCaseData.mockResolvedValue({ outcome });

    const res = await call();

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe(code);
    expect(mocks.captureAuditEvent).not.toHaveBeenCalled();
  });

  it("refuses with 422 when the test case has more rows than a run takes", async () => {
    mocks.updateRunCaseData.mockResolvedValue({
      outcome: "tooManyRows",
      iterationCount: 6000,
      cap: 5000,
    });

    const res = await call();

    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      code: "TOO_MANY_ITERATIONS",
      iterationCount: 6000,
      cap: 5000,
    });
    expect(mocks.captureAuditEvent).not.toHaveBeenCalled();
  });

  it("rejects an id that is not a positive whole number", async () => {
    expect((await call("abc")).status).toBe(400);
    expect((await call("0")).status).toBe(400);
  });

  it("rejects an id that no record can have", async () => {
    expect((await call("2147483648")).status).toBe(400);
    expect((await call("9", "2147483648")).status).toBe(400);
    expect(mocks.runFindFirst).not.toHaveBeenCalled();
  });

  it("reads the run only while its project is not in the Trash", async () => {
    await call();

    expect(mocks.runFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 42, isDeleted: false, project: { isDeleted: false } },
      })
    );
  });
});
