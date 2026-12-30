import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  testRuns,
  enqueueFailureTriageForRun,
  enqueueRunCasesForecastUpdate,
  entry,
} = vi.hoisted(() => {
  const testRuns = { update: vi.fn() };
  return {
    testRuns,
    enqueueFailureTriageForRun: vi.fn(async () => undefined),
    enqueueRunCasesForecastUpdate: vi.fn(async () => undefined),
    entry: { modelName: "TestRuns", idType: "Int", model: testRuns },
  };
});

vi.mock("~/lib/s3Client", () => ({ getS3Client: () => ({ send: vi.fn() }) }));
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: unknown) => handler,
}));
vi.mock("~/lib/multiTenantDb", () => ({ getCurrentTenantId: () => "acme" }));
vi.mock("~/lib/services/auditLog", () => ({ captureAuditEvent: vi.fn() }));
vi.mock("~/lib/services/runCaseStatusSync", () => ({
  syncRunCaseStatusAfterResultRemoval: vi.fn(),
}));
vi.mock("~/lib/services/triage/enqueue", () => ({
  enqueueFailureTriageForRun,
}));
vi.mock("~/lib/services/forecastEnqueue", () => ({
  enqueueRunCasesForecastUpdate,
}));
vi.mock("~/server/db", () => ({ db: { testRuns } }));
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

describe("PATCH /api/admin/trash/[itemType]/[itemId]: failure patterns", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    entry.modelName = "TestRuns";
    testRuns.update.mockResolvedValue({ id: 5, projectId: 7, name: "Run" });
  });

  it("queues a stats job for a restored test run", async () => {
    expect((await restore()).status).toBe(200);
    expect(enqueueFailureTriageForRun).toHaveBeenCalledWith({
      testRunId: 5,
      projectId: 7,
      tenantId: "acme",
      recomputeStats: true,
    });
  });

  it("recomputes the forecasts of a restored test run's cases", async () => {
    expect((await restore()).status).toBe(200);
    expect(enqueueRunCasesForecastUpdate).toHaveBeenCalledWith(
      expect.anything(),
      5,
      "acme"
    );
  });

  it("queues nothing for other item types", async () => {
    entry.modelName = "Sessions";
    expect((await restore()).status).toBe(200);
    expect(enqueueFailureTriageForRun).not.toHaveBeenCalled();
    expect(enqueueRunCasesForecastUpdate).not.toHaveBeenCalled();
  });
});
