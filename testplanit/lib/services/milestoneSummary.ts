import { baseDb } from "~/lib/db";
import { getEffectiveCaseCompletion } from "~/lib/services/effectiveCaseStatus";
import { DEFECT_SCOPE_WHERE } from "~/lib/services/issueRoleScope";
import {
  QUARANTINED_COLOR,
  QUARANTINED_STATUS_NAME,
  unexecutedStatusName,
} from "~/lib/services/testRunSummary-shared";
import { AUTOMATED_TEST_RUN_TYPES } from "~/utils/testResultTypes";
import { UNTESTED_STATUS_SYSTEM_NAME } from "~/utils/untestedStatus";

export type MilestoneSegment = {
  id: string;
  type: "test-run" | "session";
  sourceId: number;
  sourceName: string;
  statusId: number | null;
  statusName: string;
  colorValue: string;
  elapsed: number | null;
  estimate: number | null;
  isPending: boolean;
  itemCount?: number; // For test runs, number of cases
  statusOrder: number | null;
  /**
   * Manual-run segments only: whether the run is completed. A segment with no
   * status is Pending on an open run and Untested on a completed one;
   * `statusName` carries the English word and the UI re-labels from this.
   */
  runIsCompleted?: boolean;
};

export type MilestoneIssue = {
  id: number;
  name: string;
  title: string;
  description: string | null;
  externalId: string | null;
  externalKey: string | null;
  externalUrl: string | null;
  externalStatus: string | null;
  data: any;
  issueTypeName: string | null;
  issueTypeIconUrl: string | null;
  integrationId: number | null;
  lastSyncedAt: Date | null;
  integration: {
    id: number;
    provider: string;
    name: string;
  } | null;
  projectIds: number[];
};

export type MilestoneSummaryData = {
  milestoneId: number;
  totalItems: number;
  completionRate: number;
  totalElapsed: number;
  totalEstimate: number;
  commentsCount: number;
  segments: MilestoneSegment[];
  issues: MilestoneIssue[];
  // Count of `MilestoneIssue` rows for THIS milestone only (D-15 — never
  // descendant-scoped), unlike `issues` above which rolls up children.
  scopeCount: number;
};

/**
 * Split a milestone (rollup)'s non-deleted test runs into manual vs.
 * automated/imported (JUnit, TestNG, Mocha, etc.) run IDs. Automated runs
 * record their outcomes in JUnitTestResult, not TestRunCases.statusId /
 * TestRunResults, so any per-case status or elapsed aggregation needs to
 * treat the two separately.
 */
async function splitRunIdsByAutomation(
  milestoneIds: number[]
): Promise<{ regularRunIds: number[]; automatedRunIds: number[] }> {
  const runs = await baseDb.$queryRaw<
    Array<{ id: number; testRunType: string }>
  >`
    SELECT id, "testRunType"
    FROM "TestRuns"
    WHERE "milestoneId" = ANY(${milestoneIds}::int[])
      AND "isDeleted" = false
  `;
  const automatedTypes = new Set<string>(AUTOMATED_TEST_RUN_TYPES);
  const regularRunIds = runs
    .filter((r) => !automatedTypes.has(r.testRunType))
    .map((r) => r.id);
  const automatedRunIds = runs
    .filter((r) => automatedTypes.has(r.testRunType))
    .map((r) => r.id);
  return { regularRunIds, automatedRunIds };
}

export async function calculateMilestoneCompletion(
  milestoneIds: number[]
): Promise<number> {
  // Manual and automated run-cases record their outcomes in different
  // tables; the accessor owns that split.
  const { total, completed } = await getEffectiveCaseCompletion({
    milestoneIds,
  });
  if (total === 0) {
    return 0;
  }

  // Calculate percentage, capped at 100%
  return Math.min((completed / total) * 100, 100);
}

export async function getTestRunSegments(
  milestoneIds: number[]
): Promise<MilestoneSegment[]> {
  // Split the milestone's runs into manual vs. automated. Automated/imported
  // runs (JUnit, TestNG, etc.) record their outcomes in JUnitTestResult, not
  // TestRunResults, so they need a separate aggregation path — otherwise every
  // automated case looks "pending" with zero elapsed.
  const { regularRunIds, automatedRunIds } =
    await splitRunIdsByAutomation(milestoneIds);

  const [manual, automated] = await Promise.all([
    getManualTestRunSegments(regularRunIds),
    getAutomatedTestRunSegments(automatedRunIds),
  ]);
  return [...manual, ...automated];
}

