import type { TxClient } from "~/lib/zenstack";

import type { baseDb } from "~/lib/db";
import { UNTESTED_STATUS_SYSTEM_NAME } from "~/utils/untestedStatus";
import {
  isAutomatedTestRunType,
  isHybridTestRunType,
} from "~/utils/testResultTypes";

// Type + pure aggregation helper live in a client-safe sibling so the
// in-app summary component (a client component) can import them without
// pulling Prisma into the browser bundle. Re-exported here so existing
// server-side imports of `~/lib/services/testRunSummary` keep working.
export type {
  TestRunSummaryData,
  RunSummaryAggregates,
  PerCaseIterationCounts,
} from "./testRunSummary-shared";
export { aggregateRunCounts } from "./testRunSummary-shared";
import {
  earliestIso,
  JUNIT_SEGMENT_ORDER,
  junitFallbackColor,
  latestIso,
  QUARANTINED_COLOR,
  QUARANTINED_RESULT_TYPE,
  QUARANTINED_STATUS_NAME,
  unexecutedStatusName,
  type PerCaseIterationCounts,
  type TestRunSummaryData,
} from "./testRunSummary-shared";

/**
 * Accept either the singleton client or a `TxClient` so the
 * webhook emitter can pass `tx` (Plan 02-05 Task 5.2) and read post-write
 * state inside the same transaction that produced the emission.
 */
type DbLike = typeof baseDb | TxClient;

/**
 * `~/lib/db` is loaded on demand rather than imported: this module is reached
 * from sideEffectsPlugin, and constructing the db singletons installs that
 * plugin onto the client. A static import makes the cycle load-order
 * dependent. Every caller on the mutation path passes its own transaction
 * client, so this default is only resolved for callers that supply none.
 */
async function defaultDbClient(): Promise<DbLike> {
  const db = await import("~/lib/db");
  return db.baseDb;
}

/**
 * Compute the test run summary data shape used by the in-app summary UI
 * (components/TestRunCasesSummary.tsx) and — per D-15 — by the
 * test_run.completed outbound webhook payload.
 *
 * @param testRunId The TestRuns.id (number).
 * @param options.includeCaseDetails When true, fetch the per-case detail
 *   array (requires extra LATERAL joins — only used by the in-app detail
 *   view; the webhook emitter omits it).
 * @param options.client Optional client override; defaults to the singleton.
 *   Pass a `TxClient` to read inside an active tx.
 */
