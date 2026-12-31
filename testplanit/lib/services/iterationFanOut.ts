import type { JsonValue } from "@zenstackhq/orm";
import type { TxClient } from "~/lib/zenstack";

import {
  parameterNamesOfColumns,
  sensitiveColumnsByDataSet,
  sensitiveNames,
} from "~/lib/services/sensitiveColumns";
import { applyMapping } from "~/lib/utils/datasetMapping";
import { lookupColumn, lookupOptions } from "~/lib/utils/lookupOptions";

// Re-export the pure mapping helpers for ergonomic server-side usage. The
// canonical implementation lives in `~/lib/utils/datasetMapping`. Client
// consumers MUST import directly from that module so the bundler does not
// pull this file (and its Prisma types) into the client bundle.
export { applyMapping, SKIP_SENTINEL } from "~/lib/utils/datasetMapping";

/**
 * Iteration fan-out service.
 *
 * Materializes the snapshot + iteration rows for every parameterized
 * TestRunCase belonging to a given TestRun. The "all-or-nothing at run
 * creation" decision (Phase 3 CONTEXT.md decision 2) means this helper is
 * always called inside a single Prisma transaction — either by the
 * synchronous `/api/test-runs/[runId]/generate-iterations` route or by the
 * `iterationGenerationWorker` BullMQ processor.
 *
 * Key invariants enforced here:
 *   1. Snapshot is the historical record. The dataset rows captured into
 *      `TestRunCaseDataSetSnapshot.rowsJson` are the source of truth for
 *      the run; subsequent edits to the source DataSet must NEVER affect
 *      iteration playback (ITER-01).
 *   2. Each iteration row carries its own `valuesJson` (a copy of the
 *      snapshot row), so future per-iteration value overrides (ITER-07)
 *      mutate only that row without touching the snapshot.
 *   3. The schema field for ordering is `rowIndex` — NOT iterationOrder.
 *      Using the wrong name fails at runtime with column-not-found.
 *   4. Counters (`totalIterations`) are written transactionally. Pass/fail
 *      counters stay at zero until iteration results land (Wave 2, Task 6).
 *   5. Repeat calls are safe: a TestRunCase that already has iterations is
 *      skipped, so calling this after cases are added to a run fans out only
 *      the new ones. One whose snapshot had no rows is tried again.
 *
 * Cross-project safety: the dataset query is filtered by `projectId =
 * testRun.projectId` per the Phase 1 carry-forward (DataSet @@deny does
 * not block cross-project READS, only create/update).
 */

export interface MaterializeIterationsResult {
  /** Total iteration rows materialized across all parameterized run-cases */
  iterationCount: number;
  /** Number of TestRunCases that had hasParameters=true */
  parameterizedRunCaseCount: number;
  /** Per-run-case counts; same length as parameterizedRunCaseCount */
  perRunCase: Array<{
    testRunCaseId: number;
    iterationCount: number;
    snapshotId: number;
  }>;
}

/**
 * Optional progress callback. Called periodically with cumulative counts
 * so the BullMQ worker can emit job.updateProgress({processed, total})
 * without coupling the helper to the queue API.
 *
 * The cadence is controlled by the caller via `progressIntervalCases`
 * (default: every 50 cases).
 */
export type MaterializeProgressCallback = (info: {
  processedCases: number;
  totalCases: number;
  iterationsSoFar: number;
}) => void | Promise<void>;

export interface MaterializeIterationsOptions {
  /** Emit progress every N cases processed (default: 50) */
  progressIntervalCases?: number;
  /** Optional progress callback (worker hooks job.updateProgress here) */
  onProgress?: MaterializeProgressCallback;
}

/**
 * Run cases without iterations: fan-out has yet to give them any, or their
 * dataset had no rows when it last did. One with a result was executed as a
 * whole case already, and keeps that.
 */
export const WITHOUT_ITERATIONS = {
  iterations: { none: { isDeleted: false } },
  results: { none: { isDeleted: false } },
} as const;

/**
 * Fan out every parameterized TestRunCase for the given run.
 *
 * Loads each TestRunCase row whose RepositoryCase has hasParameters=true and
 * that has no dataset snapshot yet (so repeat calls are safe),
 * snapshots the case's parameters + dataset rows, then materializes one
 * TestRunCaseIteration per row. All writes happen inside the caller-owned
 * transaction `tx`.
 *
 * The caller MUST own the transaction. This helper does not start one
 * because the route layer needs to combine fan-out with other writes
 * (e.g., audit emission, downstream notifications) atomically.
 *
 * @returns counts for the route to surface in its response payload.
 */
