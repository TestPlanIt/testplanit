import { isEqual } from "lodash";

import {
  materializeForOneCase,
  resolveRunCaseData,
  type RunCaseData,
} from "~/lib/services/iterationFanOut";
import type { DbClient, TxClient } from "~/lib/zenstack";

/**
 * A run holds its own copy of a parameterized case's parameters and data rows
 * (iterationFanOut.ts). This says where that copy and the test case have
 * drifted apart, and brings the copy up to date while nothing was recorded
 * with it.
 */

export interface RunCaseDataDifference {
  parametersAdded: string[];
  parametersRemoved: string[];
  parametersChanged: string[];
  rowsBefore: number;
  rowsNow: number;
  /** A row both have differs in its label or in a value of a shared parameter. */
  rowValuesChanged: boolean;
}

export interface RunCaseDataChanges extends RunCaseDataDifference {
  testRunCaseId: number;
  repositoryCaseId: number;
}

/**
 * A run case something was recorded on: a result, an iteration with a status
 * (skipped ones included), or an iteration a CI import reported on.
 */
export const HAS_RECORDED_RESULTS = {
  OR: [
    { results: { some: { isDeleted: false } } },
    {
      iterations: {
        some: {
          isDeleted: false,
          OR: [{ statusId: { not: null } }, { junitResults: { some: {} } }],
        },
      },
    },
  ],
};

type StoredParameter = Record<string, unknown> & { name: string };

function storedParameters(parametersJson: unknown): StoredParameter[] {
  if (!Array.isArray(parametersJson)) return [];
  return parametersJson.filter(
    (entry): entry is StoredParameter =>
      !!entry &&
      typeof entry === "object" &&
      !Array.isArray(entry) &&
      typeof (entry as Record<string, unknown>).name === "string"
  );
}

type StoredRow = {
  /** Absent where the copy did not record one. */
  label?: unknown;
  values: Record<string, unknown>;
};

/** Rows are stored as `{ label, valuesJson, … }`; early copies as the values alone. */
function storedRows(rowsJson: unknown): StoredRow[] {
  if (!Array.isArray(rowsJson)) return [];
  return rowsJson.map((row) => {
    const entry = (row ?? {}) as Record<string, unknown>;
    const inner = entry.valuesJson;
    return inner && typeof inner === "object" && !Array.isArray(inner)
      ? { label: entry.label ?? null, values: inner as Record<string, unknown> }
      : { values: entry };
  });
}

const sameValue = (a: unknown, b: unknown) => isEqual(a ?? null, b ?? null);

/** The properties of a parameter that decide what an iteration is run with. */
const COMPARED_PROPERTIES = [
  "type",
  "required",
  "sensitive",
  "defaultValue",
] as const;

const allowedValues = (parameter: Record<string, unknown>) =>
  parameter.allowedValuesJson ?? parameter.allowedValues;

function parameterChanged(
  stored: StoredParameter,
  current: Record<string, unknown>
): boolean {
  // A property an early copy did not record cannot be told apart.
  const differs = (key: string, now: unknown) =>
    key in stored && !sameValue(stored[key], now);
  return (
    COMPARED_PROPERTIES.some((key) => differs(key, current[key])) ||
    ("allowedValuesJson" in stored || "allowedValues" in stored
      ? !sameValue(allowedValues(stored), allowedValues(current))
      : false)
  );
}

/**
 * Where a run's copy differs from what the run would copy now, or null when
 * an update would change nothing a tester works with. Values are compared
 * here and never returned: some are sensitive.
 */
export function compareRunCaseData(
  stored: { parametersJson: unknown; rowsJson: unknown },
  current: Pick<RunCaseData, "parameters" | "rows">
): RunCaseDataDifference | null {
  // As the copy would be read back: without the keys JSON drops.
  const now = JSON.parse(JSON.stringify(current)) as typeof current;
  const before = storedParameters(stored.parametersJson);
  const beforeByName = new Map(before.map((p) => [p.name, p]));
  const nowNames = new Set(now.parameters.map((p) => p.name));

  const parametersAdded = now.parameters
    .filter((p) => !beforeByName.has(p.name))
    .map((p) => p.name);
  const parametersRemoved = before
    .filter((p) => !nowNames.has(p.name))
    .map((p) => p.name);
  const shared = now.parameters.filter((p) => beforeByName.has(p.name));
  const parametersChanged = shared
    .filter((p) => parameterChanged(beforeByName.get(p.name)!, p))
    .map((p) => p.name);

  const beforeRows = storedRows(stored.rowsJson);
  const rowValuesChanged = now.rows
    .slice(0, beforeRows.length)
    .some((row, index) => {
      const old = beforeRows[index];
      return (
        ("label" in old && !sameValue(old.label, row.label)) ||
        shared.some(
          ({ name }) => !sameValue(old.values[name], row.valuesJson[name])
        )
      );
    });

  const difference: RunCaseDataDifference = {
    parametersAdded,
    parametersRemoved,
    parametersChanged,
    rowsBefore: beforeRows.length,
    rowsNow: now.rows.length,
    rowValuesChanged,
  };
  const unchanged =
    parametersAdded.length === 0 &&
    parametersRemoved.length === 0 &&
    parametersChanged.length === 0 &&
    difference.rowsBefore === difference.rowsNow &&
    !rowValuesChanged;
  return unchanged ? null : difference;
}

