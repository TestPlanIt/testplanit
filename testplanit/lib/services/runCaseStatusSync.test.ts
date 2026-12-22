import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  syncRunCaseStatusAfterResultEdit,
  syncRunCaseStatusAfterResultRemoval,
} from "./runCaseStatusSync";

/**
 * Statuses used across the fixtures. Only the (isSuccess, isFailure,
 * isCompleted) triplet and `order` matter to the rollup; names are cosmetic.
 */
const STATUSES = [
  {
    id: 1,
    systemName: "untested",
    isSuccess: false,
    isFailure: false,
    isCompleted: false,
    order: 0,
  },
  {
    id: 2,
    systemName: "passed",
    isSuccess: true,
    isFailure: false,
    isCompleted: true,
    order: 1,
  },
  {
    id: 3,
    systemName: "failed",
    isSuccess: false,
    isFailure: true,
    isCompleted: true,
    order: 2,
  },
  {
    id: 4,
    systemName: "skipped",
    isSuccess: false,
    isFailure: false,
    isCompleted: true,
    order: 3,
  },
];

const statusById = (id: number | null) =>
  id == null ? null : (STATUSES.find((s) => s.id === id) ?? null);

const EARLIER = new Date("2026-11-30T10:00:00Z");
const LATER = new Date("2026-11-30T12:00:00Z");

/** A tester's result as the sync reads it. */
const manual = (id: number, statusId: number, executedAt = EARLIER) => ({
  id,
  statusId,
  status: { systemName: statusById(statusId)?.systemName ?? null },
  executedAt,
});

/** A CI result as the sync reads it. */
const ci = (id: number, statusId: number, createdAt = LATER) => ({
  id,
  statusId,
  status: { systemName: statusById(statusId)?.systemName ?? null },
  createdAt,
});

function makeTx(testRunType = "REGULAR") {
  return {
    testRunResults: { findFirst: vi.fn().mockResolvedValue(null) },
    jUnitTestResult: { findFirst: vi.fn().mockResolvedValue(null) },
    testRunCases: {
      update: vi.fn().mockResolvedValue({}),
      findUnique: vi.fn().mockResolvedValue({
        testRunId: 7,
        repositoryCaseId: 70,
        testRun: { testRunType },
      }),
    },
    testRunCaseIteration: {
      update: vi.fn().mockResolvedValue({}),
      findMany: vi.fn().mockResolvedValue([]),
    },
    status: { findMany: vi.fn().mockResolvedValue(STATUSES) },
  };
}

const iterations = (statusIds: Array<number | null>) =>
  statusIds.map((id) => ({ statusId: id, status: statusById(id) }));