export async function materializeIterations(
  testRunId: number,
  tx: TxClient,
  options: MaterializeIterationsOptions = {}
): Promise<MaterializeIterationsResult> {
  const progressIntervalCases = Math.max(
    1,
    options.progressIntervalCases ?? 50
  );

  // 1. Resolve the run's projectId once. Used as the cross-project filter
  //    on every dataset query below.
  const run = await tx.testRuns.findUnique({
    where: { id: testRunId },
    select: { id: true, projectId: true },
  });
  if (!run) {
    throw new Error(`TestRun ${testRunId} not found`);
  }

  // 2. Fetch every parameterized TestRunCase for the run.
  //    A case is parameterized iff its RepositoryCase.hasParameters is true.
  //    We do not pre-filter on dataset existence — a parameterized case with
  //    no dataset attached materializes a snapshot with an empty rowsJson and
  //    zero iterations (callers can decide to surface that in the UI).
  const runCases = await tx.testRunCases.findMany({
    where: {
      testRunId,
      isDeleted: false,
      repositoryCase: { hasParameters: true, isDeleted: false },
      ...WITHOUT_ITERATIONS,
    },
    select: {
      id: true,
      repositoryCaseId: true,
      repositoryCase: {
        select: {
          id: true,
          name: true,
          projectId: true,
        },
      },
    },
    orderBy: { id: "asc" },
  });

  const result: MaterializeIterationsResult = {
    iterationCount: 0,
    parameterizedRunCaseCount: runCases.length,
    perRunCase: [],
  };

  // Early-out: nothing to materialize. Caller sees iterationCount=0 and
  // can short-circuit any downstream fan-out follow-ups.
  if (runCases.length === 0) {
    if (options.onProgress) {
      await options.onProgress({
        processedCases: 0,
        totalCases: 0,
        iterationsSoFar: 0,
      });
    }
    return result;
  }

  for (let i = 0; i < runCases.length; i++) {
    const rc = runCases[i];
    const perCase = await materializeForOneCase(
      run.projectId,
      rc.id,
      rc.repositoryCaseId,
      tx
    );
    result.iterationCount += perCase.iterationCount;
    result.perRunCase.push({
      testRunCaseId: rc.id,
      iterationCount: perCase.iterationCount,
      snapshotId: perCase.snapshotId,
    });

    // Emit progress at the configured cadence and on the final iteration.
    if (
      options.onProgress &&
      ((i + 1) % progressIntervalCases === 0 || i === runCases.length - 1)
    ) {
      await options.onProgress({
        processedCases: i + 1,
        totalCases: runCases.length,
        iterationsSoFar: result.iterationCount,
      });
    }
  }

  return result;
}

/**
 * Gives run cases that were put back into a run the rows their datasets have
 * now. Their results went when they were removed.
 */
export async function refreshIterations(
  testRunId: number,
  testRunCaseIds: number[],
  tx: TxClient
): Promise<void> {
  // Held before the cases without results are picked: a result that is being
  // recorded is waited for.
  await tx.$queryRaw`SELECT id FROM "TestRunCases" WHERE id = ANY(${testRunCaseIds}::int[]) ORDER BY id FOR UPDATE`;
  const runCases = await tx.testRunCases.findMany({
    where: {
      id: { in: testRunCaseIds },
      testRunId,
      isDeleted: false,
      repositoryCase: { hasParameters: true, isDeleted: false },
      results: { none: { isDeleted: false } },
    },
    select: {
      id: true,
      repositoryCaseId: true,
      testRun: { select: { projectId: true } },
    },
    orderBy: { id: "asc" },
  });
  for (const { id, repositoryCaseId, testRun } of runCases) {
    await materializeForOneCase(testRun.projectId, id, repositoryCaseId, tx);
  }
}

export type RunCaseDataRow = {
  sourceRowId: number;
  rowIndex: number;
  label: string | null;
  valuesJson: Record<string, unknown>;
};

/** What a run copies from a test case: its parameters and its data rows. */
export interface RunCaseData {
  sourceDataSetId: number | null;
  sourceDataSetName: string;
  sourceVersionId: number | null;
  parameters: Array<{ name: string } & Record<string, unknown>>;
  rows: RunCaseDataRow[];
}

/**
 * The parameters and data rows a run would copy from the test case now.
 * `materializeForOneCase` stores exactly this, and `runCaseDataChanges`
 * compares it with what a run holds.
 */
