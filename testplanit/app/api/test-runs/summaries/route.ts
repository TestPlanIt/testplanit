import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import type { TestRunSummaryData } from "~/app/api/test-runs/[testRunId]/summary/route";
import { baseDb } from "~/lib/db";
import { foldQuarantinedStatusCounts } from "~/lib/services/testRunSummary";
import {
  earliestIso,
  JUNIT_SEGMENT_ORDER,
  junitFallbackColor,
  latestIso,
  QUARANTINED_COLOR,
  QUARANTINED_RESULT_TYPE,
  QUARANTINED_STATUS_NAME,
  unexecutedStatusName,
} from "~/lib/services/testRunSummary-shared";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { authOptions } from "~/server/auth";
import {
  isAutomatedTestRunType,
  isHybridTestRunType,
} from "~/utils/testResultTypes";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { UNTESTED_STATUS_SYSTEM_NAME } from "~/utils/untestedStatus";

export type BatchTestRunSummaryResponse = {
  summaries: Record<number, TestRunSummaryData>;
};

/**
 * Batch fetch summaries for multiple test runs
 * Query param: testRunIds (comma-separated list of test run IDs)
 */
async function handleGET(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const searchParams = req.nextUrl.searchParams;
    const testRunIdsParam = searchParams.get("testRunIds");

    if (!testRunIdsParam) {
      return NextResponse.json(
        { error: "testRunIds parameter is required" },
        { status: 400 }
      );
    }

    const requestedRunIds = testRunIdsParam
      .split(",")
      .map((id) => parseInt(id.trim(), 10))
      .filter((id) => !isNaN(id));

    if (requestedRunIds.length === 0) {
      return NextResponse.json(
        { error: "No valid test run IDs provided" },
        { status: 400 }
      );
    }

    // Limit to reasonable batch size
    if (requestedRunIds.length > 100) {
      return NextResponse.json(
        { error: "Maximum 100 test runs per batch" },
        { status: 400 }
      );
    }

    // Fetch all test runs in one query
    const requestedRuns = await baseDb.testRuns.findMany({
      where: { id: { in: requestedRunIds } },
      select: {
        id: true,
        testRunType: true,
        forecastManual: true,
        projectId: true,
        createdAt: true,
        isCompleted: true,
        state: {
          select: {
            workflowType: true,
          },
        },
        issues: {
          select: {
            id: true,
            name: true,
            title: true,
            externalId: true,
            externalKey: true,
            externalUrl: true,
            externalStatus: true,
            data: true,
            integrationId: true,
            lastSyncedAt: true,
            issueTypeName: true,
            issueTypeIconUrl: true,
            integration: {
              select: {
                id: true,
                provider: true,
                name: true,
              },
            },
          },
        },
      },
    });

    // Runs in projects the user cannot open are left out, the same as ids
    // that match no run.
    const openProjects = new Map<number, boolean>();
    for (const run of requestedRuns) {
      if (!openProjects.has(run.projectId)) {
        openProjects.set(
          run.projectId,
          await userHasProjectAccess(session.user, run.projectId)
        );
      }
    }
    const testRuns = requestedRuns.filter((run) =>
      openProjects.get(run.projectId)
    );
    const testRunIds = testRuns.map((run) => run.id);

    if (testRuns.length === 0) {
      return NextResponse.json({ summaries: {} }, { status: 200 });
    }

    // Separate JUnit runs from regular runs
    const junitRunIds: number[] = [];
    const regularRunIds: number[] = [];
    const _testRunMap = new Map(testRuns.map((tr) => [tr.id, tr]));

    // Hybrid runs summarise as manual runs (their automated results are
    // projected onto TestRunCases) but also carry the automation block and
    // the last-import activity, so they join both batches.
    const hybridRunIds: number[] = [];
    testRuns.forEach((tr) => {
      if (isAutomatedTestRunType(tr.testRunType)) {
        junitRunIds.push(tr.id);
      } else {
        regularRunIds.push(tr.id);
        if (isHybridTestRunType(tr.testRunType)) hybridRunIds.push(tr.id);
      }
    });
    const automatedResultRunIds = [...junitRunIds, ...hybridRunIds];

    // Fetch batch comments counts
    const commentsCountsResult = await baseDb.$queryRaw<
      Array<{ testRunId: number; count: bigint }>
    >`
      SELECT "testRunId", COUNT(*) as count
      FROM "Comment"
      WHERE "testRunId" = ANY(${testRunIds})
        AND "isDeleted" = false
      GROUP BY "testRunId"
    `;
    const commentsCounts = new Map(
      commentsCountsResult.map((r) => [r.testRunId, Number(r.count)])
    );

    // Fetch summaries for regular runs
    const regularSummaries = await getBatchRegularRunSummaries(regularRunIds);

    // Fetch summaries for JUnit runs
    const junitSummaries = await getBatchJUnitRunSummaries(
      automatedResultRunIds
    );

    // Last imported write per automated run — the Automation Runs card stops
    // its "importing" spinner when this goes stale (an aborted CI job never
    // closes its run, so the workflow state alone can spin forever).
    const junitActivity = new Map<number, Date>();
    if (automatedResultRunIds.length > 0) {
      const activityRows = await baseDb.$queryRaw<
        Array<{ testRunId: number; lastActivity: Date | null }>
      >`
        SELECT
          jts."testRunId",
          GREATEST(MAX(jts."createdAt"), MAX(jtr."createdAt")) as "lastActivity"
        FROM "JUnitTestSuite" jts
        LEFT JOIN "JUnitTestResult" jtr ON jtr."testSuiteId" = jts.id
        WHERE jts."testRunId" = ANY(${automatedResultRunIds})
        GROUP BY jts."testRunId"
      `;
      activityRows.forEach((row) => {
        if (row.lastActivity) {
          junitActivity.set(row.testRunId, new Date(row.lastActivity));
        }
      });
    }

    // Combine all summaries
    const summaries: Record<number, TestRunSummaryData> = {};

    testRuns.forEach((tr) => {
      const isJUnit = isAutomatedTestRunType(tr.testRunType);
      const isHybrid = isHybridTestRunType(tr.testRunType);
      const summary = isJUnit
        ? junitSummaries.get(tr.id)
        : regularSummaries.get(tr.id);

      if (summary) {
        const importActivity = junitActivity.get(tr.id);
        const lastActivityAt =
          isJUnit || isHybrid
            ? (importActivity && importActivity > tr.createdAt
                ? importActivity
                : tr.createdAt
              ).toISOString()
            : undefined;
        // A hybrid run's automated results are the junit batch's, so its
        // execution window spans both result tables, as the per-run summary
        // reports it; a run fed by automation alone has no manual window.
        const hybridAutomated = isHybrid
          ? junitSummaries.get(tr.id)
          : undefined;
        const hybridAutomation =
          hybridAutomated?.junitSummary &&
          hybridAutomated.junitSummary.totalTests > 0
            ? hybridAutomated
            : undefined;
        summaries[tr.id] = {
          ...summary,
          ...(hybridAutomation
            ? {
                junitSummary: hybridAutomation.junitSummary,
                firstResultAt: earliestIso(
                  summary.firstResultAt,
                  hybridAutomation.firstResultAt
                ),
                lastResultAt: latestIso(
                  summary.lastResultAt,
                  hybridAutomation.lastResultAt
                ),
              }
            : {}),
          testRunType: tr.testRunType,
          workflowType: tr.state?.workflowType,
          isCompleted: tr.isCompleted,
          lastActivityAt,
          commentsCount: commentsCounts.get(tr.id) || 0,
          issues: tr.issues.map((issue) => ({
            ...issue,
            projectIds: [tr.projectId],
          })),
        };
      }
    });

    return NextResponse.json({ summaries });
  } catch (error) {
    console.error("Batch test run summary error:", error);
    return NextResponse.json(
      { error: "Failed to fetch test run summaries" },
      { status: 500 }
    );
  }
}