async function getManualTestRunSegments(
  runIds: number[]
): Promise<MilestoneSegment[]> {
  if (runIds.length === 0) return [];

  // Get test runs with aggregated case data (manual runs only). A case with
  // no status is Pending on an open run and Untested on a completed one, when
  // a case holding the Untested status joins it (the join leaves that row
  // out); on an open run that status keeps its own segment. Either way those
  // cases are still to be executed, so their segment is pending and carries
  // their estimates. Results are summed per case first, so a case counts once.
  const testRuns = await baseDb.$queryRaw<
    Array<{
      testRunId: number;
      testRunName: string;
      testRunType: string;
      runIsCompleted: boolean;
      totalCases: bigint;
      totalElapsed: number | null;
      totalEstimate: number | null;
      hasPendingCases: boolean;
      statusId: number | null;
      statusName: string | null;
      colorValue: string | null;
      statusCaseCount: bigint;
      statusOrder: number | null;
    }>
  >`
    WITH test_run_data AS (
      SELECT
        tr.id as "testRunId",
        tr.name as "testRunName",
        tr."testRunType",
        tr."isCompleted" as "runIsCompleted",
        s.id as "statusId",
        s.name as "statusName",
        COALESCE(c.value, '#9ca3af') as "colorValue",
        s.order as "statusOrder",
        COUNT(trc.id) as "statusCaseCount",
        SUM(res.elapsed) as "caseElapsed",
        BOOL_OR(
          res."resultCount" = 0
          OR s.id IS NULL
          OR s."systemName" = ${UNTESTED_STATUS_SYSTEM_NAME}
        ) as "hasPendingCases",
        SUM(
          CASE
            WHEN s.id IS NULL OR s."systemName" = ${UNTESTED_STATUS_SYSTEM_NAME}
            THEN COALESCE(rc.estimate, 0)
            ELSE 0
          END
        ) as "caseEstimate"
      FROM "TestRuns" tr
      JOIN "TestRunCases" trc ON trc."testRunId" = tr.id
      JOIN "RepositoryCases" rc ON trc."repositoryCaseId" = rc.id
      LEFT JOIN LATERAL (
        SELECT
          COUNT(*) as "resultCount",
          COALESCE(SUM(
            COALESCE(trr.elapsed, 0) +
            COALESCE((
              SELECT SUM(COALESCE(trsr.elapsed, 0))
              FROM "TestRunStepResults" trsr
              WHERE trsr."testRunResultId" = trr.id
            ), 0)
          ), 0) as elapsed
        FROM "TestRunResults" trr
        WHERE trr."testRunCaseId" = trc.id
          AND trr."isDeleted" = false
      ) res ON true
      LEFT JOIN "Status" s ON trc."statusId" = s.id
        AND NOT (tr."isCompleted" AND s."systemName" = ${UNTESTED_STATUS_SYSTEM_NAME})
      LEFT JOIN "Color" c ON s."colorId" = c.id
      WHERE tr.id = ANY(${runIds}::int[])
        AND tr."isDeleted" = false
        AND trc."isDeleted" = false
      GROUP BY tr.id, tr.name, tr."testRunType", tr."isCompleted", s.id, s.name, c.value, s.order
    )
    SELECT
      "testRunId",
      "testRunName",
      "testRunType",
      "runIsCompleted",
      COUNT(*) as "totalCases",
      SUM("caseElapsed") as "totalElapsed",
      SUM("caseEstimate") as "totalEstimate",
      BOOL_OR("hasPendingCases") as "hasPendingCases",
      "statusId",
      "statusName",
      "colorValue",
      "statusOrder",
      SUM("statusCaseCount") as "statusCaseCount"
    FROM test_run_data
    GROUP BY "testRunId", "testRunName", "testRunType", "runIsCompleted", "statusId", "statusName", "colorValue", "statusOrder"
    ORDER BY "testRunId", "statusId" ASC NULLS LAST
  `;

  // Group test run cases by test run and status
  const segments: MilestoneSegment[] = [];
  const testRunMap = new Map<
    number,
    {
      name: string;
      type: string;
      runIsCompleted: boolean;
      cases: Array<{
        statusId: number | null;
        statusName: string;
        colorValue: string;
        count: number;
        elapsed: number;
        estimate: number;
        hasPending: boolean;
        statusOrder: number | null;
      }>;
    }
  >();

  testRuns.forEach((run) => {
    if (!testRunMap.has(run.testRunId)) {
      testRunMap.set(run.testRunId, {
        name: run.testRunName,
        type: run.testRunType,
        runIsCompleted: run.runIsCompleted,
        cases: [],
      });
    }
    const testRunData = testRunMap.get(run.testRunId)!;
    testRunData.cases.push({
      statusId: run.statusId,
      statusName: run.statusName ?? unexecutedStatusName(run.runIsCompleted),
      colorValue: run.colorValue || "#9ca3af",
      count: Number(run.statusCaseCount),
      elapsed: Number(run.totalElapsed || 0),
      estimate: Number(run.totalEstimate || 0),
      hasPending: run.hasPendingCases,
      statusOrder: run.statusOrder,
    });
  });

  // Create segments for each test run case status
  testRunMap.forEach((runData, testRunId) => {
    runData.cases.forEach((caseData, index) => {
      segments.push({
        id: `test-run-${testRunId}-${caseData.statusId ?? "null"}-${index}`,
        type: "test-run",
        sourceId: testRunId,
        sourceName: runData.name,
        statusId: caseData.statusId,
        statusName: caseData.statusName,
        colorValue: caseData.colorValue,
        elapsed: caseData.elapsed,
        estimate: caseData.estimate,
        isPending: caseData.hasPending,
        itemCount: caseData.count,
        statusOrder: caseData.statusOrder,
        runIsCompleted: runData.runIsCompleted,
      });
    });
  });

  return segments;
}

