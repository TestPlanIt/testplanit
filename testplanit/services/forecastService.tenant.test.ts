import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The forecast worker runs in a container shared by every tenant: its own
 * environment and its process-wide database client name no tenant. What it
 * indexes has to come from the job: the tenant id for the index name, and the
 * tenant's client for the row.
 */

const mocks = vi.hoisted(() => ({
  esIndex: vi.fn(),
  esDelete: vi.fn(),
}));

// Any read through the process-wide client fails the test.
vi.mock("../lib/rawDb", () => ({
  rawDb: new Proxy(
    {},
    {
      get(_target, property) {
        throw new Error(
          `read through the process-wide client: ${String(property)}`
        );
      },
    }
  ),
}));

vi.mock("./elasticsearchService", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./elasticsearchService")>()),
  getElasticsearchClient: () => ({
    index: mocks.esIndex,
    delete: mocks.esDelete,
  }),
}));

import { updateTestRunForecast } from "./forecastService";

const RUN_ROW = {
  id: 40,
  projectId: 7,
  name: "Nightly",
  note: null,
  docs: null,
  configId: null,
  milestoneId: null,
  stateId: 3,
  forecastManual: null,
  forecastAutomated: null,
  elapsed: null,
  isCompleted: false,
  isDeleted: false,
  completedAt: null,
  testRunType: "REGULAR",
  createdAt: new Date("2026-01-01T00:00:00Z"),
  createdById: "user-1",
  project: { name: "Web" },
  createdBy: { name: "Ada" },
  state: { name: "In progress" },
  configuration: null,
  milestone: null,
  tags: [],
};

function makeTenantDb() {
  return {
    testRunCases: { findMany: vi.fn().mockResolvedValue([]) },
    testRuns: {
      // The forecast read selects the two forecast fields; the indexer's read
      // includes the run's relations.
      findUnique: vi.fn(async (args: any) =>
        args.include
          ? RUN_ROW
          : { forecastManual: 120, forecastAutomated: null }
      ),
      update: vi.fn().mockResolvedValue({}),
    },
  } as any;
}

beforeEach(() => {
  mocks.esIndex.mockReset().mockResolvedValue({});
  mocks.esDelete.mockReset().mockResolvedValue({});
  process.env.MULTI_TENANT_MODE = "true";
  delete process.env.INSTANCE_TENANT_ID;
});

afterEach(() => {
  delete process.env.MULTI_TENANT_MODE;
});

describe("updateTestRunForecast in the shared worker", () => {
  it("indexes the run in the job's tenant index, read through the tenant's client", async () => {
    const tenantDb = makeTenantDb();

    await updateTestRunForecast(40, { dbClient: tenantDb, tenantId: "acme" });

    expect(tenantDb.testRuns.update).toHaveBeenCalledTimes(1);
    expect(mocks.esIndex).toHaveBeenCalledTimes(1);
    expect(mocks.esIndex).toHaveBeenCalledWith(
      expect.objectContaining({
        index: "testplanit-acme-test-runs",
        id: "40",
        document: expect.objectContaining({ id: 40, projectName: "Web" }),
      })
    );
  });

  it("indexes nothing when the job names no tenant", async () => {
    const tenantDb = makeTenantDb();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    await updateTestRunForecast(40, { dbClient: tenantDb });

    // The forecast itself is still written: only the index write is refused.
    expect(tenantDb.testRuns.update).toHaveBeenCalledTimes(1);
    expect(mocks.esIndex).not.toHaveBeenCalled();
    expect(
      logged.mock.calls.some((call) =>
        call.some((part) => /without a tenant id/.test(String(part)))
      )
    ).toBe(true);
    logged.mockRestore();
  });
});