export async function getTestRunSummary(
  testRunId: number,
  options: { includeCaseDetails?: boolean; client?: DbLike } = {}
): Promise<TestRunSummaryData> {
  const client: DbLike = options.client ?? (await defaultDbClient());
  const includeCaseDetails = options.includeCaseDetails ?? false;

  // Get test run type and workflow + linked issues
  const testRun = await client.testRuns.findUnique({
    where: { id: testRunId },
    select: {
      testRunType: true,
      forecastManual: true,
      projectId: true,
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

  if (!testRun) {
    throw new TestRunNotFoundError(testRunId);
  }

  const isJUnitRun = isAutomatedTestRunType(testRun.testRunType);

  const commentsCountResult = await client.$queryRaw<Array<{ count: bigint }>>`
    SELECT COUNT(*) as count
    FROM "Comment"
    WHERE "testRunId" = ${testRunId}
      AND "isDeleted" = false
  `;
  const commentsCount = Number(commentsCountResult[0]?.count || 0);

  const baseSummary = isJUnitRun
    ? await getJUnitRunSummary(testRunId, client)
    : await getRegularRunSummary(
        testRunId,
        testRun.forecastManual,
        includeCaseDetails,
        client,
        testRun.isCompleted
      );

  // A hybrid run is summarised as a manual run (its automated results are
  // projected onto TestRunCases, so the case counts are right) and carries
  // the automation figures as a separate block. Attempts are never added to
  // case counts — the two are different units.
  if (isHybridTestRunType(testRun.testRunType)) {
    const automated = await getJUnitRunSummary(testRunId, client);
    if (automated.junitSummary && automated.junitSummary.totalTests > 0) {
      baseSummary.junitSummary = automated.junitSummary;
      baseSummary.firstResultAt = earliestIso(
        baseSummary.firstResultAt,
        automated.firstResultAt
      );
      baseSummary.lastResultAt = latestIso(
        baseSummary.lastResultAt,
        automated.lastResultAt
      );
    }
  }

  return {
    ...baseSummary,
    testRunType: testRun.testRunType,
    workflowType: testRun.state?.workflowType ?? null,
    isCompleted: testRun.isCompleted,
    commentsCount,
    issues: testRun.issues.map((issue) => ({
      ...issue,
      projectIds: [testRun.projectId],
    })),
  };
}

/**
 * Distinguishes "test run not found" from generic DB errors so the route
 * handler can return 404 while the webhook emitter swallows / retries.
 */
export class TestRunNotFoundError extends Error {
  constructor(public testRunId: number) {
    super(`Test run not found: ${testRunId}`);
    this.name = "TestRunNotFoundError";
  }
}

/**
 * Collapses the quarantined rows of a per-status count into one Quarantined
 * bucket (not a failure, but completed) and passes the rest through.
 */
export function foldQuarantinedStatusCounts<
  T extends {
    statusId: number | null;
    statusName: string;
    colorValue: string;
    quarantined: boolean;
    count: bigint | number;
    isCompleted: boolean | null;
    isSuccess?: boolean | null;
    isFailure?: boolean | null;
  },
>(
  rows: T[]
): Array<{
  statusId: number | null;
  statusName: string;
  colorValue: string;
  count: number;
  isCompleted: boolean | null;
  isSuccess: boolean | null;
  isFailure: boolean | null;
  resultType?: string;
}> {
  const out: ReturnType<typeof foldQuarantinedStatusCounts> = [];
  let quarantined = 0;
  for (const row of rows) {
    if (row.quarantined) {
      quarantined += Number(row.count);
      continue;
    }
    out.push({
      statusId: row.statusId,
      statusName: row.statusName,
      colorValue: row.colorValue,
      count: Number(row.count),
      isCompleted: row.isCompleted,
      isSuccess: row.isSuccess ?? null,
      isFailure: row.isFailure ?? null,
    });
  }
  if (quarantined > 0) {
    out.push({
      statusId: null,
      statusName: QUARANTINED_STATUS_NAME,
      colorValue: QUARANTINED_COLOR,
      count: quarantined,
      isCompleted: true,
      isSuccess: false,
      isFailure: false,
      resultType: QUARANTINED_RESULT_TYPE,
    });
  }
  return out;
}

export async function getRegularRunSummary(
  testRunId: number,
  forecastManual: number | null,
  includeCaseDetails: boolean,
  client?: DbLike,
  isRunCompleted = false
): Promise<
  Omit<TestRunSummaryData, "testRunType" | "issues" | "commentsCount">
> {
  client ??= await defaultDbClient();
  // Cases with no status have never been executed: Pending while the run is
  // open, Untested once it is completed and locked. A case holding the seeded
  // Untested status was recorded as not tested, which is a different thing
  // while the run is open and the same thing once it is completed: only then
  // does the Status join leave that row out, so the case lands in the same
  // bucket.
  const unexecutedLabel = unexecutedStatusName(isRunCompleted);
  // A failing status on a quarantined case (failure triage) is reported as
  // its own Quarantined bucket instead of as a failure.
  const rawStatusCounts = await client.$queryRaw<
    Array<{
      statusId: number | null;
      statusName: string | null;
      colorValue: string;
      quarantined: boolean;
      count: bigint;
      isCompleted: boolean | null;
      isSuccess: boolean | null;
      isFailure: boolean | null;
    }>
  >`
    SELECT
      s.id as "statusId",
      s.name as "statusName",
      COALESCE(c.value, '#9ca3af') as "colorValue",
      (q.id IS NOT NULL AND s."isFailure" = true) as quarantined,
      COUNT(*) as count,
      s."isCompleted",
      s."isSuccess",
      s."isFailure"
    FROM "TestRunCases" trc
    LEFT JOIN "Status" s ON trc."statusId" = s.id
      AND NOT (${isRunCompleted}::boolean AND s."systemName" = ${UNTESTED_STATUS_SYSTEM_NAME})
    LEFT JOIN "Color" c ON s."colorId" = c.id
    LEFT JOIN "CaseQuarantine" q ON q."caseId" = trc."repositoryCaseId"
    WHERE trc."testRunId" = ${testRunId}
      AND trc."isDeleted" = false
    GROUP BY s.id, s.name, c.value, quarantined, s."isCompleted", s."isSuccess", s."isFailure"
    ORDER BY s.id ASC NULLS LAST
  `;
  const statusCounts = foldQuarantinedStatusCounts(
    rawStatusCounts.map((row) => ({
      ...row,
      statusName: row.statusName ?? unexecutedLabel,
    }))
  );

  const elapsedResult = await client.$queryRaw<
    Array<{ totalElapsed: bigint | null }>
  >`
    SELECT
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
    WHERE trc."testRunId" = ${testRunId}
      AND trc."isDeleted" = false
      AND trr."isDeleted" = false
  `;

  const estimateResult = await client.$queryRaw<
    Array<{ totalEstimate: bigint | null }>
  >`
    SELECT
      COALESCE(SUM(COALESCE(rc.estimate, 0)), 0) as "totalEstimate"
    FROM "TestRunCases" trc
    JOIN "RepositoryCases" rc ON trc."repositoryCaseId" = rc.id
    LEFT JOIN "Status" es ON es.id = trc."statusId"
    WHERE trc."testRunId" = ${testRunId}
      AND trc."isDeleted" = false
      AND (es.id IS NULL OR es."systemName" = ${UNTESTED_STATUS_SYSTEM_NAME})
  `;

  // Execution window: the run starts at its earliest result and ends at its
  // latest. Results on a soft-deleted case are excluded, same as the elapsed
  // total above, so removing a case can't strand the window on it.
  const resultWindow = await client.$queryRaw<
    Array<{ firstResultAt: Date | null; lastResultAt: Date | null }>
  >`
    SELECT
      MIN(trr."executedAt") as "firstResultAt",
      MAX(trr."executedAt") as "lastResultAt"
    FROM "TestRunResults" trr
    JOIN "TestRunCases" trc ON trr."testRunCaseId" = trc.id
    WHERE trc."testRunId" = ${testRunId}
      AND trc."isDeleted" = false
      AND trr."isDeleted" = false
  `;

  let caseDetails: Array<{
    id: number;
    repositoryCaseId: number;
    testRunId: number;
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
    resultCount: bigint;
    statusOrder: number | null;
    quarantined: boolean;
  }> = [];

  if (includeCaseDetails) {
    caseDetails = await client.$queryRaw<typeof caseDetails>`
      SELECT
        trc.id,
        trc."repositoryCaseId",
        trc."testRunId",
        conf.name as "configurationName",
        rc.name as "caseName",
        s.id as "statusId",
        s.name as "statusName",
        COALESCE(c.value, '#9ca3af') as "colorValue",
        latest_result."executedAt",
        u.name as "executedByName",
        latest_result.elapsed,
        rc.estimate,
        CASE WHEN latest_result.id IS NULL THEN true ELSE false END as "isPending",
        COALESCE(result_count.count, 0) as "resultCount",
        s.order as "statusOrder",
        (q.id IS NOT NULL AND s."isFailure" = true) as quarantined
      FROM "TestRunCases" trc
      JOIN "RepositoryCases" rc ON trc."repositoryCaseId" = rc.id
      JOIN "TestRuns" tr ON trc."testRunId" = tr.id
      LEFT JOIN "Configurations" conf ON tr."configId" = conf.id
      LEFT JOIN "Status" s ON trc."statusId" = s.id
        AND NOT (${isRunCompleted}::boolean AND s."systemName" = ${UNTESTED_STATUS_SYSTEM_NAME})
      LEFT JOIN "Color" c ON s."colorId" = c.id
      LEFT JOIN "CaseQuarantine" q ON q."caseId" = trc."repositoryCaseId"
      LEFT JOIN LATERAL (
        SELECT
          trr.id,
          trr."executedAt",
          trr.elapsed,
          trr."executedById"
        FROM "TestRunResults" trr
        WHERE trr."testRunCaseId" = trc.id
          AND trr."isDeleted" = false
        ORDER BY trr."executedAt" DESC
        LIMIT 1
      ) latest_result ON true
      LEFT JOIN "User" u ON latest_result."executedById" = u.id
      LEFT JOIN LATERAL (
        SELECT COUNT(*) as count
        FROM "TestRunResults" trr
        WHERE trr."testRunCaseId" = trc.id
          AND trr."isDeleted" = false
      ) result_count ON true
      WHERE trc."testRunId" = ${testRunId}
        AND trc."isDeleted" = false
      ORDER BY trc."order" ASC
      LIMIT 1000
    `;
  }

  const totalCases = statusCounts.reduce(
    (sum, item) => sum + Number(item.count),
    0
  );

  const completedCases = statusCounts
    .filter((item) => item.isCompleted === true)
    .reduce((sum, item) => sum + Number(item.count), 0);
  const completionRate =
    totalCases > 0 ? Math.min((completedCases / totalCases) * 100, 100) : 0;

  const totalElapsed = Number(elapsedResult[0]?.totalElapsed || 0);
  const totalEstimate =
    forecastManual !== null
      ? forecastManual
      : Number(estimateResult[0]?.totalEstimate || 0);

  const result: Omit<
    TestRunSummaryData,
    "testRunType" | "issues" | "commentsCount"
  > = {
    firstResultAt: resultWindow[0]?.firstResultAt?.toISOString() ?? null,
    lastResultAt: resultWindow[0]?.lastResultAt?.toISOString() ?? null,
    totalCases,
    statusCounts: statusCounts.map((item) => ({
      statusId: item.statusId,
      statusName: item.statusName,
      colorValue: item.colorValue,
      count: Number(item.count),
      isCompleted: item.isCompleted ?? undefined,
      isSuccess: item.isSuccess ?? undefined,
      isFailure: item.isFailure ?? undefined,
      ...(item.resultType ? { resultType: item.resultType } : {}),
    })),
    completionRate,
    totalElapsed,
    totalEstimate,
  };

  if (includeCaseDetails) {
    result.caseDetails = caseDetails.map((item) => ({
      ...item,
      statusName: item.statusName ?? unexecutedLabel,
      resultCount: Number(item.resultCount),
    }));
  }

  return result;
}

export async function getJUnitRunSummary(
  testRunId: number,
  client?: DbLike
): Promise<
  Omit<TestRunSummaryData, "testRunType" | "issues" | "commentsCount">
> {
  client ??= await defaultDbClient();
  // Failures of quarantined cases (failure triage) are grouped apart so
  // they count as their own segment instead of as failures.
  const resultAggregates = await client.$queryRaw<
    Array<{
      statusId: number | null;
      statusName: string | null;
      colorValue: string | null;
      type: string | null;
      quarantined: boolean;
      count: bigint;
      isCompleted: boolean | null;
      isSuccess: boolean | null;
      isFailure: boolean | null;
    }>
  >`
    SELECT
      jtr."statusId",
      s.name as "statusName",
      c.value as "colorValue",
      jtr.type,
      (q.id IS NOT NULL AND jtr.type IN ('FAILURE', 'ERROR')) as quarantined,
      COUNT(*) as count,
      s."isCompleted",
      s."isSuccess",
      s."isFailure"
    FROM "JUnitTestResult" jtr
    JOIN "JUnitTestSuite" jts ON jtr."testSuiteId" = jts.id
    LEFT JOIN "Status" s ON jtr."statusId" = s.id
    LEFT JOIN "Color" c ON s."colorId" = c.id
    LEFT JOIN "CaseQuarantine" q ON q."caseId" = jtr."repositoryCaseId"
    WHERE jts."testRunId" = ${testRunId}
    GROUP BY jtr."statusId", s.name, c.value, jtr.type, quarantined, s."isCompleted", s."isSuccess", s."isFailure"
  `;

  const timeResult = await client.$queryRaw<
    Array<{ totalTime: number | null }>
  >`
    SELECT COALESCE(SUM(jtr.time), 0) as "totalTime"
    FROM "JUnitTestResult" jtr
    JOIN "JUnitTestSuite" jts ON jtr."testSuiteId" = jts.id
    WHERE jts."testRunId" = ${testRunId}
  `;

  // Execution window. A reporter only sometimes sends `executedAt`, so fall
  // back to the import time — an automated run with no timestamps at all would
  // otherwise show no start date.
  const resultWindow = await client.$queryRaw<
    Array<{ firstResultAt: Date | null; lastResultAt: Date | null }>
  >`
    SELECT
      MIN(COALESCE(jtr."executedAt", jtr."createdAt")) as "firstResultAt",
      MAX(COALESCE(jtr."executedAt", jtr."createdAt")) as "lastResultAt"
    FROM "JUnitTestResult" jtr
    JOIN "JUnitTestSuite" jts ON jtr."testSuiteId" = jts.id
    WHERE jts."testRunId" = ${testRunId}
  `;

  const totalTests = resultAggregates.reduce(
    (sum, agg) => sum + Number(agg.count),
    0
  );
  const totalFailures = resultAggregates
    .filter((agg) => agg.type === "FAILURE" && !agg.quarantined)
    .reduce((sum, agg) => sum + Number(agg.count), 0);
  const totalErrors = resultAggregates
    .filter((agg) => agg.type === "ERROR" && !agg.quarantined)
    .reduce((sum, agg) => sum + Number(agg.count), 0);
  const totalSkipped = resultAggregates
    .filter((agg) => agg.type === "SKIPPED")
    .reduce((sum, agg) => sum + Number(agg.count), 0);
  const totalQuarantined = resultAggregates
    .filter((agg) => agg.quarantined)
    .reduce((sum, agg) => sum + Number(agg.count), 0);
  const totalTime = Number(timeResult[0]?.totalTime || 0);

  const resultSegments = resultAggregates.map((agg, index) => {
    if (agg.quarantined) {
      return {
        id: `aggregate-quarantined-${agg.statusId ?? "null"}-${agg.type ?? "UNKNOWN"}-${index}`,
        statusName: QUARANTINED_STATUS_NAME,
        statusColor: QUARANTINED_COLOR,
        resultType: QUARANTINED_RESULT_TYPE,
        count: Number(agg.count),
        isAggregate: true,
      };
    }
    return {
      id: `aggregate-${agg.statusId ?? "null"}-${agg.type ?? "UNKNOWN"}-${index}`,
      statusName: agg.statusName || agg.type || "PASSED",
      statusColor: agg.colorValue || junitFallbackColor(agg.type),
      resultType: agg.type || "PASSED",
      count: Number(agg.count),
      isAggregate: true,
    };
  });

  resultSegments.sort(
    (a, b) =>
      (JUNIT_SEGMENT_ORDER[a.resultType] ?? 99) -
      (JUNIT_SEGMENT_ORDER[b.resultType] ?? 99)
  );

  const statusCounts: TestRunSummaryData["statusCounts"] = [];
  const statusMap = new Map<
    string,
    { statusId: number | null; count: number }
  >();

  resultAggregates.forEach((agg) => {
    if (agg.quarantined) {
      const existing = statusMap.get(QUARANTINED_RESULT_TYPE);
      if (existing) {
        existing.count += Number(agg.count);
        const row = statusCounts.find(
          (c) => c.resultType === QUARANTINED_RESULT_TYPE
        );
        if (row) row.count += Number(agg.count);
      } else {
        statusMap.set(QUARANTINED_RESULT_TYPE, {
          statusId: null,
          count: Number(agg.count),
        });
        statusCounts.push({
          statusId: null,
          statusName: QUARANTINED_STATUS_NAME,
          colorValue: QUARANTINED_COLOR,
          count: Number(agg.count),
          isCompleted: true,
          isSuccess: false,
          isFailure: false,
          resultType: QUARANTINED_RESULT_TYPE,
        });
      }
      return;
    }
    const key = `${agg.statusId ?? "null"}-${agg.statusName ?? agg.type}`;
    const existing = statusMap.get(key);
    if (existing) {
      existing.count += Number(agg.count);
    } else {
      statusMap.set(key, {
        statusId: agg.statusId,
        count: Number(agg.count),
      });
      statusCounts.push({
        statusId: agg.statusId,
        statusName: agg.statusName || agg.type || "PASSED",
        colorValue: agg.colorValue || junitFallbackColor(agg.type),
        count: Number(agg.count),
        // Status-table flags when joined; fall back to JUnit `type` for unmapped junit results.
        isCompleted: agg.isCompleted ?? agg.type != null,
        isSuccess: agg.isSuccess ?? (agg.type === "PASSED" ? true : undefined),
        isFailure:
          agg.isFailure ??
          (agg.type === "FAILURE" || agg.type === "ERROR" ? true : undefined),
        resultType: agg.type || "PASSED",
      });
    }
  });

  const completedTests = resultAggregates
    .filter(
      (agg) =>
        agg.type === "PASSED" || agg.type === "ERROR" || agg.type === "FAILURE"
    )
    .reduce((sum, agg) => sum + Number(agg.count), 0);
  const completionRate =
    totalTests > 0 ? Math.min((completedTests / totalTests) * 100, 100) : 0;

  return {
    firstResultAt: resultWindow[0]?.firstResultAt?.toISOString() ?? null,
    lastResultAt: resultWindow[0]?.lastResultAt?.toISOString() ?? null,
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
  };
}

/**
 * Read per-case iteration counts from the denormalized counters on
 * TestRunCases (INT-03 / D-04 / D-14). Non-parameterized cases report
 * `iterationCount: 0` and zeros across all four buckets — required by the
 * INT-03 acceptance criterion that non-parameterized cases must not report
 * false-positive iteration counts.
 *
 * `notRun` is derived: `max(total - passed - failed - skipped, 0)`. The
 * clamp guards against transient inconsistencies between the counters and
 * `totalIterations` (e.g., the denormalizer wrote a counter higher than
 * total) so the webhook payload never carries a negative count.
 *
 * Pure read — no joins, no aggregates, single SELECT against TestRunCases.
 * Safe to call inside the same transaction as `getTestRunSummary` so the
 * webhook emitter sees a consistent post-write snapshot.
 */
export async function getPerCaseIterationCounts(
  testRunId: number,
  client?: DbLike
): Promise<PerCaseIterationCounts[]> {
  client ??= await defaultDbClient();
  const rows = await client.testRunCases.findMany({
    where: { testRunId, isDeleted: false },
    select: {
      id: true,
      passedIterations: true,
      failedIterations: true,
      skippedIterations: true,
      totalIterations: true,
    },
    orderBy: { order: "asc" },
  });
  return rows.map((row) => {
    const total = row.totalIterations;
    const passed = row.passedIterations;
    const failed = row.failedIterations;
    const skipped = row.skippedIterations;
    const notRun = Math.max(total - passed - failed - skipped, 0);
    return {
      testRunCaseId: row.id,
      iterationCount: total,
      iterationsByStatus: {
        passed,
        failed,
        skipped,
        notRun,
      },
    };
  });
}
