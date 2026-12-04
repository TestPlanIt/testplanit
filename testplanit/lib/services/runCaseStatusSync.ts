/**
 * Keeps the denormalized `TestRunCases.statusId` in sync when an existing
 * result is edited in place.
 *
 * `TestRunCases.statusId` is the column every run-level view reads: the donut
 * counts and per-status totals in `getRegularRunSummary`, the per-case status
 * chip in the run detail page, and the run/case exports. It is NOT derived at
 * read time — `submit-result` writes it on every submission (directly on the
 * legacy path, via the worst-of rollup on the parameterized path).
 *
 * `edit-result` used to write only the `TestRunResults` row, so an in-place
 * edit left that column holding the pre-edit outcome. The Test Result History
 * (which reads the result rows) showed the new status while the run still
 * showed the old one — a case edited Passed → Failed kept reporting green.
 *
 * These helpers close that gap by re-deriving the case status after an edit
 * using the same rules `submit-result` applies when recording one.
 */

import {
  computeWorstOfStatus,
  type RollupStatus,
} from "~/lib/services/iterationRollup";
import { isAutomatedTestRunType } from "~/utils/testResultTypes";
import { completionStamp } from "~/utils/untestedStatus";

/**
 * Minimal structural shape of the client used here — accepts both the
 * singleton and a `TxClient`. Callers pass their active transaction so the
 * status sync commits (or rolls back) with the result write itself.
 */
type SyncTx = {
  testRunResults: { findFirst: (args: any) => Promise<any> };
  jUnitTestResult: { findFirst: (args: any) => Promise<any> };
  testRunCases: {
    update: (args: any) => Promise<any>;
    findUnique: (args: any) => Promise<any>;
  };
  testRunCaseIteration: {
    update: (args: any) => Promise<any>;
    findMany: (args: any) => Promise<any[]>;
  };
  status: { findMany: (args: any) => Promise<any[]> };
};

type StandingResult = {
  /** The tester's result row, or null when a CI result is newer. */
  resultId: number | null;
  statusId: number;
  status: { systemName: string | null } | null;
  at: Date;
};

const STANDING_SELECT = {
  id: true,
  statusId: true,
  status: { select: { systemName: true } },
} as const;

/**
 * The result an iteration or a run case stands on: its newest live tester
 * result or its newest CI result, whichever was written last. A CI result
 * counts from when it was imported, the moment it overwrote the status.
 */