export async function resolveRunCaseData(
  projectId: number,
  repositoryCaseId: number,
  tx: TxClient
): Promise<RunCaseData> {
  // Fetch case parameters (live, not snapshotted versions). The schema
  // for parameters lives on RepositoryCases.parameters (TestCaseParameter
  // rows); we capture the minimal redaction-relevant fields.
  const parameters = await tx.testCaseParameter.findMany({
    where: { testCaseId: repositoryCaseId, isDeleted: false },
    orderBy: { order: "asc" },
    select: {
      name: true,
      type: true,
      sensitive: true,
      required: true,
      defaultValue: true,
      order: true,
      allowedValuesJson: true,
      lookupDataSetId: true,
    },
  });
  const snapshotParameters = await withLookupOptions(parameters, projectId, tx);

  // Resolve the iteration source. The case's own dataset wins over an
  // assigned shared one when it has rows. An empty one does not: it is
  // created when the Dataset tab is opened. `resolvePreflightCaseInputs`
  // counts by the same rule.
  //
  // Step A: explicit projectId filter on DataSet read. The DataSet @@deny
  // only enforces same-project on create/update, not read.
  const ownerDataset = await tx.dataSet.findFirst({
    where: {
      ownerCaseId: repositoryCaseId,
      projectId,
      isDeleted: false,
    },
    select: {
      id: true,
      name: true,
      rows: {
        where: { isDeleted: false },
        orderBy: { rowIndex: "asc" },
        select: {
          id: true,
          rowIndex: true,
          label: true,
          valuesJson: true,
        },
      },
    },
  });

  type ResolvedSourceRow = RunCaseDataRow;
  type ResolvedSource = {
    id: number;
    name: string;
    rows: ResolvedSourceRow[];
    pinnedVersionId: number | null;
  };

  let resolvedSource: ResolvedSource | null = null;
  // Parameters that take their values from a sensitive column of a shared
  // dataset: sensitive in the run whatever the test case's own flag says.
  let sensitiveFromSource: string[] = [];

  if (ownerDataset) {
    // Kept when no shared dataset takes its place below.
    resolvedSource = {
      id: ownerDataset.id,
      name: ownerDataset.name,
      rows: ownerDataset.rows.map((row, idx) => ({
        sourceRowId: row.id,
        // The iteration's own index; the dataset's has gaps.
        rowIndex: idx,
        label: row.label,
        valuesJson: (row.valuesJson ?? {}) as Record<string, unknown>,
      })),
      pinnedVersionId: null,
    };
  }
  if (!ownerDataset?.rows.length) {
    // Step B: no rows of its own — see if the case has a shared-dataset
    // assignment. The schema enforces at most one assignment per case
    // (CaseSharedDataSetAssignment.caseId is @unique).
    const assignment = await tx.caseSharedDataSetAssignment.findUnique({
      where: { caseId: repositoryCaseId },
      select: {
        sharedDataSetId: true,
        pinnedVersionId: true,
        mappingJson: true,
        sharedDataSet: {
          select: {
            id: true,
            name: true,
            projectId: true,
            version: true,
            isDeleted: true,
          },
        },
      },
    });

    // Defense-in-depth cross-project check. The schema @@deny prevents
    // creating an assignment whose dataset lives in another project, but
    // this resolver runs against the unenhanced client (orchestration
    // path) so we re-check at read time.
    if (
      assignment &&
      assignment.sharedDataSet.projectId === projectId &&
      !assignment.sharedDataSet.isDeleted
    ) {
      const targetVersion = assignment.pinnedVersionId
        ? await tx.dataSetVersion.findUnique({
            where: { id: assignment.pinnedVersionId },
            select: { id: true, rowsJson: true, parametersJson: true },
          })
        : await tx.dataSetVersion.findFirst({
            where: { dataSetId: assignment.sharedDataSetId },
            orderBy: { version: "desc" },
            select: { id: true, rowsJson: true, parametersJson: true },
          });

      if (targetVersion) {
        const mapping = (assignment.mappingJson ?? {}) as Record<
          string,
          string
        >;
        sensitiveFromSource = parameterNamesOfColumns(
          new Set([
            ...((
              await sensitiveColumnsByDataSet(tx as never, [
                assignment.sharedDataSetId,
              ])
            ).get(assignment.sharedDataSetId) ?? []),
            ...sensitiveNames(targetVersion.parametersJson),
          ]),
          mapping
        );
        const versionRows = (targetVersion.rowsJson ?? []) as Array<unknown>;
        const mappedRows: ResolvedSourceRow[] = versionRows.map((row, idx) => {
          // DataSetVersion.rowsJson can store either the augmented snapshot
          // shape ({ valuesJson, label, ... }) or a flat raw-row object.
          // Detect the augmented shape and unwrap.
          const isAugmented =
            typeof row === "object" &&
            row !== null &&
            "valuesJson" in row &&
            typeof (row as Record<string, unknown>).valuesJson === "object" &&
            (row as Record<string, unknown>).valuesJson !== null;
          const raw = isAugmented
            ? ((row as Record<string, unknown>).valuesJson as Record<
                string,
                unknown
              >)
            : ((row ?? {}) as Record<string, unknown>);
          const label =
            typeof row === "object" &&
            row !== null &&
            "label" in row &&
            typeof (row as Record<string, unknown>).label === "string"
              ? ((row as Record<string, unknown>).label as string)
              : null;
          return {
            sourceRowId: idx,
            rowIndex: idx,
            label,
            valuesJson: applyMapping(raw, mapping),
          };
        });
        resolvedSource = {
          id: assignment.sharedDataSetId,
          name: assignment.sharedDataSet.name,
          rows: mappedRows,
          pinnedVersionId: targetVersion.id,
        };
      }
    }
  }

  return {
    sourceDataSetId: resolvedSource?.id ?? null,
    sourceDataSetName: resolvedSource?.name ?? "(no dataset)",
    sourceVersionId: resolvedSource?.pinnedVersionId ?? null,
    parameters: snapshotParameters.map((parameter) =>
      sensitiveFromSource.includes(parameter.name)
        ? { ...parameter, sensitive: true }
        : parameter
    ),
    // A case without parameters has nothing to run a row with.
    rows: (parameters.length > 0 ? (resolvedSource?.rows ?? []) : []).map(
      (row) => ({
        ...row,
        valuesJson: runValues(row.valuesJson, parameters),
      })
    ),
  };
}

