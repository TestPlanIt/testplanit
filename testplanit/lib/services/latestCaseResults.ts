import { sql } from "kysely";

import { baseDb } from "~/lib/db";
import { UNTESTED_STATUS_SYSTEM_NAME } from "~/utils/untestedStatus";

/**
 * The shared "latest result for a test case" definition for the
 * issue-coverage family — a composable CTE fragment, not a query that runs
 * on its own. This module owns query semantics and nothing else: zero db
 * client import, zero execution. That is exactly what lets two different
 * top-level statements compose it into their own `WITH` clause without a
 * shared connection or a second round trip.
 *
 * A case can be executed two ways — manually, recorded as TestRunResults
 * against a TestRunCase, and by an automated run, recorded as
 * JUnitTestResult — and "latest" has to consider both. The two sides are
 * unioned and re-ranked so exactly one row per case survives: the single
 * most recent execution across either mechanism.
 *
 * Consumers: the defect issue test-coverage report
 * (utils/issueTestCoverageUtils.ts, both the project-scoped and
 * cross-project report-builder routes) and the requirement coverage
 * rollup service (a later phase plan in this same milestone). Both
 * compose this fragment into their own statement rather than each
 * carrying an independent copy of this SQL.
 *
 * Classification keys off three boolean columns on the joined Status row
 * — success, failure, completed — never off a status's name or system
 * name. Statuses are an admin-configurable, per-project model, not a
 * hardcoded enum, so a consumer that branched on a status's name would
 * silently break the moment an admin renamed or reordered one.
 *
 * This fragment deliberately applies NO status exclusion on the manual
 * side: whatever a case's most recently recorded execution's status is,
 * that execution IS "the latest result" for that case, including a
 * result whose status happens to be a skip. A sibling module,
 * lib/services/latestTestResults.ts's queryLatestTestResults, makes a
 * different, equally deliberate choice for a different pair of product
 * surfaces (the Repository Case List and the Flaky Test Report): it
 * walks past a case's most recent skipped or never-run result to find an
 * older, more "meaningful" one. That behavior is not reused here — this
 * fragment's two consumers need "the most recent execution, full stop,"
 * not "the most recent execution that wasn't a skip."
 *
 * A result recorded as Untested is the one exception on both sides: it is
 * not an execution, so it never stands as a case's latest result and an
 * earlier real result keeps that place. A deleted result is never a
 * candidate either.
 *
 * Results that share a timestamp are ordered by id, so the one recorded last
 * wins and the answer does not change from one query to the next.
 */

/**
 * Optional execution scope for the fragment below: when present, only
 * executions recorded against runs matching EVERY active axis are
 * candidates for "latest" — the requirement coverage family's hybrid
 * scoping (global by default, an opt-in filter when the caller asks
 * "coverage on this milestone / this configuration"). Within an axis the
 * ids are OR'd (`= ANY`), across axes AND'd. An absent or empty axis is
 * inactive. Manual and JUnit executions both attribute through their run,
 * so one predicate pair scopes both branches identically.
 *
 * Consumers that must stay UNscoped keep calling the zero-argument form:
 * the suspect flag (`getCaseLatestExecutedAt` below) compares content
 * changes against a case's latest execution anywhere, and the defect
 * issue-coverage reports made no scoping decision at all.
 */
export interface LatestResultExecutionScope {
  milestoneIds?: number[];
  configIds?: number[];
}

/** True when the scope would actually change the fragment — the single
 * definition every layer above uses to decide "is a scope active", so a
 * `{ milestoneIds: [] }` shell never reads as scoped in one place and
 * unscoped in another. */
export function isExecutionScopeActive(
  scope: LatestResultExecutionScope | undefined | null
): scope is LatestResultExecutionScope {
  return Boolean(
    (scope?.milestoneIds && scope.milestoneIds.length > 0) ||
    (scope?.configIds && scope.configIds.length > 0)
  );
}