export const GET = withRequestRouting(handleGET);

async function getBatchRegularRunSummaries(
  testRunIds: number[]
): Promise<
  Map<
    number,
    Omit<TestRunSummaryData, "testRunType" | "issues" | "commentsCount">
  >
> {
  if (testRunIds.length === 0) {
    return new Map();
  }

  // Get aggregated status counts for all test runs in one query
  // A failing status on a quarantined case (failure triage) is reported as
  // its own Quarantined bucket instead of as a failure. On a completed run a
  // case holding the seeded Untested status counts with the never-executed
  // ones, as in getRegularRunSummary; on an open run it keeps its own bucket.
  const statusCounts = await baseDb.$queryRaw<
    Array<{
      testRunId: number;
      statusId: number | null;
      statusName: string | null;
      colorValue: string;
      quarantined: boolean;
      count: bigint;
      isCompleted: boolean | null;
    }>
  >`
    SELECT
      trc."testRunId",
      s.id as "statusId",
      s.name as "statusName",
      COALESCE(c.value, '#9ca3af') as "colorValue",
      (q.id IS NOT NULL AND s."isFailure" = true) as quarantined,
      COUNT(*) as count,
      s."isCompleted"
    FROM "TestRunCases" trc
    JOIN "TestRuns" tr ON trc."testRunId" = tr.id
    LEFT JOIN "Status" s ON trc."statusId" = s.id
      AND NOT (tr."isCompleted" AND s."systemName" = ${UNTESTED_STATUS_SYSTEM_NAME})
    LEFT JOIN "Color" c ON s."colorId" = c.id
    LEFT JOIN "CaseQuarantine" q ON q."caseId" = trc."repositoryCaseId"
    WHERE trc."testRunId" = ANY(${testRunIds})
      AND trc."isDeleted" = false
    GROUP BY trc."testRunId", s.id, s.name, c.value, quarantined, s."isCompleted"
    ORDER BY trc."testRunId", s.id ASC NULLS LAST
  `;

  // Get total elapsed time for all test runs in one query
  const elapsedResults = await baseDb.$queryRaw<
    Array<{ testRunId: number; totalElapsed: bigint | null }>
  >`
    SELECT
      trc."testRunId",
      COALESCE(SUM(
        COALESCE(trr.elapsed, 0) +
        COALESCE((
          SELECT SUM(COALESCE(trsr.elapsed, 0))
          FROM "TestRunStepResults" trsr
          WHERE trsr."testRunResultId" = trr.id
        ), 0)
      ), 0) as "totalElapsed"
    FROM "TestRunResults" trr
    JOIN "TestRunCases" trc ON trr."testRunCaseId" = trc.id
    WHERE trc."testRunId" = ANY(${testRunIds})
      AND trc."isDeleted" = false
      AND trr."isDeleted" = false
    GROUP BY trc."testRunId"
  `;

  // Estimates of the cases still to run (no status, or the Untested status)
  const estimateResults = await baseDb.$queryRaw<
    Array<{ testRunId: number; totalEstimate: bigint | null }>
  >`
    SELECT
      trc."testRunId",
      COALESCE(SUM(COALESCE(rc.estimate, 0)), 0) as "totalEstimate"
    FROM "TestRunCases" trc
    JOIN "RepositoryCases" rc ON trc."repositoryCaseId" = rc.id
    LEFT JOIN "Status" es ON es.id = trc."statusId"
    WHERE trc."testRunId" = ANY(${testRunIds})
      AND trc."isDeleted" = false
      AND (es.id IS NULL OR es."systemName" = ${UNTESTED_STATUS_SYSTEM_NAME})
    GROUP BY trc."testRunId"
  `;

  // Case details for the status bars. A case is pending until it has a live
  // result, the same rule as the run page's summary.
  type CaseDetail = {
    testRunId: number;
    id: number;
    repositoryCaseId: number;
    configurationName: string | null;
    caseName: string;
    statusId: number | null;
    statusName: string | null;
    colorValue: string;
    executedAt: Date | null;
    executedByName: string | null;
    elapsed: number | null;
    estimate: number | null;
    isPending: boolean;
    resultCount: bigint | null;
    statusOrder: number | null;
    quarantined: boolean;
  };
  const caseDetails = await baseDb.$queryRaw<Array<CaseDetail>>`
    WITH latest_result AS (
      SELECT DISTINCT ON (trr."testRunCaseId")
        trr."testRunCaseId",
        trr."executedAt",
        trr.elapsed,
        trr."executedById",
        COUNT(*) OVER (PARTITION BY trr."testRunCaseId") as "resultCount"
      FROM "TestRunResults" trr
      JOIN "TestRunCases" rtrc ON rtrc.id = trr."testRunCaseId"
      WHERE rtrc."testRunId" = ANY(${testRunIds})
        AND trr."isDeleted" = false
      ORDER BY trr."testRunCaseId", trr."executedAt" DESC, trr.id DESC
    )
    SELECT
      trc."testRunId",
      trc.id,
      trc."repositoryCaseId",
      conf.name as "configurationName",
      rc.name as "caseName",
      s.id as "statusId",
      s.name as "statusName",
      COALESCE(c.value, '#9ca3af') as "colorValue",
      lr."executedAt",
      u.name as "executedByName",
      lr.elapsed,
      rc.estimate,
      (lr."testRunCaseId" IS NULL) as "isPending",
      lr."resultCount",
      s.order as "statusOrder",
      (q.id IS NOT NULL AND s."isFailure" = true) as quarantined
    FROM "TestRunCases" trc
    JOIN "RepositoryCases" rc ON trc."repositoryCaseId" = rc.id
    JOIN "TestRuns" tr ON trc."testRunId" = tr.id
    LEFT JOIN "Configurations" conf ON tr."configId" = conf.id
    LEFT JOIN "Status" s ON trc."statusId" = s.id
      AND NOT (tr."isCompleted" AND s."systemName" = ${UNTESTED_STATUS_SYSTEM_NAME})
    LEFT JOIN "Color" c ON s."colorId" = c.id
    LEFT JOIN "CaseQuarantine" q ON q."caseId" = trc."repositoryCaseId"
    LEFT JOIN latest_result lr ON lr."testRunCaseId" = trc.id
    LEFT JOIN "User" u ON u.id = lr."executedById"
    WHERE trc."testRunId" = ANY(${testRunIds})
      AND trc."isDeleted" = false
    ORDER BY trc."testRunId", trc."order" ASC
  `;

  // Execution window per run: earliest and latest result. Results on a
  // soft-deleted case are excluded, same as the elapsed total above.
  const resultWindows = await baseDb.$queryRaw<
    Array<{
      testRunId: number;
      firstResultAt: Date | null;
      lastResultAt: Date | null;
    }>
  >`
    SELECT
      trc."testRunId",
      MIN(trr."executedAt") as "firstResultAt",
      MAX(trr."executedAt") as "lastResultAt"
    FROM "TestRunResults" trr
    JOIN "TestRunCases" trc ON trr."testRunCaseId" = trc.id
    WHERE trc."testRunId" = ANY(${testRunIds})
      AND trc."isDeleted" = false
      AND trr."isDeleted" = false
    GROUP BY trc."testRunId"
  `;
  const resultWindowMap = new Map(resultWindows.map((r) => [r.testRunId, r]));

  // Get forecasts and completion state for test runs. A case with no status
  // has never been executed: Pending while its run is open, Untested once the
  // run is completed and locked.
  const testRuns = await baseDb.testRuns.findMany({
    where: { id: { in: testRunIds } },
    select: { id: true, forecastManual: true, isCompleted: true },
  });
  const forecastMap = new Map(testRuns.map((tr) => [tr.id, tr.forecastManual]));
  const unexecutedLabelByRun = new Map(
    testRuns.map((tr) => [tr.id, unexecutedStatusName(tr.isCompleted)])
  );
  const unexecutedLabel = (testRunId: number) =>
    unexecutedLabelByRun.get(testRunId) ?? unexecutedStatusName(false);

  // Build summary map
  const summaries = new Map<
    number,
    Omit<TestRunSummaryData, "testRunType" | "issues" | "commentsCount">
  >();

  const elapsedMap = new Map(
    elapsedResults.map((r) => [r.testRunId, Number(r.totalElapsed || 0)])
  );
  const estimateMap = new Map(
    estimateResults.map((r) => [r.testRunId, Number(r.totalEstimate || 0)])
  );

  // Group status counts by test run
  const rawStatusCountsByRun = new Map<number, typeof statusCounts>();
  statusCounts.forEach((sc) => {
    if (!rawStatusCountsByRun.has(sc.testRunId)) {
      rawStatusCountsByRun.set(sc.testRunId, []);
    }
    rawStatusCountsByRun.get(sc.testRunId)!.push(sc);
  });
  const statusCountsByRun = new Map<
    number,
    Array<{
      statusId: number | null;
      statusName: string;
      colorValue: string;
      count: number;
      isCompleted?: boolean;
      resultType?: string;
    }>
  >();
  for (const [runId, rows] of rawStatusCountsByRun) {
    statusCountsByRun.set(
      runId,
      foldQuarantinedStatusCounts(
        rows.map((row) => ({
          ...row,
          statusName: row.statusName ?? unexecutedLabel(runId),
        }))
      ).map((row) => ({
        statusId: row.statusId,
        statusName: row.statusName,
        colorValue: row.colorValue,
        count: row.count,
        isCompleted: row.isCompleted ?? undefined,
        ...(row.resultType ? { resultType: row.resultType } : {}),
      }))
    );
  }

  // Group case details by test run
  const caseDetailsByRun = new Map<number, Array<(typeof caseDetails)[0]>>();
  caseDetails.forEach((detail) => {
    if (!caseDetailsByRun.has(detail.testRunId)) {
      caseDetailsByRun.set(detail.testRunId, []);
    }
    caseDetailsByRun.get(detail.testRunId)!.push(detail);
  });

  // Build summaries for each test run
  testRunIds.forEach((testRunId) => {
    const statusCountsForRun = statusCountsByRun.get(testRunId) || [];
    const totalCases = statusCountsForRun.reduce(
      (sum, sc) => sum + sc.count,
      0
    );
    const completedCases = statusCountsForRun
      .filter((sc) => sc.isCompleted === true)
      .reduce((sum, sc) => sum + sc.count, 0);
    const completionRate =
      totalCases > 0 ? Math.min((completedCases / totalCases) * 100, 100) : 0;

    const totalElapsed = elapsedMap.get(testRunId) || 0;
    const forecastManual = forecastMap.get(testRunId);
    const totalEstimate =
      forecastManual !== null && forecastManual !== undefined
        ? forecastManual
        : estimateMap.get(testRunId) || 0;

    const caseDetailsForRun = caseDetailsByRun.get(testRunId) || [];

    const resultWindow = resultWindowMap.get(testRunId);

    summaries.set(testRunId, {
      firstResultAt: resultWindow?.firstResultAt?.toISOString() ?? null,
      lastResultAt: resultWindow?.lastResultAt?.toISOString() ?? null,
      totalCases,
      statusCounts: statusCountsForRun,
      completionRate,
      totalElapsed,
      totalEstimate,
      caseDetails: caseDetailsForRun.map((detail) => ({
        id: detail.id,
        repositoryCaseId: detail.repositoryCaseId,
        testRunId: detail.testRunId,
        configurationName: detail.configurationName,
        caseName: detail.caseName,
        statusId: detail.statusId,
        statusName: detail.statusName ?? unexecutedLabel(testRunId),
        colorValue: detail.colorValue,
        executedAt: detail.executedAt,
        executedByName: detail.executedByName,
        elapsed: detail.elapsed,
        estimate: detail.estimate,
        isPending: detail.isPending,
        resultCount: Number(detail.resultCount ?? 0),
        statusOrder: detail.statusOrder,
      })),
    });
  });

  return summaries;
}