/**
 * Whether these parameters and rows differ from the run case's copy, or from
 * the values its iterations hold.
 */
async function givesOtherRows(
  tx: TxClient,
  testRunCaseId: number,
  parameters: unknown,
  rows: unknown
): Promise<boolean> {
  const rowsJson = JSON.stringify(rows);
  const [{ changed }] = await tx.$queryRaw<Array<{ changed: boolean }>>`
    SELECT NOT EXISTS (
             SELECT 1 FROM "TestRunCaseDataSetSnapshot" s
              WHERE s."testRunCaseId" = ${testRunCaseId}
                AND s."parametersJson" = ${JSON.stringify(parameters)}::jsonb
                AND s."rowsJson" = ${rowsJson}::jsonb)
        OR EXISTS (
             SELECT 1 FROM "TestRunCaseIteration" i
              WHERE i."testRunCaseId" = ${testRunCaseId}
                AND i."dataSetSnapshotId" IS NOT NULL
                AND i."valuesJson" IS DISTINCT FROM
                    (${rowsJson}::jsonb -> i."rowIndex" -> 'valuesJson')) AS changed`;
  return changed;
}

/**
 * Materialize the snapshot + iteration rows for ONE TestRunCase.
 *
 * Internal helper — exported for the live-DB integration test only.
 * Production callers go through `materializeIterations`.
 */
