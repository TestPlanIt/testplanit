import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { results, resultsOfEarlierRows, leftOut, syncStatus, entry } =
  vi.hoisted(() => {
    const results = { update: vi.fn() };
    return {
      results,
      resultsOfEarlierRows: vi.fn(),
      leftOut: vi.fn(),
      syncStatus: vi.fn(),
      entry: { modelName: "TestRunResults", idType: "Int", model: results },
    };
  });

vi.mock("~/lib/s3Client", () => ({ getS3Client: () => ({ send: vi.fn() }) }));
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: unknown) => handler,
}));
vi.mock("~/lib/multiTenantDb", () => ({ getCurrentTenantId: () => "acme" }));
vi.mock("~/lib/services/auditLog", () => ({ captureAuditEvent: vi.fn() }));
vi.mock("~/lib/services/runCaseStatusSync", () => ({
  syncRunCaseStatusAfterResultRemoval: syncStatus,
}));
vi.mock("~/lib/services/triage/enqueue", () => ({
  enqueueFailureTriageForRun: vi.fn(),
}));
vi.mock("~/lib/services/forecastEnqueue", () => ({
  enqueueRunCasesForecastUpdate: vi.fn(),
}));
vi.mock("~/lib/services/resultRestore", () => ({
  RESULT_OF_EARLIER_ROWS: { code: "RESULT_OF_EARLIER_ROWS", message: "no" },
  ITERATION_OF_EARLIER_ROWS: {
    code: "ITERATION_OF_EARLIER_ROWS",
    message: "no row",
  },
  resultsOfEarlierRows,
}));
vi.mock("~/server/db", () => ({
  db: { marker: "db", testRunCaseIteration: { count: leftOut } },
}));
vi.mock("../../shared", () => ({
  checkAdminAuth: vi.fn().mockResolvedValue({ userId: "admin" }),
  getTrashModel: () => entry,
}));

import { PATCH } from "./route";

const restore = () =>
  PATCH(
    new NextRequest("http://localhost/api/admin/trash/x/5", {
      method: "PATCH",
    }),
    { params: Promise.resolve({ itemType: "x", itemId: "5" }) }
  );

describe("PATCH /api/admin/trash/[itemType]/[itemId]: a result of an iteration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    entry.modelName = "TestRunResults";
    resultsOfEarlierRows.mockResolvedValue([]);
    results.update.mockResolvedValue({
      id: 5,
      testRunCaseId: 9,
      iterationId: 4,
    });
  });

  it("stays removed when it was recorded on rows its run no longer has", async () => {
    resultsOfEarlierRows.mockResolvedValue([5]);

    const res = await restore();

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "no",
      code: "RESULT_OF_EARLIER_ROWS",
    });
    expect(resultsOfEarlierRows).toHaveBeenCalledWith(
      expect.objectContaining({ marker: "db" }),
      [{ id: 5 }]
    );
    expect(results.update).not.toHaveBeenCalled();
    expect(syncStatus).not.toHaveBeenCalled();
  });

  it("comes back when its run still has the rows", async () => {
    expect((await restore()).status).toBe(200);
    expect(results.update).toHaveBeenCalledWith({
      where: { id: 5 },
      data: { isDeleted: false },
    });
    expect(syncStatus).toHaveBeenCalledWith(expect.anything(), {
      testRunCaseId: 9,
      iterationId: 4,
    });
  });

  it("is not asked about for other item types", async () => {
    entry.modelName = "Sessions";

    expect((await restore()).status).toBe(200);
    expect(resultsOfEarlierRows).not.toHaveBeenCalled();
    expect(leftOut).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/admin/trash/[itemType]/[itemId]: an iteration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    entry.modelName = "TestRunCaseIteration";
    leftOut.mockResolvedValue(0);
    results.update.mockResolvedValue({ id: 5 });
  });

  it("stays removed when its run case no longer has a row for it", async () => {
    leftOut.mockResolvedValue(1);

    const res = await restore();

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "no row",
      code: "ITERATION_OF_EARLIER_ROWS",
    });
    expect(leftOut).toHaveBeenCalledWith({
      where: {
        id: 5,
        dataSetSnapshotId: null,
        ciExtended: false,
        testRunCase: { dataSetSnapshot: { isNot: null } },
      },
    });
    expect(results.update).not.toHaveBeenCalled();
  });

  it("comes back when its run case has its row", async () => {
    expect((await restore()).status).toBe(200);
    expect(results.update).toHaveBeenCalledWith({
      where: { id: 5 },
      data: { isDeleted: false },
    });
  });
});