/** Cases compared at a time; each one takes a handful of reads. */
const CONCURRENCY = 8;

export type RunForDataChanges = {
  id: number;
  projectId: number;
  isCompleted: boolean;
};

/**
 * The run's parameterized cases whose copy is out of date, or only the given
 * one. A completed run is a record of what was executed, so none of its cases
 * are reported.
 *
 * The caller has checked that the user can read the run.
 */
export async function findRunCaseDataChanges(
  run: RunForDataChanges,
  db: DbClient,
  { testRunCaseId }: { testRunCaseId?: number } = {}
): Promise<RunCaseDataChanges[]> {
  if (run.isCompleted) return [];

  const runCases = await db.testRunCases.findMany({
    where: {
      id: testRunCaseId,
      testRunId: run.id,
      isDeleted: false,
      repositoryCase: { hasParameters: true, isDeleted: false },
      iterations: { some: { isDeleted: false } },
    },
    select: { id: true, repositoryCaseId: true },
    orderBy: { id: "asc" },
  });

  const changes: RunCaseDataChanges[] = [];
  let next = 0;
  const worker = async () => {
    while (next < runCases.length) {
      const runCase = runCases[next++];
      const stored = await db.testRunCaseDataSetSnapshot.findFirst({
        where: { testRunCaseId: runCase.id, isDeleted: false },
        select: { parametersJson: true, rowsJson: true },
      });
      if (!stored) continue;
      const difference = compareRunCaseData(
        stored,
        await resolveRunCaseData(
          run.projectId,
          runCase.repositoryCaseId,
          db as unknown as TxClient
        )
      );
      if (!difference) continue;
      changes.push({
        testRunCaseId: runCase.id,
        repositoryCaseId: runCase.repositoryCaseId,
        ...difference,
      });
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return changes.sort((a, b) => a.testRunCaseId - b.testRunCaseId);
}

export type UpdateRunCaseDataResult =
  | {
      outcome: "updated";
      iterationCount: number;
      difference: RunCaseDataDifference | null;
    }
  | { outcome: "notFound" | "completed" | "locked" | "hasResults" };

/**
 * Gives one case of a run the parameters and data rows its test case has now.
 * Values overridden in the run go with the old rows. Refused once anything was
 * recorded on the case, and while the run's cases are locked.
 *
 * The caller has checked that the user may change the run, and owns the
 * transaction.
 */
export async function updateRunCaseData(
  testRunId: number,
  testRunCaseId: number,
  tx: TxClient
): Promise<UpdateRunCaseDataResult> {
  const where = {
    id: testRunCaseId,
    testRunId,
    isDeleted: false,
    testRun: { isDeleted: false },
    repositoryCase: { hasParameters: true, isDeleted: false },
  };
  const runCase = await tx.testRunCases.findFirst({
    where,
    select: {
      repositoryCaseId: true,
      testRun: {
        select: {
          projectId: true,
          isCompleted: true,
          compositionLockedAt: true,
        },
      },
    },
  });
  if (!runCase) return { outcome: "notFound" };
  if (runCase.testRun.isCompleted) return { outcome: "completed" };
  if (runCase.testRun.compositionLockedAt) return { outcome: "locked" };
  const recorded = await tx.testRunCases.findFirst({
    where: { ...where, ...HAS_RECORDED_RESULTS },
    select: { id: true },
  });
  if (recorded) return { outcome: "hasResults" };

  const stored = await tx.testRunCaseDataSetSnapshot.findFirst({
    where: { testRunCaseId, isDeleted: false },
    select: { parametersJson: true, rowsJson: true },
  });
  const { projectId } = runCase.testRun;
  const current = await resolveRunCaseData(
    projectId,
    runCase.repositoryCaseId,
    tx
  );
  const { iterationCount } = await materializeForOneCase(
    projectId,
    testRunCaseId,
    runCase.repositoryCaseId,
    tx,
    current
  );
  return {
    outcome: "updated",
    iterationCount,
    difference: stored ? compareRunCaseData(stored, current) : null,
  };
}