/**
 * Build status segments for automated/imported runs (JUnit, TestNG, etc.).
 * Their outcomes live in JUnitTestResult (with `time`), grouped by status —
 * each result is an executed item, so segments are never pending and their
 * elapsed comes from the summed result time (same unit the run summary uses).
 */
async function getAutomatedTestRunSegments(
  runIds: number[]
): Promise<MilestoneSegment[]> {
  if (runIds.length === 0) return [];

  // Failures of quarantined cases (failure triage) form their own segment
  // so they are not drawn as failures.
  const rows = await baseDb.$queryRaw<
    Array<{
      testRunId: number;
      testRunName: string;
      statusId: number | null;
      statusName: string | null;
      colorValue: string | null;
      statusOrder: number | null;
      resultType: string | null;
      quarantined: boolean;
      count: bigint;
      elapsed: number | null;
    }>
  >`
    SELECT
      su."testRunId" as "testRunId",
      tr.name as "testRunName",
      jr."statusId" as "statusId",
      s.name as "statusName",
      COALESCE(c.value, '#9ca3af') as "colorValue",
      s.order as "statusOrder",
      jr.type as "resultType",
      (q.id IS NOT NULL AND jr.type IN ('FAILURE', 'ERROR')) as "quarantined",
      COUNT(*) as "count",
      COALESCE(SUM(jr.time), 0) as "elapsed"
    FROM "JUnitTestResult" jr
    JOIN "JUnitTestSuite" su ON jr."testSuiteId" = su.id
    JOIN "TestRuns" tr ON su."testRunId" = tr.id
    LEFT JOIN "Status" s ON jr."statusId" = s.id
    LEFT JOIN "Color" c ON s."colorId" = c.id
    LEFT JOIN "CaseQuarantine" q ON q."caseId" = jr."repositoryCaseId"
    WHERE su."testRunId" = ANY(${runIds}::int[])
    GROUP BY su."testRunId", tr.name, jr."statusId", s.name, c.value, s.order, jr.type, "quarantined"
    ORDER BY su."testRunId", jr."statusId" ASC NULLS LAST
  `;

  return rows.map((row, index) =>
    row.quarantined
      ? {
          id: `test-run-junit-${row.testRunId}-quarantined-${index}`,
          type: "test-run" as const,
          sourceId: row.testRunId,
          sourceName: row.testRunName,
          statusId: null,
          statusName: QUARANTINED_STATUS_NAME,
          colorValue: QUARANTINED_COLOR,
          elapsed: Number(row.elapsed || 0),
          estimate: null,
          isPending: false,
          itemCount: Number(row.count),
          statusOrder: null,
        }
      : {
          id: `test-run-junit-${row.testRunId}-${row.statusId ?? row.resultType ?? "null"}-${index}`,
          type: "test-run" as const,
          sourceId: row.testRunId,
          sourceName: row.testRunName,
          statusId: row.statusId,
          statusName: row.statusName || row.resultType || "Untested",
          colorValue: row.colorValue || "#9ca3af",
          elapsed: Number(row.elapsed || 0),
          estimate: null,
          isPending: false,
          itemCount: Number(row.count),
          statusOrder: row.statusOrder,
        }
  );
}