describe("syncRunCaseStatusAfterResultEdit", () => {
  let tx: ReturnType<typeof makeTx>;

  beforeEach(() => {
    tx = makeTx();
  });

  describe("non-parameterized (legacy) path", () => {
    it("writes the edited status onto the run case when the edited result is the latest", async () => {
      tx.testRunResults.findFirst.mockResolvedValue(manual(99, 3));

      await syncRunCaseStatusAfterResultEdit(tx, {
        testRunCaseId: 850743,
        resultId: 99,
        iterationId: null,
        statusId: 3,
      });

      expect(tx.testRunCases.update).toHaveBeenCalledWith({
        where: { id: 850743 },
        data: { statusId: 3 },
      });
      // Legacy path never touches iterations.
      expect(tx.testRunCaseIteration.update).not.toHaveBeenCalled();
    });

    it("orders by executedAt then id, ignores soft-deleted results, and reads the run's CI results without an iteration", async () => {
      tx.testRunResults.findFirst.mockResolvedValue(manual(99, 2));

      await syncRunCaseStatusAfterResultEdit(tx, {
        testRunCaseId: 10,
        resultId: 99,
        iterationId: null,
        statusId: 2,
      });

      expect(tx.testRunResults.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { testRunCaseId: 10, isDeleted: false },
          orderBy: [{ executedAt: "desc" }, { id: "desc" }],
        })
      );
      expect(tx.jUnitTestResult.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            statusId: { not: null },
            repositoryCaseId: 70,
            iterationId: null,
            testSuite: { testRunId: 7 },
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        })
      );
    });

    it("leaves the run case alone when an older attempt is edited", async () => {
      // A newer attempt exists, so it — not the edited row — speaks for the case.
      tx.testRunResults.findFirst.mockResolvedValue(manual(100, 2));

      await syncRunCaseStatusAfterResultEdit(tx, {
        testRunCaseId: 10,
        resultId: 99,
        iterationId: null,
        statusId: 3,
      });

      expect(tx.testRunCases.update).not.toHaveBeenCalled();
    });

    it("leaves the run case alone when a CI result came in after the edited one", async () => {
      tx.testRunResults.findFirst.mockResolvedValue(manual(99, 3, EARLIER));
      tx.jUnitTestResult.findFirst.mockResolvedValue(ci(5, 2, LATER));

      await syncRunCaseStatusAfterResultEdit(tx, {
        testRunCaseId: 10,
        resultId: 99,
        iterationId: null,
        statusId: 3,
      });

      expect(tx.testRunCases.update).not.toHaveBeenCalled();
    });

    it("stamps completion from the edited result on a hybrid run", async () => {
      tx = makeTx("HYBRID");
      tx.testRunResults.findFirst.mockResolvedValue(manual(99, 1));

      await syncRunCaseStatusAfterResultEdit(tx, {
        testRunCaseId: 10,
        resultId: 99,
        iterationId: null,
        statusId: 1,
      });

      expect(tx.testRunCases.update).toHaveBeenCalledWith({
        where: { id: 10 },
        data: { statusId: 1, isCompleted: false, completedAt: null },
      });
    });

    it("is a no-op when no live result remains", async () => {
      await syncRunCaseStatusAfterResultEdit(tx, {
        testRunCaseId: 10,
        resultId: 99,
        iterationId: null,
        statusId: 3,
      });

      expect(tx.testRunCases.update).not.toHaveBeenCalled();
    });
  });

  describe("parameterized (iteration) path", () => {
    it("re-points the edited iteration and rolls the case up to the failure", async () => {
      // Iteration 500 was just edited passed -> failed; 501 stayed passed.
      tx.testRunResults.findFirst.mockResolvedValue(manual(99, 3));
      tx.testRunCaseIteration.findMany.mockResolvedValue(iterations([3, 2]));

      await syncRunCaseStatusAfterResultEdit(tx, {
        testRunCaseId: 10,
        resultId: 99,
        iterationId: 500,
        statusId: 3,
      });

      expect(tx.testRunResults.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { iterationId: 500, isDeleted: false },
        })
      );
      expect(tx.jUnitTestResult.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { statusId: { not: null }, iterationId: 500 },
        })
      );
      expect(tx.testRunCaseIteration.update).toHaveBeenCalledWith({
        where: { id: 500 },
        data: { statusId: 3, isCompleted: true, completedAt: EARLIER },
      });
      expect(tx.testRunCases.update).toHaveBeenCalledWith({
        where: { id: 10 },
        data: {
          statusId: 3,
          passedIterations: 1,
          failedIterations: 1,
          skippedIterations: 0,
        },
      });
    });

    it("keeps the iteration on its newest result when an older attempt is edited", async () => {
      // Result 99 (older) was edited to Failed; result 100 (Passed) is newer.
      tx.testRunResults.findFirst.mockResolvedValue(manual(100, 2, LATER));
      tx.testRunCaseIteration.findMany.mockResolvedValue(iterations([2]));

      await syncRunCaseStatusAfterResultEdit(tx, {
        testRunCaseId: 10,
        resultId: 99,
        iterationId: 500,
        statusId: 3,
      });

      expect(tx.testRunCaseIteration.update).toHaveBeenCalledWith({
        where: { id: 500 },
        data: { statusId: 2, isCompleted: true, completedAt: LATER },
      });
    });

    it("keeps the iteration on a CI result that came in after the edited one", async () => {
      tx.testRunResults.findFirst.mockResolvedValue(manual(99, 3, EARLIER));
      tx.jUnitTestResult.findFirst.mockResolvedValue(ci(5, 2, LATER));
      tx.testRunCaseIteration.findMany.mockResolvedValue(iterations([2]));

      await syncRunCaseStatusAfterResultEdit(tx, {
        testRunCaseId: 10,
        resultId: 99,
        iterationId: 500,
        statusId: 3,
      });

      expect(tx.testRunCaseIteration.update).toHaveBeenCalledWith({
        where: { id: 500 },
        data: { statusId: 2, isCompleted: true, completedAt: LATER },
      });
    });

    it("leaves an iteration not completed when its result is edited to Untested", async () => {
      tx.testRunResults.findFirst.mockResolvedValue(manual(99, 1));
      tx.testRunCaseIteration.findMany.mockResolvedValue(iterations([1, 2]));

      await syncRunCaseStatusAfterResultEdit(tx, {
        testRunCaseId: 10,
        resultId: 99,
        iterationId: 500,
        statusId: 1,
      });

      expect(tx.testRunCaseIteration.update).toHaveBeenCalledWith({
        where: { id: 500 },
        data: { statusId: 1, isCompleted: false, completedAt: null },
      });
    });

    it("rolls back to passed when the last failing iteration is edited away", async () => {
      tx.testRunResults.findFirst.mockResolvedValue(manual(99, 2));
      tx.testRunCaseIteration.findMany.mockResolvedValue(iterations([2, 2, 4]));

      await syncRunCaseStatusAfterResultEdit(tx, {
        testRunCaseId: 10,
        resultId: 99,
        iterationId: 500,
        statusId: 2,
      });

      expect(tx.testRunCases.update).toHaveBeenCalledWith({
        where: { id: 10 },
        data: {
          statusId: 2,
          passedIterations: 2,
          failedIterations: 0,
          skippedIterations: 1,
        },
      });
    });

    it("never recomputes totalIterations (owned by fan-out)", async () => {
      tx.testRunResults.findFirst.mockResolvedValue(manual(99, 3));
      tx.testRunCaseIteration.findMany.mockResolvedValue(iterations([3]));

      await syncRunCaseStatusAfterResultEdit(tx, {
        testRunCaseId: 10,
        resultId: 99,
        iterationId: 500,
        statusId: 3,
      });

      const data = tx.testRunCases.update.mock.calls[0][0].data;
      expect(data).not.toHaveProperty("totalIterations");
    });

    it("falls back to the edited status when the case has no live iterations", async () => {
      tx.testRunResults.findFirst.mockResolvedValue(manual(99, 3));
      tx.testRunCaseIteration.findMany.mockResolvedValue([]);

      await syncRunCaseStatusAfterResultEdit(tx, {
        testRunCaseId: 10,
        resultId: 99,
        iterationId: 500,
        statusId: 3,
      });

      expect(tx.testRunCases.update).toHaveBeenCalledWith({
        where: { id: 10 },
        data: {
          statusId: 3,
          passedIterations: 0,
          failedIterations: 0,
          skippedIterations: 0,
        },
      });
    });
  });
});