async function getBatchJUnitRunSummaries(
  testRunIds: number[]
): Promise<
  Map<
    number,
    Omit<TestRunSummaryData, "testRunType" | "issues" | "commentsCount">
  >
> {
  if (testRunIds.length === 0) {
    return new Map();
  }

  // Get aggregated result counts by status and type for all test runs.
  // Failures of quarantined cases (failure triage) are grouped apart so they
  // count as their own segment instead of as failures.
  const resultAggregates = await baseDb.$queryRaw<
    Array<{
      testRunId: number;
      statusId: number | null;
      statusName: string | null;
      colorValue: string | null;
      type: string | null;
      quarantined: boolean;
      count: bigint;
    }>
  >`
    SELECT
      jts."testRunId",
      jtr."statusId",
      s.name as "statusName",
      c.value as "colorValue",
      jtr.type,
      (q.id IS NOT NULL AND jtr.type IN ('FAILURE', 'ERROR')) as quarantined,
      COUNT(*) as count
    FROM "JUnitTestResult" jtr
    JOIN "JUnitTestSuite" jts ON jtr."testSuiteId" = jts.id
    LEFT JOIN "Status" s ON jtr."statusId" = s.id
    LEFT JOIN "Color" c ON s."colorId" = c.id
    LEFT JOIN "CaseQuarantine" q ON q."caseId" = jtr."repositoryCaseId"
    WHERE jts."testRunId" = ANY(${testRunIds})
    GROUP BY jts."testRunId", jtr."statusId", s.name, c.value, jtr.type, quarantined
  `;

  // Get total time from actual results for all test runs
  const timeResults = await baseDb.$queryRaw<
    Array<{ testRunId: number; totalTime: number | null }>
  >`
    SELECT
      jts."testRunId",
      COALESCE(SUM(jtr.time), 0) as "totalTime"
    FROM "JUnitTestResult" jtr
    JOIN "JUnitTestSuite" jts ON jtr."testSuiteId" = jts.id
    WHERE jts."testRunId" = ANY(${testRunIds})
    GROUP BY jts."testRunId"
  `;

  const timeMap = new Map(
    timeResults.map((r) => [r.testRunId, Number(r.totalTime || 0)])
  );

  // Execution window. A reporter only sometimes sends `executedAt`, so fall
  // back to the import time — an automated run with no timestamps at all would
  // otherwise show no start date.
  const resultWindows = await baseDb.$queryRaw<
    Array<{
      testRunId: number;
      firstResultAt: Date | null;
      lastResultAt: Date | null;
    }>
  >`
    SELECT
      jts."testRunId",
      MIN(COALESCE(jtr."executedAt", jtr."createdAt")) as "firstResultAt",
      MAX(COALESCE(jtr."executedAt", jtr."createdAt")) as "lastResultAt"
    FROM "JUnitTestResult" jtr
    JOIN "JUnitTestSuite" jts ON jtr."testSuiteId" = jts.id
    WHERE jts."testRunId" = ANY(${testRunIds})
    GROUP BY jts."testRunId"
  `;
  const resultWindowMap = new Map(resultWindows.map((r) => [r.testRunId, r]));

  // Group aggregates by test run
  const aggregatesByRun = new Map<
    number,
    Array<{
      statusId: number | null;
      statusName: string | null;
      colorValue: string | null;
      type: string | null;
      quarantined: boolean;
      count: number;
    }>
  >();

  resultAggregates.forEach((agg) => {
    if (!aggregatesByRun.has(agg.testRunId)) {
      aggregatesByRun.set(agg.testRunId, []);
    }
    aggregatesByRun.get(agg.testRunId)!.push({
      statusId: agg.statusId,
      statusName: agg.statusName,
      colorValue: agg.colorValue,
      type: agg.type,
      quarantined: agg.quarantined,
      count: Number(agg.count),
    });
  });

  // Build summaries for each test run
  const summaries = new Map<
    number,
    Omit<TestRunSummaryData, "testRunType" | "issues" | "commentsCount">
  >();

  testRunIds.forEach((testRunId) => {
    const aggregates = aggregatesByRun.get(testRunId) || [];

    const totalTests = aggregates.reduce((sum, agg) => sum + agg.count, 0);
    const totalFailures = aggregates
      .filter((agg) => agg.type === "FAILURE" && !agg.quarantined)
      .reduce((sum, agg) => sum + agg.count, 0);
    const totalErrors = aggregates
      .filter((agg) => agg.type === "ERROR" && !agg.quarantined)
      .reduce((sum, agg) => sum + agg.count, 0);
    const totalSkipped = aggregates
      .filter((agg) => agg.type === "SKIPPED")
      .reduce((sum, agg) => sum + agg.count, 0);
    const totalQuarantined = aggregates
      .filter((agg) => agg.quarantined)
      .reduce((sum, agg) => sum + agg.count, 0);
    const totalTime = timeMap.get(testRunId) || 0;

    // Build result segments
    const resultSegments = aggregates.map((agg, index) =>
      agg.quarantined
        ? {
            id: `aggregate-quarantined-${agg.statusId ?? "null"}-${agg.type ?? "UNKNOWN"}-${index}`,
            statusName: QUARANTINED_STATUS_NAME,
            statusColor: QUARANTINED_COLOR,
            resultType: QUARANTINED_RESULT_TYPE,
            count: agg.count,
            isAggregate: true,
          }
        : {
            id: `aggregate-${agg.statusId ?? "null"}-${agg.type ?? "UNKNOWN"}-${index}`,
            statusName: agg.statusName || agg.type || "PASSED",
            statusColor: agg.colorValue || junitFallbackColor(agg.type),
            resultType: agg.type || "PASSED",
            count: agg.count,
            isAggregate: true,
          }
    );

    // Sort by priority
    resultSegments.sort(
      (a, b) =>
        (JUNIT_SEGMENT_ORDER[a.resultType] ?? 99) -
        (JUNIT_SEGMENT_ORDER[b.resultType] ?? 99)
    );

    // Build status counts
    const statusCounts: TestRunSummaryData["statusCounts"] = [];
    const statusMap = new Map<
      string,
      { statusId: number | null; count: number }
    >();

    aggregates.forEach((agg) => {
      const key = agg.quarantined
        ? QUARANTINED_RESULT_TYPE
        : `${agg.statusId ?? "null"}-${agg.statusName ?? agg.type}`;
      const existing = statusMap.get(key);
      if (existing) {
        existing.count += agg.count;
        const row = statusCounts.find((c) =>
          agg.quarantined
            ? c.resultType === QUARANTINED_RESULT_TYPE
            : c.statusId === agg.statusId &&
              c.statusName === (agg.statusName || agg.type || "PASSED")
        );
        if (row) row.count += agg.count;
      } else {
        statusMap.set(key, {
          statusId: agg.quarantined ? null : agg.statusId,
          count: agg.count,
        });
        statusCounts.push(
          agg.quarantined
            ? {
                statusId: null,
                statusName: QUARANTINED_STATUS_NAME,
                colorValue: QUARANTINED_COLOR,
                count: agg.count,
                isCompleted: true,
                isSuccess: false,
                isFailure: false,
                resultType: QUARANTINED_RESULT_TYPE,
              }
            : {
                statusId: agg.statusId,
                statusName: agg.statusName || agg.type || "PASSED",
                colorValue: agg.colorValue || junitFallbackColor(agg.type),
                count: agg.count,
                resultType: agg.type || "PASSED",
              }
        );
      }
    });

    // Calculate completion rate
    const completedTests = aggregates
      .filter(
        (agg) =>
          agg.type === "PASSED" ||
          agg.type === "ERROR" ||
          agg.type === "FAILURE"
      )
      .reduce((sum, agg) => sum + agg.count, 0);
    const completionRate =
      totalTests > 0 ? Math.min((completedTests / totalTests) * 100, 100) : 0;

    const resultWindow = resultWindowMap.get(testRunId);

    summaries.set(testRunId, {
      firstResultAt: resultWindow?.firstResultAt?.toISOString() ?? null,
      lastResultAt: resultWindow?.lastResultAt?.toISOString() ?? null,
      totalCases: totalTests,
      statusCounts,
      completionRate,
      totalElapsed: totalTime,
      totalEstimate: 0,
      junitSummary: {
        totalTests,
        totalFailures,
        totalErrors,
        totalSkipped,
        totalQuarantined,
        totalTime,
        resultSegments,
      },
    });
  });

  return summaries;
}