export async function getSessionSegments(
  milestoneIds: number[]
): Promise<MilestoneSegment[]> {
  // Get sessions for this milestone with their latest results
  const sessions = await baseDb.$queryRaw<
    Array<{
      sessionId: number;
      sessionName: string;
      sessionEstimate: number | null;
      resultId: number | null;
      resultCreatedAt: Date | null;
      resultElapsed: number | null;
      statusId: number | null;
      statusName: string | null;
      colorValue: string | null;
      statusOrder: number | null;
    }>
  >`
    SELECT
      s.id as "sessionId",
      s.name as "sessionName",
      s.estimate as "sessionEstimate",
      sr.id as "resultId",
      sr."createdAt" as "resultCreatedAt",
      sr.elapsed as "resultElapsed",
      sr."statusId",
      st.name as "statusName",
      COALESCE(c.value, '#9ca3af') as "colorValue",
      st.order as "statusOrder"
    FROM "Sessions" s
    LEFT JOIN LATERAL (
      SELECT
        sr2.id,
        sr2."createdAt",
        sr2.elapsed,
        sr2."statusId"
      FROM "SessionResults" sr2
      WHERE sr2."sessionId" = s.id
        AND sr2."isDeleted" = false
      ORDER BY sr2."createdAt" DESC
      LIMIT 1
    ) sr ON true
    LEFT JOIN "Status" st ON sr."statusId" = st.id
    LEFT JOIN "Color" c ON st."colorId" = c.id
    WHERE s."milestoneId" = ANY(${milestoneIds}::int[])
      AND s."isDeleted" = false
    ORDER BY s.id
  `;

  return sessions.map((session) => {
    const hasPending = session.resultId === null;
    const firstStatus = session.statusName || "Untested";
    const firstColor = session.colorValue || "#9ca3af";

    return {
      id: `session-${session.sessionId}`,
      type: "session" as const,
      sourceId: session.sessionId,
      sourceName: session.sessionName,
      statusId: session.statusId,
      statusName: firstStatus,
      colorValue: firstColor,
      elapsed: session.resultElapsed,
      estimate: hasPending ? session.sessionEstimate : null,
      isPending: hasPending,
      itemCount: 1,
      statusOrder: session.statusOrder,
    };
  });
}

/**
 * Collect all unique issues linked to a milestone's test runs and sessions
 * (session-level and session-result-level), returned in the summary shape.
 */
export async function getMilestoneLinkedIssues(
  testRunIds: number[],
  sessionIds: number[],
  projectId: number
): Promise<MilestoneIssue[]> {
  const issueIds = new Set<number>();

  // Implicit m2m join columns are named alphabetically by related model, so for
  // _IssueTo{TestRuns,Sessions,SessionResults} the columns are A=Issue and B=the
  // other side. (The original raw SQL assumed the reverse and silently dropped
  // every linked issue under v3.) issueId = "A"; filter on "B".
  const testRunIssues =
    testRunIds.length > 0
      ? await baseDb.$queryRaw<Array<{ issueId: number }>>`
        SELECT DISTINCT "A" as "issueId"
        FROM "_IssueToTestRuns"
        WHERE "B" = ANY(${testRunIds}::int[])
      `
      : [];
  testRunIssues.forEach((link) => issueIds.add(link.issueId));

  const sessionIssues =
    sessionIds.length > 0
      ? await baseDb.$queryRaw<Array<{ issueId: number }>>`
        SELECT DISTINCT "A" as "issueId"
        FROM "_IssueToSessions"
        WHERE "B" = ANY(${sessionIds}::int[])
      `
      : [];
  sessionIssues.forEach((link) => issueIds.add(link.issueId));

  const sessionResultIssues =
    sessionIds.length > 0
      ? await baseDb.$queryRaw<Array<{ issueId: number }>>`
        SELECT DISTINCT irs."A" as "issueId"
        FROM "_IssueToSessionResults" irs
        JOIN "SessionResults" sr ON irs."B" = sr.id
        WHERE sr."sessionId" = ANY(${sessionIds}::int[])
          AND sr."isDeleted" = false
      `
      : [];
  sessionResultIssues.forEach((link) => issueIds.add(link.issueId));

  // This is the milestone page's linked-DEFECT card, populated from
  // run/session/result links — deliberately scoped to defect rows. It is a
  // different axis from MilestoneIssue MEMBERSHIP (see
  // MemberIssuesColumns.tsx's header comment), which keeps the opposite
  // decision: an Epic can be a milestone member and a requirement at once.
  const issues =
    issueIds.size > 0
      ? await baseDb.issue.findMany({
          where: {
            id: { in: Array.from(issueIds) },
            ...DEFECT_SCOPE_WHERE,
          },
          select: {
            id: true,
            name: true,
            title: true,
            description: true,
            externalId: true,
            externalKey: true,
            externalUrl: true,
            externalStatus: true,
            data: true,
            issueTypeName: true,
            issueTypeIconUrl: true,
            integrationId: true,
            lastSyncedAt: true,
            integration: {
              select: {
                id: true,
                provider: true,
                name: true,
              },
            },
          },
        })
      : [];

  return issues.map((issue) => ({
    ...issue,
    projectIds: [projectId],
  }));
}
