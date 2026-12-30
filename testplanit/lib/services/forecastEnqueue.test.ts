import { beforeEach, describe, expect, it, vi } from "vitest";

const add = vi.fn(async () => undefined);
let queueAvailable = true;
vi.mock("~/lib/queues", () => ({
  getForecastQueue: () => (queueAvailable ? { add } : null),
}));

import {
  enqueueCaseForecastUpdate,
  enqueueRunCasesForecastUpdate,
  enqueueRunForecastUpdate,
} from "./forecastEnqueue";
import {
  JOB_UPDATE_RUN_FORECAST,
  JOB_UPDATE_SINGLE_CASE,
} from "~/lib/queueNames";

describe("forecast enqueues", () => {
  beforeEach(() => {
    add.mockClear();
    queueAvailable = true;
  });

  it("queues a deferred, deduplicated case refresh", async () => {
    await enqueueCaseForecastUpdate(42, "t1");
    expect(add).toHaveBeenCalledWith(
      JOB_UPDATE_SINGLE_CASE,
      { repositoryCaseId: 42, tenantId: "t1" },
      expect.objectContaining({
        delay: 5000,
        deduplication: { id: "forecast:case:t1:42", ttl: 5000 },
      })
    );
  });

  it("queues a run refresh under its own job name", async () => {
    await enqueueRunForecastUpdate(7);
    expect(add).toHaveBeenCalledWith(
      JOB_UPDATE_RUN_FORECAST,
      { testRunId: 7, tenantId: undefined },
      expect.objectContaining({
        deduplication: { id: "forecast:run:default:7", ttl: 5000 },
      })
    );
  });

  it("queues a case refresh for each case with a timed result in a run", async () => {
    const db = {
      testRunCases: {
        findMany: vi.fn(async () => [
          { repositoryCaseId: 11 },
          { repositoryCaseId: 12 },
        ]),
      },
      jUnitTestResult: {
        findMany: vi.fn(async () => [
          { repositoryCaseId: 12 },
          { repositoryCaseId: 13 },
        ]),
      },
    };
    await enqueueRunCasesForecastUpdate(db, 7, "t1");

    expect(db.testRunCases.findMany).toHaveBeenCalledWith({
      where: {
        testRunId: 7,
        results: { some: { isDeleted: false, elapsed: { gt: 0 } } },
      },
      select: { repositoryCaseId: true },
    });
    expect(db.jUnitTestResult.findMany).toHaveBeenCalledWith({
      where: { testSuite: { testRunId: 7 }, time: { gt: 0 } },
      select: { repositoryCaseId: true },
      distinct: ["repositoryCaseId"],
    });
    const queued = add.mock.calls.map(([name, data]: any[]) => [
      name,
      data.repositoryCaseId,
      data.tenantId,
    ]);
    expect(queued).toEqual([
      [JOB_UPDATE_SINGLE_CASE, 11, "t1"],
      [JOB_UPDATE_SINGLE_CASE, 12, "t1"],
      [JOB_UPDATE_SINGLE_CASE, 13, "t1"],
    ]);
  });

  it("never throws into the writer", async () => {
    add.mockRejectedValueOnce(new Error("valkey down"));
    await expect(enqueueRunForecastUpdate(7)).resolves.toBeUndefined();
    queueAvailable = false;
    await expect(enqueueCaseForecastUpdate(1)).resolves.toBeUndefined();
  });
});