export async function materializeForOneCase(
  projectId: number,
  testRunCaseId: number,
  repositoryCaseId: number,
  tx: TxClient,
  data?: RunCaseData
): Promise<{ snapshotId: number; iterationCount: number }> {
  // Held before the copy and its iterations are replaced; a result holds it
  // from the moment it is written.
  await tx.$queryRaw`SELECT id FROM "TestRunCases" WHERE id = ${testRunCaseId} FOR UPDATE`;
  const {
    parameters,
    rows: snapshotRows,
    ...source
  } = data ?? (await resolveRunCaseData(projectId, repositoryCaseId, tx));

  // A case put back into a run has the iterations from before it was removed.
  // Their indexes are taken, so those are filled with the new rows.
  const existing = await tx.testRunCaseIteration.findMany({
    where: { testRunCaseId },
    select: { id: true, rowIndex: true },
  });
  const existingByIndex = new Map(existing.map((it) => [it.rowIndex, it.id]));
  const changed =
    existing.length === 0 ||
    (await givesOtherRows(tx, testRunCaseId, parameters, snapshotRows));

  // Iterations FK to the snapshot, so we must insert it first.
  const snapshotData = {
    ...source,
    parametersJson: parameters as unknown as JsonValue,
    rowsJson: snapshotRows as unknown as JsonValue,
  };
  const snapshot = await tx.testRunCaseDataSetSnapshot.upsert({
    where: { testRunCaseId },
    create: { testRunCaseId, ...snapshotData },
    update: {
      ...snapshotData,
      ...(changed ? { snapshotAt: new Date() } : {}),
      isDeleted: false,
    },
    select: { id: true },
  });

  if (existing.length > 0) {
    await tx.testRunCaseIteration.updateMany({
      where: { testRunCaseId, isDeleted: false },
      data: { isDeleted: true },
    });
  }
  const fresh = [];
  for (const { label, valuesJson, rowIndex } of snapshotRows) {
    const values = {
      label,
      valuesJson: valuesJson as JsonValue,
      dataSetSnapshotId: snapshot.id,
    };
    const id = existingByIndex.get(rowIndex);
    if (id === undefined) {
      fresh.push({ testRunCaseId, rowIndex, ...values });
      continue;
    }
    await tx.testRunCaseIteration.update({
      where: { id },
      data: {
        ...values,
        isDeleted: false,
        ciExtended: false,
        statusId: null,
        isCompleted: false,
        startedAt: null,
        completedAt: null,
        elapsed: null,
      },
    });
  }
  if (fresh.length > 0) {
    await tx.testRunCaseIteration.createMany({ data: fresh });
  }
  if (existing.length > 0) {
    // The copy no longer says which values of a row it left out are sensitive.
    await tx.testRunCaseIteration.updateMany({
      where: { testRunCaseId, isDeleted: true },
      data: { valuesJson: {}, dataSetSnapshotId: null, ciExtended: false },
    });
  }
  if (existing.length > 0 && changed) {
    // The database's clock, which also times the removal of a result.
    await tx.$executeRaw`UPDATE "TestRunCaseDataSetSnapshot" SET "snapshotAt" = clock_timestamp() WHERE id = ${snapshot.id}`;
  }

  // Update the run-case counter. passedIterations / failedIterations /
  // skippedIterations are written explicitly as 0 so fresh runs start
  // with a documented contract (the column default already provides 0,
  // but the explicit write survives any future default change).
  await tx.testRunCases.update({
    where: { id: testRunCaseId },
    data: {
      totalIterations: snapshotRows.length,
      passedIterations: 0,
      failedIterations: 0,
      skippedIterations: 0,
    },
  });

  return { snapshotId: snapshot.id, iterationCount: snapshotRows.length };
}

/**
 * The row's values of the case's parameters, with a parameter's default where
 * the row has none. A value that a deleted parameter left in the row is not
 * one of them.
 */
function runValues(
  values: Record<string, unknown>,
  parameters: { name: string; defaultValue: unknown }[]
): Record<string, unknown> {
  const used: Record<string, unknown> = {};
  for (const { name, defaultValue } of parameters) {
    const value = values[name];
    const isEmpty = value === null || value === undefined || value === "";
    if (isEmpty && defaultValue != null) used[name] = defaultValue;
    else if (value !== undefined) used[name] = value;
  }
  return used;
}

/**
 * The parameters as the snapshot keeps them: a SELECT with the options of its
 * lookup dataset as they are now. Options from a sensitive column are left
 * out, as everyone who can open the run can read the snapshot's parameters.
 */
async function withLookupOptions<
  P extends {
    name: string;
    allowedValuesJson: unknown;
    lookupDataSetId: number | null;
  },
>(
  parameters: P[],
  projectId: number,
  tx: TxClient
): Promise<Omit<P, "lookupDataSetId">[]> {
  return Promise.all(
    parameters.map(async ({ lookupDataSetId, ...parameter }) => {
      if (lookupDataSetId == null) return parameter;
      const dataset = await tx.dataSet.findFirst({
        where: { id: lookupDataSetId, projectId, isDeleted: false },
        select: {
          rows: {
            where: { isDeleted: false },
            orderBy: { rowIndex: "asc" },
            select: { valuesJson: true },
          },
          versions: {
            orderBy: { version: "desc" },
            take: 1,
            select: { parametersJson: true },
          },
        },
      });
      const column = lookupColumn(parameter.name, dataset);
      const sensitive = (
        await sensitiveColumnsByDataSet(tx as never, [lookupDataSetId])
      ).get(lookupDataSetId);
      return {
        ...parameter,
        allowedValuesJson:
          column === undefined || sensitive?.has(column)
            ? null
            : lookupOptions(parameter.name, dataset),
      };
    })
  );
}
