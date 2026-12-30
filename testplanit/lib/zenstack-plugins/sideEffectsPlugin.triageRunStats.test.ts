import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/webhooks/event-emitters/testRunEvents", () => ({
  emitTestRunCreated: vi.fn(),
  emitTestRunDuplicated: vi.fn(),
  emitTestRunResultAdded: vi.fn(),
  emitJUnitResultAdded: vi.fn(),
  emitTestRunUpdateEvents: vi.fn(),
}));
vi.mock("~/lib/services/reviewCancellation", () => ({
  cancelReviewsForDeletedEntities: vi.fn(() => Promise.resolve([])),
  announceDeletionCancelledReviews: vi.fn(() => Promise.resolve()),
}));
vi.mock("~/lib/services/triage/enqueue", () => ({
  enqueueFailureTriageForRun: vi.fn(() => Promise.resolve()),
}));
vi.mock("~/lib/services/forecastEnqueue", () => ({
  enqueueCaseForecastUpdate: vi.fn(() => Promise.resolve()),
  enqueueRunForecastUpdate: vi.fn(() => Promise.resolve()),
  enqueueRunCasesForecastUpdate: vi.fn(() => Promise.resolve()),
}));

import { enqueueRunCasesForecastUpdate } from "~/lib/services/forecastEnqueue";
import { enqueueFailureTriageForRun } from "~/lib/services/triage/enqueue";
import { sideEffectsPlugin } from "./sideEffectsPlugin";

const afterEntityMutation = (sideEffectsPlugin as any).onEntityMutation.$all
  .afterEntityMutation;

const run = (id: number, isDeleted: boolean) => ({
  id,
  projectId: 7,
  name: `Run ${id}`,
  stateId: 1,
  isCompleted: false,
  isDeleted,
});

function update(
  before: Array<Record<string, unknown>>,
  after: Array<Record<string, unknown>>
) {
  return afterEntityMutation({
    model: "TestRuns",
    action: "update",
    client: {},
    loadAfterMutationEntities: async () => after,
    beforeMutationEntities: before,
  });
}

describe("sideEffectsPlugin: failure pattern stats of a run", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["deleted", false, true],
    ["restored", true, false],
  ])("queues a stats job when a run is %s", async (_label, was, is) => {
    await update([run(5, was)], [run(5, is)]);
    expect(enqueueFailureTriageForRun).toHaveBeenCalledTimes(1);
    expect(enqueueFailureTriageForRun).toHaveBeenCalledWith(
      expect.objectContaining({
        testRunId: 5,
        projectId: 7,
        recomputeStats: true,
      })
    );
  });

  it("pairs the rows of a bulk delete by id", async () => {
    await update(
      [run(5, false), run(6, true), run(8, false)],
      [run(6, true), run(8, true), run(5, true)]
    );
    const ids = vi
      .mocked(enqueueFailureTriageForRun)
      .mock.calls.map(([data]) => data.testRunId);
    expect(ids.sort()).toEqual([5, 8]);
  });

  it("queues nothing when the flag did not change", async () => {
    await update([run(5, false)], [{ ...run(5, false), name: "Renamed" }]);
    expect(enqueueFailureTriageForRun).not.toHaveBeenCalled();
    expect(enqueueRunCasesForecastUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ["deleted", false, true],
    ["restored", true, false],
  ])(
    "recomputes the forecasts of the run's cases when a run is %s",
    async (_label, was, is) => {
      await update([run(5, was)], [run(5, is)]);
      expect(enqueueRunCasesForecastUpdate).toHaveBeenCalledTimes(1);
      expect(vi.mocked(enqueueRunCasesForecastUpdate).mock.calls[0][1]).toBe(5);
    }
  );
});