/**
 * Returns the shared CTE fragment as a Kysely `sql` template, ready to be
 * interpolated directly after the caller's own `WITH` keyword.
 *
 * Contract:
 * - Three comma-separated CTE definitions, in this order:
 *   `latest_manual_results`, `latest_junit_results`, `latest_results`.
 * - No leading `WITH` and no trailing comma — the caller supplies both,
 *   so it can define further CTEs before or after this one.
 * - `latest_results` is defined last, so a caller may reference it from
 *   CTEs defined after this fragment is interpolated.
 * - `latest_results`'s final projection is exactly these nine columns,
 *   in this order: `test_case_id`, `test_run_id`, `executed_at`,
 *   `status_id`, `status_name`, `status_color`, `is_success`,
 *   `is_failure`, `is_completed`.
 * - `test_run_id` is the run the surviving execution was recorded against,
 *   so a consumer can link a status straight back to its source run. Both
 *   branches already join `TestRuns` to exclude deleted runs, so it is
 *   never null on a row that exists.
 * - With an active `scope`, both branches additionally require the run to
 *   match every active axis, so "latest" means "latest IN SCOPE" and a
 *   case with no in-scope execution has no row at all (it classifies as
 *   not-run, exactly like a never-executed case).
 * - An active MILESTONE axis prepends one more CTE (`scope_milestones`)
 *   that expands the picked ids to their whole subtrees — milestones nest
 *   (a release's runs often hang off its child sprints), so "coverage on
 *   the release" must count the sprints' executions too. `UNION` (not
 *   `UNION ALL`) so a parent cycle can never recurse forever. This CTE is
 *   recursive, so a caller passing a milestone scope must open with `WITH
 *   RECURSIVE` — both scoped consumers (the requirement coverage rollup
 *   and drill-down) already do; the zero-argument callers never emit it.
 *
 * A per-call function rather than a module-level constant, so every call
 * site gets its own fragment instance and no shared builder object
 * travels between two independent statements.
 */
export function latestCaseResultsCte(scope?: LatestResultExecutionScope) {
  const milestoneActive =
    (scope?.milestoneIds && scope.milestoneIds.length > 0) === true;
  const milestoneCte = milestoneActive
    ? sql`scope_milestones AS (
  SELECT m.id FROM "Milestones" m WHERE m.id = ANY(${scope!.milestoneIds}::int[])
  UNION
  SELECT child.id FROM "Milestones" child
  JOIN scope_milestones sm ON child."parentId" = sm.id
),
`
    : sql``;
  const milestoneScope = milestoneActive
    ? sql`AND tr."milestoneId" IN (SELECT id FROM scope_milestones)`
    : sql``;
  const configScope =
    scope?.configIds && scope.configIds.length > 0
      ? sql`AND tr."configId" = ANY(${scope.configIds}::int[])`
      : sql``;
  return sql`
${milestoneCte}
latest_manual_results AS (
  -- Get the latest manual test result for each repository case
  SELECT DISTINCT ON (rc.id)
    rc.id as test_case_id,
    tr.id as test_run_id,
    trr."executedAt" as executed_at,
    s.id as status_id,
    s.name as status_name,
    c.value as status_color,
    s."isSuccess" as is_success,
    s."isFailure" as is_failure,
    s."isCompleted" as is_completed
  FROM "RepositoryCases" rc
  INNER JOIN "TestRunCases" trc ON trc."repositoryCaseId" = rc.id
  INNER JOIN "TestRuns" tr ON tr.id = trc."testRunId" AND tr."isDeleted" = false
  INNER JOIN "TestRunResults" trr ON trr."testRunCaseId" = trc.id AND trr."isDeleted" = false
  INNER JOIN "Status" s ON s.id = trr."statusId"
  LEFT JOIN "Color" c ON c.id = s."colorId"
  WHERE rc."isDeleted" = false
    AND rc."isArchived" = false
    AND trr."executedAt" IS NOT NULL
    AND s."systemName" <> ${UNTESTED_STATUS_SYSTEM_NAME}
    ${milestoneScope}
    ${configScope}
  ORDER BY rc.id, trr."executedAt" DESC, trr.id DESC
),
latest_junit_results AS (
  -- Get the latest JUnit result for each repository case
  SELECT DISTINCT ON (rc.id)
    rc.id as test_case_id,
    tr.id as test_run_id,
    jr."executedAt" as executed_at,
    COALESCE(s.id,
      CASE jr.type
        WHEN 'PASSED' THEN -1
        WHEN 'FAILURE' THEN -2
        WHEN 'ERROR' THEN -3
        ELSE NULL
      END
    ) as status_id,
    COALESCE(s.name, jr.type::text) as status_name,
    COALESCE(c.value,
      CASE jr.type
        WHEN 'PASSED' THEN '#22c55e'
        WHEN 'FAILURE' THEN '#ef4444'
        WHEN 'ERROR' THEN '#ef4444'
        ELSE '#6b7280'
      END
    ) as status_color,
    COALESCE(s."isSuccess", jr.type = 'PASSED') as is_success,
    COALESCE(s."isFailure", jr.type IN ('FAILURE', 'ERROR')) as is_failure,
    COALESCE(s."isCompleted", jr.type IN ('PASSED', 'FAILURE', 'ERROR')) as is_completed
  FROM "RepositoryCases" rc
  INNER JOIN "JUnitTestResult" jr ON jr."repositoryCaseId" = rc.id
  INNER JOIN "JUnitTestSuite" jts ON jts.id = jr."testSuiteId"
  INNER JOIN "TestRuns" tr ON tr.id = jts."testRunId" AND tr."isDeleted" = false
  LEFT JOIN "Status" s ON s.id = jr."statusId"
  LEFT JOIN "Color" c ON c.id = s."colorId"
  WHERE rc."isDeleted" = false
    AND rc."isArchived" = false
    AND jr."executedAt" IS NOT NULL
    AND jr.type != 'SKIPPED'
    AND s."systemName" IS DISTINCT FROM ${UNTESTED_STATUS_SYSTEM_NAME}
    ${milestoneScope}
    ${configScope}
  ORDER BY rc.id, jr."executedAt" DESC, jr.id DESC
),
latest_results AS (
  -- Combine and get the most recent result for each test case
  SELECT DISTINCT ON (test_case_id)
    test_case_id,
    test_run_id,
    executed_at,
    status_id,
    status_name,
    status_color,
    is_success,
    is_failure,
    is_completed
  FROM (
    SELECT * FROM latest_manual_results
    UNION ALL
    SELECT * FROM latest_junit_results
  ) all_results
  ORDER BY test_case_id, executed_at DESC, test_run_id DESC
)
`;
}

