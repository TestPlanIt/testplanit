import { auditedTransaction } from "~/lib/audit/auditedTransaction";
import { baseDb } from "~/lib/db";
import { getIterationGenerationQueue } from "~/lib/queues";
import { captureAuditEvent } from "~/lib/services/auditLog";
import {
  computePreflight,
  readCardinalityThresholds,
} from "~/lib/services/iterationCardinality";
import {
  materializeIterations,
  WITHOUT_ITERATIONS,
} from "~/lib/services/iterationFanOut";
import { resolvePreflightCaseInputs } from "~/lib/services/preflightCaseInputs";
import type { PreflightResult } from "~/lib/types/iterationCardinality";
import type { DbClient, TxClient } from "~/lib/zenstack";

type Preflight = Pick<PreflightResult, "perCase" | "thresholds">;

export type GenerateIterationsResult = Preflight & {
  iterationCount: number;
} & (
    | { outcome: "done"; parameterizedRunCaseCount: number }
    | { outcome: "queued"; jobId: string | undefined }
    | { outcome: "refused" }
    | { outcome: "unavailable" }
  );

/**
 * Gives the data-driven cases of a run their iterations, one per dataset row.
 * Call it after cases were added to a run, however they got there. Cases that
 * have iterations are left alone. A large number is handed to a worker, and
 * one over the cap is refused.
 *
 * The caller has checked that the user may change the run.
 */
export async function generateRunIterations(
  run: { id: number; projectId: number },
  user: { id: string },
  {
    db = baseDb,
    tenantId,
    transaction = auditedTransaction,
  }: {
    db?: DbClient;
    tenantId?: string;
    transaction?: <T>(work: (tx: TxClient) => Promise<T>) => Promise<T>;
  } = {}
): Promise<GenerateIterationsResult> {
  const runCases = await db.testRunCases.findMany({
    where: {
      testRunId: run.id,
      isDeleted: false,
      repositoryCase: { hasParameters: true, isDeleted: false },
      ...WITHOUT_ITERATIONS,
    },
    select: { repositoryCaseId: true },
  });
  const inputs = await resolvePreflightCaseInputs(db as never, {
    caseIds: runCases.map((runCase) => runCase.repositoryCaseId),
    projectId: run.projectId,
  });
  // Each configuration is a run of its own, so a row is one iteration here.
  const { total, perCase, thresholds, classification } = computePreflight(
    inputs,
    1,
    readCardinalityThresholds()
  );
  const shared = { perCase, thresholds };

  const audit = (metadata: Record<string, unknown>) =>
    captureAuditEvent({
      action: "BULK_CREATE",
      entityType: "TestRunCaseIteration",
      entityId: String(run.id),
      projectId: run.projectId,
      metadata: { testRunId: run.id, ...metadata },
    }).catch(() => {
      // Audit is best-effort.
    });

  if (classification === "hardRefuse") {
    return { ...shared, outcome: "refused", iterationCount: total };
  }
  if (classification === "sync") {
    if (runCases.length === 0) {
      return {
        ...shared,
        outcome: "done",
        iterationCount: 0,
        parameterizedRunCaseCount: 0,
      };
    }
    const { iterationCount, parameterizedRunCaseCount } = await transaction(
      (tx) => materializeIterations(run.id, tx)
    );
    void audit({ iterationCount, parameterizedRunCaseCount, async: false });
    return {
      ...shared,
      outcome: "done",
      iterationCount,
      parameterizedRunCaseCount,
    };
  }

  const queue = getIterationGenerationQueue();
  if (!queue) {
    return { ...shared, outcome: "unavailable", iterationCount: total };
  }
  const job = await queue.add("generate", {
    testRunId: run.id,
    userId: user.id,
    tenantId,
  });
  void audit({
    iterationCount: total,
    async: true,
    jobId: job.id,
    classification,
  });
  return {
    ...shared,
    outcome: "queued",
    iterationCount: total,
    jobId: job.id,
  };
}
