import { ORMError, ORMErrorReason } from "@zenstackhq/orm";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateRequest: vi.fn(),
  userCanAddEditArea: vi.fn(),
  runFindFirst: vi.fn(),
  casesFindMany: vi.fn(),
  runCasesFindMany: vi.fn(),
  runCasesAggregate: vi.fn(),
  runCasesCreateMany: vi.fn(),
  runCasesUpdateMany: vi.fn(),
  executeRaw: vi.fn(),
  refreshIterations: vi.fn(),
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
  auditedEnhancedTransaction: async (
    _session: unknown,
    fn: (tx: unknown) => unknown
  ) =>
    fn({
      repositoryCases: { findMany: mocks.casesFindMany },
      testRunCases: {
        findMany: mocks.runCasesFindMany,
        aggregate: mocks.runCasesAggregate,
        createMany: mocks.runCasesCreateMany,
        updateMany: mocks.runCasesUpdateMany,
      },
      $executeRaw: mocks.executeRaw,
    }),
  auditedTransaction: async (fn: (tx: unknown) => unknown) => fn({}),
}));
vi.mock("~/lib/services/iterationFanOut", () => ({
  refreshIterations: mocks.refreshIterations,
}));

import { MAX_RUN_CASES_PER_REQUEST } from "~/lib/runs/addCasesToRun";
import { POST } from "./route";

const post = (body: unknown, testRunId = "12") =>
  (POST as any)(
    new NextRequest(`http://localhost/api/test-runs/${testRunId}/cases`, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    }),
    { params: Promise.resolve({ testRunId }) }
  );

const RUN = {
  id: 12,
  projectId: 7,
  isCompleted: false,
  compositionLockedAt: null as Date | null,
};