async function standingResult(
  tx: SyncTx,
  scope:
    | { iterationId: number }
    | { testRunCaseId: number; testRunId: number; repositoryCaseId: number }
): Promise<StandingResult | null> {
  const isIteration = "iterationId" in scope;
  const [manual, ci] = await Promise.all([
    tx.testRunResults.findFirst({
      where: isIteration
        ? { iterationId: scope.iterationId, isDeleted: false }
        : { testRunCaseId: scope.testRunCaseId, isDeleted: false },
      orderBy: [{ executedAt: "desc" }, { id: "desc" }],
      select: { ...STANDING_SELECT, executedAt: true },
    }),
    tx.jUnitTestResult.findFirst({
      where: {
        statusId: { not: null },
        ...(isIteration
          ? { iterationId: scope.iterationId }
          : {
              repositoryCaseId: scope.repositoryCaseId,
              iterationId: null,
              testSuite: { testRunId: scope.testRunId },
            }),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { ...STANDING_SELECT, createdAt: true },
    }),
  ]);
  if (ci && (!manual || ci.createdAt > manual.executedAt)) {
    return {
      resultId: null,
      statusId: ci.statusId,
      status: ci.status,
      at: ci.createdAt,
    };
  }
  if (manual) {
    return {
      resultId: manual.id,
      statusId: manual.statusId,
      status: manual.status,
      at: manual.executedAt,
    };
  }
  return null;
}

/** Points an iteration at the result it stands on, or clears it. */
async function restampIteration(
  tx: SyncTx,
  iterationId: number
): Promise<void> {
  const standing = await standingResult(tx, { iterationId });
  await tx.testRunCaseIteration.update({
    where: { id: iterationId },
    data: standing
      ? {
          statusId: standing.statusId,
          ...completionStamp(standing.status, standing.at),
        }
      : { statusId: null, isCompleted: false, completedAt: null },
  });
}

async function loadRunCase(tx: SyncTx, testRunCaseId: number) {
  return tx.testRunCases.findUnique({
    where: { id: testRunCaseId },
    select: {
      testRunId: true,
      repositoryCaseId: true,
      testRun: { select: { testRunType: true } },
    },
  }) as Promise<{
    testRunId: number;
    repositoryCaseId: number;
    testRun: { testRunType: string };
  } | null>;
}

/**
 * The run-case write for a case without iterations. A hybrid run also stamps
 * completion from the result, as recording one does.
 */
function runCaseData(
  testRunType: string,
  standing: StandingResult | null
): Record<string, unknown> {
  if (!standing) {
    return testRunType === "HYBRID"
      ? { statusId: null, isCompleted: false, completedAt: null }
      : { statusId: null };
  }
  return testRunType === "HYBRID"
    ? {
        statusId: standing.statusId,
        ...completionStamp(standing.status, standing.at),
      }
    : { statusId: standing.statusId };
}

export interface SyncRunCaseStatusAfterResultEditParams {
  testRunCaseId: number;
  /** The result row that was just edited. */
  resultId: number;
  /** The edited result's iteration, or null for a non-parameterized case. */
  iterationId: number | null;
  /** The status the result was edited to. */
  statusId: number;
}

/**
 * Re-derives and persists `TestRunCases.statusId` (plus the iteration
 * counters, when parameterized) after a result's status was edited.
 *
 * Only the result an iteration or case stands on speaks for it: editing an
 * older attempt, or a tester's result that a later CI import overwrote,
 * changes nothing here.
 *
 * Must be called inside the same transaction as the result update.
 */
export async function syncRunCaseStatusAfterResultEdit(
  tx: SyncTx,
  params: SyncRunCaseStatusAfterResultEditParams
): Promise<void> {
  const { testRunCaseId, resultId, iterationId, statusId } = params;

  if (iterationId != null) {
    await restampIteration(tx, iterationId);
    await rollupRunCaseFromIterations(tx, testRunCaseId, statusId);
    return;
  }

  const runCase = await loadRunCase(tx, testRunCaseId);
  if (!runCase) return;
  const standing = await standingResult(tx, {
    testRunCaseId,
    testRunId: runCase.testRunId,
    repositoryCaseId: runCase.repositoryCaseId,
  });
  if (!standing || standing.resultId !== resultId) return;

  await tx.testRunCases.update({
    where: { id: testRunCaseId },
    data: runCaseData(runCase.testRun.testRunType, standing),
  });
}

/**
 * Re-derives `TestRunCases.statusId` after a result was soft-deleted or
 * restored, falling back to whatever live result remains — the previous
 * attempt, a CI result, or "untested" (null) when nothing is left.
 *
 * Unlike the edit path this is deliberately **skipped for automated runs**.
 * A manual edit states an explicit outcome for a specific result, so writing
 * it through is right for any run type; a removal instead has to *infer* the
 * replacement, and on JUnit-family runs the case status is owned by the import
 * pipeline (`/api/test-results/import`, `junitIterationRouter`) across attempts
 * rather than by the newest result row. Inferring there would fight the
 * importer — ~900 automated cases in the current DB legitimately hold a status
 * that is not their newest result's. Those runs are left to the importer, which
 * rewrites the status on the next import.
 *
 * Must be called inside the same transaction as the delete/restore.
 */
export async function syncRunCaseStatusAfterResultRemoval(
  tx: SyncTx,
  params: { testRunCaseId: number; iterationId: number | null }
): Promise<void> {
  const { testRunCaseId, iterationId } = params;

  const runCase = await loadRunCase(tx, testRunCaseId);
  if (!runCase) return;
  if (isAutomatedTestRunType(runCase.testRun.testRunType)) return;

  if (iterationId != null) {
    await restampIteration(tx, iterationId);
    await rollupRunCaseFromIterations(tx, testRunCaseId, null);
    return;
  }

  // Nothing left → back to untested. `TestRunCases.statusId` is nullable and
  // null is what the run views already render as Untested/Pending, so this
  // is the same state a never-executed case has.
  const standing = await standingResult(tx, {
    testRunCaseId,
    testRunId: runCase.testRunId,
    repositoryCaseId: runCase.repositoryCaseId,
  });
  await tx.testRunCases.update({
    where: { id: testRunCaseId },
    data: runCaseData(runCase.testRun.testRunType, standing),
  });
}

/**
 * Recomputes a parameterized run-case's rolled-up status and its
 * passed/failed/skipped iteration counters from its live iterations.
 *
 * `totalIterations` is deliberately untouched: it is owned by fan-out
 * (`iterationFanOut`) and is not a function of recorded results.
 *
 * @param fallbackStatusId Written when the rollup yields null — i.e. no status
 *   resolved at all. The edit path passes the edited status; the removal path
 *   passes null (untested), since it has no outcome to assert.
 */
export async function rollupRunCaseFromIterations(
  tx: SyncTx,
  testRunCaseId: number,
  fallbackStatusId: number | null
): Promise<void> {
  const iterations = await tx.testRunCaseIteration.findMany({
    where: { testRunCaseId, isDeleted: false },
    select: {
      statusId: true,
      status: {
        select: {
          id: true,
          systemName: true,
          isSuccess: true,
          isFailure: true,
          isCompleted: true,
        },
      },
    },
  });

  const allStatuses = await tx.status.findMany({
    where: { isDeleted: false },
    select: {
      id: true,
      systemName: true,
      isSuccess: true,
      isFailure: true,
      isCompleted: true,
      order: true,
    },
  });
  const statusMap = new Map<number, RollupStatus>(
    allStatuses.map((s) => [
      s.id,
      {
        id: s.id,
        systemName: s.systemName,
        isSuccess: s.isSuccess,
        isFailure: s.isFailure,
        isCompleted: s.isCompleted,
        order: s.order,
      },
    ])
  );

  const rollupStatusId = computeWorstOfStatus(
    iterations.map((it) => ({ statusId: it.statusId })),
    statusMap
  );

  const passedCount = iterations.filter(
    (it) => it.status?.isSuccess === true
  ).length;
  const failedCount = iterations.filter(
    (it) => it.status?.isFailure === true
  ).length;
  const skippedCount = iterations.filter(
    (it) =>
      it.status != null &&
      it.status.isSuccess === false &&
      it.status.isFailure === false &&
      it.status.isCompleted === true
  ).length;

  await tx.testRunCases.update({
    where: { id: testRunCaseId },
    data: {
      statusId: rollupStatusId ?? fallbackStatusId,
      passedIterations: passedCount,
      failedIterations: failedCount,
      skippedIterations: skippedCount,
    },
  });
}