describe("syncRunCaseStatusAfterResultRemoval", () => {
  let tx: ReturnType<typeof makeTx>;

  beforeEach(() => {
    tx = makeTx();
  });

  it("falls back to the surviving result's status", async () => {
    // The newest result was deleted; the previous attempt (Failed) survives.
    tx.testRunResults.findFirst.mockResolvedValue(manual(98, 3));

    await syncRunCaseStatusAfterResultRemoval(tx, {
      testRunCaseId: 850743,
      iterationId: null,
    });

    expect(tx.testRunCases.update).toHaveBeenCalledWith({
      where: { id: 850743 },
      data: { statusId: 3 },
    });
  });

  it("clears the case back to untested when the last result is removed", async () => {
    await syncRunCaseStatusAfterResultRemoval(tx, {
      testRunCaseId: 10,
      iterationId: null,
    });

    expect(tx.testRunCases.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data: { statusId: null },
    });
  });

  it("falls back to a CI result newer than the surviving tester result on a hybrid run, and stamps completion from it", async () => {
    tx = makeTx("HYBRID");
    tx.testRunResults.findFirst.mockResolvedValue(manual(98, 3, EARLIER));
    tx.jUnitTestResult.findFirst.mockResolvedValue(ci(5, 2, LATER));

    await syncRunCaseStatusAfterResultRemoval(tx, {
      testRunCaseId: 10,
      iterationId: null,
    });

    expect(tx.testRunCases.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data: { statusId: 2, isCompleted: true, completedAt: LATER },
    });
  });

  it("leaves a hybrid run case not completed when nothing is left", async () => {
    tx = makeTx("HYBRID");

    await syncRunCaseStatusAfterResultRemoval(tx, {
      testRunCaseId: 10,
      iterationId: null,
    });

    expect(tx.testRunCases.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data: { statusId: null, isCompleted: false, completedAt: null },
    });
  });

  it("skips automated runs, whose status the import pipeline owns", async () => {
    tx = makeTx("JUNIT");

    await syncRunCaseStatusAfterResultRemoval(tx, {
      testRunCaseId: 10,
      iterationId: null,
    });

    expect(tx.testRunCases.update).not.toHaveBeenCalled();
    expect(tx.testRunResults.findFirst).not.toHaveBeenCalled();
  });

  it("is a no-op when the run case no longer exists", async () => {
    tx.testRunCases.findUnique.mockResolvedValue(null);

    await syncRunCaseStatusAfterResultRemoval(tx, {
      testRunCaseId: 10,
      iterationId: null,
    });

    expect(tx.testRunCases.update).not.toHaveBeenCalled();
  });

  it("re-points the iteration at its surviving result and re-rolls the case", async () => {
    tx.testRunResults.findFirst.mockResolvedValue(manual(98, 2));
    tx.testRunCaseIteration.findMany.mockResolvedValue(iterations([2, 2]));

    await syncRunCaseStatusAfterResultRemoval(tx, {
      testRunCaseId: 10,
      iterationId: 500,
    });

    // Completed as of the result it now stands on.
    expect(tx.testRunCaseIteration.update).toHaveBeenCalledWith({
      where: { id: 500 },
      data: { statusId: 2, isCompleted: true, completedAt: EARLIER },
    });
    expect(tx.testRunCases.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data: {
        statusId: 2,
        passedIterations: 2,
        failedIterations: 0,
        skippedIterations: 0,
      },
    });
  });

  it("keeps the CI status when a tester's only result on the iteration is removed", async () => {
    tx = makeTx("HYBRID");
    tx.jUnitTestResult.findFirst.mockResolvedValue(ci(5, 3, EARLIER));
    tx.testRunCaseIteration.findMany.mockResolvedValue(iterations([3]));

    await syncRunCaseStatusAfterResultRemoval(tx, {
      testRunCaseId: 10,
      iterationId: 500,
    });

    expect(tx.testRunCaseIteration.update).toHaveBeenCalledWith({
      where: { id: 500 },
      data: { statusId: 3, isCompleted: true, completedAt: EARLIER },
    });
  });

  it("leaves the iteration not completed when its surviving result was recorded as Untested", async () => {
    // A pass recorded after a reset was deleted; the reset result survives.
    tx.testRunResults.findFirst.mockResolvedValue(manual(98, 1));
    tx.testRunCaseIteration.findMany.mockResolvedValue(iterations([1]));

    await syncRunCaseStatusAfterResultRemoval(tx, {
      testRunCaseId: 10,
      iterationId: 500,
    });

    expect(tx.testRunCaseIteration.update).toHaveBeenCalledWith({
      where: { id: 500 },
      data: { statusId: 1, isCompleted: false, completedAt: null },
    });
  });

  it("clears the iteration back to incomplete when its last result is removed", async () => {
    tx.testRunCaseIteration.findMany.mockResolvedValue(iterations([null]));

    await syncRunCaseStatusAfterResultRemoval(tx, {
      testRunCaseId: 10,
      iterationId: 500,
    });

    expect(tx.testRunCaseIteration.update).toHaveBeenCalledWith({
      where: { id: 500 },
      data: { statusId: null, isCompleted: false, completedAt: null },
    });
    // Nothing recorded on any iteration → the case has no status (Pending).
    expect(tx.testRunCases.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data: {
        statusId: null,
        passedIterations: 0,
        failedIterations: 0,
        skippedIterations: 0,
      },
    });
  });
});
