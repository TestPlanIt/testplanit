import { beforeEach, describe, expect, it, vi } from "vitest";

const { add } = vi.hoisted(() => ({
  add: vi.fn(async (..._args: any[]) => ({ id: "job-1" })),
}));

vi.mock("~/lib/queues", () => ({ getFailureTriageQueue: () => ({ add }) }));

import {
  enqueueFailureTriageForRun,
  triageRunDedupId,
  triageRunStatsDedupId,
} from "./enqueue";

describe("enqueueFailureTriageForRun", () => {
  beforeEach(() => vi.clearAllMocks());

  it("does not let a waiting result job swallow a stats job", async () => {
    const run = { testRunId: 5, projectId: 7, tenantId: "acme" };
    await enqueueFailureTriageForRun(run);
    await enqueueFailureTriageForRun({ ...run, recomputeStats: true });
    const ids = add.mock.calls.map(([, , opts]) => opts.deduplication.id);
    expect(ids).toEqual([
      triageRunDedupId(5, "acme"),
      triageRunStatsDedupId(5, "acme"),
    ]);
    expect(ids[0]).not.toBe(ids[1]);
    expect(add.mock.calls[1][1]).toEqual({ ...run, recomputeStats: true });
  });
});
