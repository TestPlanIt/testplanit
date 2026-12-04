import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/multiTenantDb", () => ({
  isMultiTenantMode: () => false,
  disconnectAllTenantClients: vi.fn(),
  getDbClientForJob: vi.fn(),
  validateMultiTenantJobData: vi.fn(),
}));
vi.mock("../lib/valkey", () => ({ default: null }));
vi.mock("../lib/queueNames", () => ({
  TESTMO_IMPORT_QUEUE_NAME: "test-testmo-import-queue",
  ELASTICSEARCH_REINDEX_QUEUE_NAME: "test-elasticsearch-reindex-queue",
}));
vi.mock("../lib/rawDb", () => ({ rawDb: {} }));
vi.mock("./testmoImport/automationImports", () => ({
  clearAutomationImportCaches: vi.fn(),
  importAutomationRunLinks: vi.fn(),
  importAutomationRunTestFields: vi.fn(),
  importAutomationRunTags: vi.fn(),
}));

import { importTestRunCases } from "./testmoImportWorker";

const UNTESTED = 1;
const PASSED = 2;

/** Imports one Testmo run test per source status and returns what was written. */
async function importRunTests(sourceStatusIds: number[]) {
  const created: Array<Record<string, unknown>> = [];
  const tx = {
    $executeRaw: vi.fn(),
    testRunCases: {
      createMany: vi.fn(async ({ data }: { data: any[] }) => {
        created.push(...data);
        return { count: data.length };
      }),
      findMany: vi.fn().mockResolvedValue([]),
    },
  };
  const db = {
    status: {
      findMany: vi.fn().mockResolvedValue([
        { id: UNTESTED, isCompleted: false, systemName: "untested" },
        { id: PASSED, isCompleted: true, systemName: "passed" },
      ]),
    },
    $transaction: vi.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const runTests = sourceStatusIds.map((status_id, index) => ({
    id: 100 + index,
    run_id: 10,
    case_id: 20 + index,
    status_id,
    is_selected: true,
  }));

  await importTestRunCases(
    db as never,
    new Map([["run_tests", runTests]]),
    new Map([[10, 1000]]),
    new Map(runTests.map((t) => [t.case_id, 2000 + t.case_id])),
    new Map(),
    new Map(),
    // Testmo's status 3 is its Untested; 1 is Passed.
    new Map([
      [3, UNTESTED],
      [1, PASSED],
    ]),
    {
      activityLog: [],
      entityProgress: {},
      entityRates: {},
      processedCount: 0,
      startTime: Date.now(),
      lastProgressUpdate: Date.now(),
      jobId: "job",
      recentProgress: [],
    } as never,
    vi.fn()
  );
  return created;
}

describe("importTestRunCases — run case status", () => {
  it("leaves a run case with no status when Testmo's status maps to Untested", async () => {
    const [untested, passed] = await importRunTests([3, 1]);

    expect(untested).toMatchObject({ isCompleted: false });
    expect(untested.statusId).toBeUndefined();
    expect(passed).toMatchObject({ statusId: PASSED, isCompleted: true });
  });
});