/** Row shape returned by `getCaseLatestExecutedAt`'s statement below, before
 * JS-side coercion. */
interface CaseLatestExecutedAtRow {
  test_case_id: number | bigint;
  executed_at: Date | string | null;
}

/**
 * Resolves "when was this case last executed" for a batch of cases, composed
 * directly from `latestCaseResultsCte()` above — never a second, independent
 * definition of "latest."
 *
 * This is the ONLY sanctioned way to answer that question for the suspect
 * flag (COV-05, D-03/D-04/D-05): `lib/services/latestTestResults.ts`'s
 * `queryLatestTestResults` answers a DELIBERATELY DIFFERENT question for a
 * different pair of product surfaces (the Repository Case List and the
 * Flaky Test Report) — it walks past a case's most recent skipped or
 * never-run result to find an older, more "meaningful" one. Calling that
 * function here would make the suspect flag and the coverage panel disagree
 * about the very same case's "latest execution."
 *
 * Returns a fully-populated `Map` — every id in `caseIds` is a key, with
 * `null` for a case that has never been executed — so a caller can
 * distinguish "never executed" from "not asked about" without a second
 * lookup.
 */
export async function getCaseLatestExecutedAt(
  caseIds: number[],
  db: Pick<typeof baseDb, "$qb"> = baseDb
): Promise<Map<number, Date | null>> {
  const result = new Map<number, Date | null>();
  if (caseIds.length === 0) {
    return result;
  }
  for (const caseId of caseIds) {
    result.set(caseId, null);
  }

  const { rows } = await sql<CaseLatestExecutedAtRow>`
    WITH ${latestCaseResultsCte()}
    SELECT test_case_id, executed_at
    FROM latest_results
    WHERE test_case_id = ANY(${caseIds}::int[])
  `.execute(db.$qb);

  for (const row of rows) {
    result.set(
      Number(row.test_case_id),
      row.executed_at ? new Date(row.executed_at) : null
    );
  }

  return result;
}

/** A case's latest result, with the run it was recorded against. */
export interface CaseLatestResultRun {
  testRunId: number;
  testRunName: string;
  statusName: string | null;
  executedAt: Date;
}

interface CaseLatestResultRunRow {
  test_case_id: number | bigint;
  test_run_id: number | bigint;
  test_run_name: string;
  status_name: string | null;
  executed_at: Date | string;
}

/**
 * The run where each case last had a result, by the same definition of
 * "latest" as `getCaseLatestExecutedAt`. A case that has never been executed
 * has no entry.
 */
export async function getCaseLatestResultRuns(
  caseIds: number[],
  db: Pick<typeof baseDb, "$qb"> = baseDb
): Promise<Map<number, CaseLatestResultRun>> {
  const result = new Map<number, CaseLatestResultRun>();
  if (caseIds.length === 0) {
    return result;
  }

  const { rows } = await sql<CaseLatestResultRunRow>`
    WITH ${latestCaseResultsCte()}
    SELECT
      lr.test_case_id,
      lr.test_run_id,
      tr.name AS test_run_name,
      lr.status_name,
      lr.executed_at
    FROM latest_results lr
    JOIN "TestRuns" tr ON tr.id = lr.test_run_id
    WHERE lr.test_case_id = ANY(${caseIds}::int[])
  `.execute(db.$qb);

  for (const row of rows) {
    result.set(Number(row.test_case_id), {
      testRunId: Number(row.test_run_id),
      testRunName: row.test_run_name,
      statusName: row.status_name,
      executedAt: new Date(row.executed_at),
    });
  }

  return result;
}