describe("POST /api/test-runs/[testRunId]/cases", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateRequest.mockResolvedValue({
      authenticated: true,
      user: { userId: "user-1", access: "USER" },
    });
    mocks.userCanAddEditArea.mockResolvedValue(true);
    mocks.runFindFirst.mockResolvedValue(RUN);
    mocks.casesFindMany.mockImplementation(async ({ where }: any) =>
      (where.id.in as number[]).map((id) => ({ id }))
    );
    mocks.runCasesFindMany.mockResolvedValue([]);
    mocks.runCasesAggregate.mockResolvedValue({ _max: { order: null } });
    mocks.runCasesCreateMany.mockImplementation(async ({ data }: any) => ({
      count: data.length,
    }));
    mocks.runCasesUpdateMany.mockImplementation(async ({ where }: any) => ({
      count: where.id.in.length,
    }));
  });

  it("refuses an unauthenticated caller", async () => {
    mocks.authenticateRequest.mockResolvedValue({
      authenticated: false,
      error: "Unauthorized",
      errorCode: "UNAUTHORIZED",
      status: 401,
    });

    expect((await post({ caseIds: [1] })).status).toBe(401);
    expect(mocks.runCasesCreateMany).not.toHaveBeenCalled();
  });

  it("rejects a run id that is not a positive integer", async () => {
    expect((await post({ caseIds: [1] }, "abc")).status).toBe(400);
  });

  it("rejects an empty list and a list over the per-request limit", async () => {
    expect((await post({ caseIds: [] })).status).toBe(400);
    const tooMany = Array.from(
      { length: MAX_RUN_CASES_PER_REQUEST + 1 },
      (_, i) => i + 1
    );
    expect((await post({ caseIds: tooMany })).status).toBe(400);
    expect(mocks.runFindFirst).not.toHaveBeenCalled();
  });

  it("answers 404 for a run the caller cannot read", async () => {
    mocks.runFindFirst.mockResolvedValue(null);

    expect((await post({ caseIds: [1] })).status).toBe(404);
  });

  it("answers 403 without Add/Edit on test runs", async () => {
    mocks.userCanAddEditArea.mockResolvedValue(false);

    expect((await post({ caseIds: [1] })).status).toBe(403);
    expect(mocks.runCasesCreateMany).not.toHaveBeenCalled();
  });

  it("answers 409 for a completed run and for a composition-locked run", async () => {
    mocks.runFindFirst.mockResolvedValue({ ...RUN, isCompleted: true });
    expect((await post({ caseIds: [1] })).status).toBe(409);

    mocks.runFindFirst.mockResolvedValue({
      ...RUN,
      compositionLockedAt: new Date(),
    });
    expect((await post({ caseIds: [1] })).status).toBe(409);
    expect(mocks.runCasesCreateMany).not.toHaveBeenCalled();
  });

  it("creates the new cases in one insert, after the run's last position, in request order", async () => {
    mocks.runCasesAggregate.mockResolvedValue({ _max: { order: 41 } });

    const res = await post({ caseIds: [30, 10, 20] });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      added: 3,
      restored: 0,
      alreadyInRun: 0,
      skipped: 0,
    });
    expect(mocks.runCasesCreateMany).toHaveBeenCalledTimes(1);
    expect(mocks.runCasesCreateMany.mock.calls[0][0]).toEqual({
      data: [
        { testRunId: 12, repositoryCaseId: 30, order: 42 },
        { testRunId: 12, repositoryCaseId: 10, order: 43 },
        { testRunId: 12, repositoryCaseId: 20, order: 44 },
      ],
      skipDuplicates: true,
    });
    expect(mocks.runCasesUpdateMany).not.toHaveBeenCalled();
  });

  it("starts at position 0 in an empty run", async () => {
    await post({ caseIds: [5] });

    expect(mocks.runCasesCreateMany.mock.calls[0][0].data).toEqual([
      { testRunId: 12, repositoryCaseId: 5, order: 0 },
    ]);
  });

  it("restores a removed case, leaves a listed one alone and creates the rest", async () => {
    mocks.runCasesFindMany.mockResolvedValue([
      { id: 501, repositoryCaseId: 10, isDeleted: true },
      { id: 502, repositoryCaseId: 20, isDeleted: false },
    ]);
    mocks.runCasesAggregate.mockResolvedValue({ _max: { order: 9 } });

    const res = await post({ caseIds: [30, 10, 20] });

    expect(await res.json()).toEqual({
      added: 1,
      restored: 1,
      alreadyInRun: 1,
      skipped: 0,
    });
    expect(mocks.runCasesCreateMany.mock.calls[0][0].data).toEqual([
      { testRunId: 12, repositoryCaseId: 30, order: 10 },
    ]);
    expect(mocks.runCasesUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: [501] }, testRunId: 12, isDeleted: true },
      data: { isDeleted: false },
    });
    // The restored row takes the next position after the created one.
    const rawValues = mocks.executeRaw.mock.calls[0].slice(1);
    expect(rawValues).toEqual([[501], [11], 12]);
    expect(mocks.refreshIterations).toHaveBeenCalledWith(12, [501], {});
  });

  it("skips cases the caller cannot read or that belong to another project", async () => {
    mocks.casesFindMany.mockResolvedValue([{ id: 10 }]);

    const res = await post({ caseIds: [10, 999] });

    expect(await res.json()).toEqual({
      added: 1,
      restored: 0,
      alreadyInRun: 0,
      skipped: 1,
    });
    expect(mocks.casesFindMany.mock.calls[0][0].where).toEqual({
      id: { in: [10, 999] },
      projectId: 7,
      isDeleted: false,
    });
    expect(mocks.runCasesCreateMany.mock.calls[0][0].data).toEqual([
      { testRunId: 12, repositoryCaseId: 10, order: 0 },
    ]);
  });

  it("counts a case the eligibility hook dropped as skipped", async () => {
    mocks.runCasesCreateMany.mockResolvedValue({ count: 1 });

    const res = await post({ caseIds: [10, 20] });

    expect(await res.json()).toEqual({
      added: 1,
      restored: 0,
      alreadyInRun: 0,
      skipped: 1,
    });
  });

  it("names each case once when the request repeats an id", async () => {
    await post({ caseIds: [10, 10, 20] });

    expect(
      mocks.runCasesCreateMany.mock.calls[0][0].data.map(
        (row: { repositoryCaseId: number }) => row.repositoryCaseId
      )
    ).toEqual([10, 20]);
  });

  it("sets the assignee on the cases it creates", async () => {
    await post({ caseIds: [10, 20], assignments: { "20": "user-9" } });

    expect(mocks.runCasesCreateMany.mock.calls[0][0].data).toEqual([
      { testRunId: 12, repositoryCaseId: 10, order: 0 },
      { testRunId: 12, repositoryCaseId: 20, order: 1, assignedToId: "user-9" },
    ]);
  });

  it("answers 403 when the access-controlled client refuses the write", async () => {
    mocks.runCasesCreateMany.mockRejectedValue(
      new ORMError(ORMErrorReason.REJECTED_BY_POLICY, "denied")
    );

    expect((await post({ caseIds: [10] })).status).toBe(403);
  });

  it("answers 500 for any other failure", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    mocks.runCasesCreateMany.mockRejectedValue(new Error("connection lost"));

    expect((await post({ caseIds: [10] })).status).toBe(500);
    consoleError.mockRestore();
  });
});
