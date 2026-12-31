/**
 * API route for report drill-down functionality
 * Fetches underlying records for a clicked metric value
 */

import { baseDb } from "@/lib/db";
import { getProjectRelevantIssueIds } from "@/lib/projectIssueIds";
import { getServerSession } from "next-auth";
import { NextRequest } from "next/server";
import {
  rollupIssueReadiness,
  type IssueReadinessState,
} from "~/app/[locale]/projects/milestones/[projectId]/[milestoneId]/milestoneReadiness";
import { getEnhancedDb } from "~/lib/auth/utils";
import { resolveViewerProjectScope } from "~/lib/authContext";
import { issueReadableWhere } from "~/lib/issues/projectMembershipWhere";
import { getEffectiveRunCaseStatuses } from "~/lib/services/effectiveCaseStatus";
import { getMemberCoverage } from "~/lib/services/milestoneMemberCoverage";
import {
  DRILL_DOWN_MAX_PAGE_SIZE,
  type DrillDownRequest,
  type DrillDownResponse,
} from "~/lib/types/reportDrillDown";
import { authOptions } from "~/server/auth";
import {
  buildJunitResultQuery,
  buildTestExecutionQuery,
  DRILL_DOWN_DIMENSIONS_BY_REPORT,
  getModelForMetric,
  getQueryBuilderForMetric,
  ISSUE_LIST_SELECT,
} from "~/utils/drillDownQueryBuilders";
import { parseReportProjectId } from "~/utils/reportApiUtils";
import { getFolderSubtreeIds } from "~/utils/reportGrouping";
import {
  parseResultFieldMetricId,
  parseResultFieldNumber,
} from "~/utils/resultFieldMetrics";
import { withReplicaRoute } from "~/lib/db/replicaRoute";

/**
 * Result-level metrics on the test-execution and user-engagement reports
 * read BOTH sources — manual results (TestRunResults) and automated
 * results (JUnitTestResult) — so their drill-downs must list both.
 * Elapsed metrics additionally restrict to duration-bearing rows.
 */
const ELAPSED_RESULT_METRICS = new Set([
  "avgElapsed",
  "avgElapsedTime",
  "sumElapsed",
  "totalElapsedTime",
  "averageElapsed",
]);
const COUNT_RESULT_METRICS = new Set([
  "testResults",
  "testResultCount",
  "passRate",
  "executionCount",
]);

function isDualSourceResultDrillDown(context: {
  metricId: string;
  reportType: string;
}) {
  const baseReportType = context.reportType.replace(/^cross-project-/, "");
  return (
    (baseReportType === "test-execution" ||
      baseReportType === "user-engagement") &&
    (ELAPSED_RESULT_METRICS.has(context.metricId) ||
      COUNT_RESULT_METRICS.has(context.metricId))
  );
}

/**
 * Combined manual + JUnit drill-down for result-level metric cells. The two
 * sources are paged as one sequential list (all manual rows, then all JUnit
 * rows), each ordered by executedAt desc within its source.
 */
async function handleDualSourceDrillDown(
  context: DrillDownRequest["context"],
  offset: number,
  limit: number
) {
  const isElapsedMetric = ELAPSED_RESULT_METRICS.has(context.metricId);
  const manualQuery = buildTestExecutionQuery(context, offset, limit);
  if (isElapsedMetric) {
    // Only duration-bearing rows feed the elapsed metrics.
    manualQuery.where = { ...manualQuery.where, elapsed: { not: null } };
  }

  // The result-source dimension names the table a cell's rows came from, so
  // its drill-down reads only that source. A classified root-cause cell can
  // only match automated results — manual results never carry a failure
  // signature (the "None" root-cause cell still reads both sources).
  const resultSourceId = context.dimensions?.resultSource?.id;
  const rootCauseId = context.dimensions?.rootCause?.id;
  const rootCauseClassified =
    rootCauseId !== undefined && rootCauseId !== null && rootCauseId !== "";
  const includeManual = resultSourceId !== "AUTOMATED" && !rootCauseClassified;
  const includeAutomated = resultSourceId !== "MANUAL";

  const junitQuery = includeAutomated
    ? buildJunitResultQuery(context, {
        requireTime: isElapsedMetric,
      })
    : null;

  const [manualTotal, junitTotal] = await Promise.all([
    includeManual
      ? baseDb.testRunResults.count({ where: manualQuery.where })
      : Promise.resolve(0),
    junitQuery
      ? baseDb.jUnitTestResult.count({ where: junitQuery.where })
      : Promise.resolve(0),
  ]);

  const data: any[] = [];
  if (includeManual && offset < manualTotal) {
    const manualRows = await baseDb.testRunResults.findMany({
      ...manualQuery,
      skip: offset,
      take: limit,
    });
    data.push(
      ...manualRows.map((record: any) => ({
        ...record,
        name: record.testRunCase?.repositoryCase?.name || "Unknown Test Case",
      }))
    );
  }

  const remaining = limit - data.length;
  if (junitQuery && remaining > 0) {
    const junitRows = await baseDb.jUnitTestResult.findMany({
      ...junitQuery,
      skip: Math.max(0, offset - manualTotal),
      take: remaining,
    });
    data.push(
      ...junitRows.map((record: any) => ({
        // Manual and JUnit ids can collide numerically; prefix for row keys.
        id: `junit-${record.id}`,
        name: record.repositoryCase?.name || "Unknown Test Case",
        elapsed: record.time,
        executedAt: record.executedAt,
        executedById: record.createdById,
        executedBy: record.createdBy,
        statusId: record.statusId,
        status: record.status,
        testRunId: record.testSuite?.testRun?.id,
        testRun: record.testSuite?.testRun,
        testRunCase: {
          id: null,
          repositoryCase: record.repositoryCase,
        },
      }))
    );
  }

  // Pass-rate cells show a status breakdown; compute it across both
  // sources and judge "passed" by Status.isSuccess (matching the metric).
  let aggregates: DrillDownResponse["aggregates"];
  if (context.metricId === "passRate") {
    const [manualStatus, junitStatus] = await Promise.all([
      includeManual
        ? baseDb.testRunResults.groupBy({
            by: ["statusId"],
            where: manualQuery.where,
            _count: { id: true },
          })
        : Promise.resolve([] as any[]),
      junitQuery
        ? baseDb.jUnitTestResult.groupBy({
            by: ["statusId"],
            where: junitQuery.where,
            _count: { id: true },
          })
        : Promise.resolve([] as any[]),
    ]);
    const countByStatus = new Map<number, number>();
    [...manualStatus, ...junitStatus].forEach((row: any) => {
      if (row.statusId == null) return;
      countByStatus.set(
        row.statusId,
        (countByStatus.get(row.statusId) ?? 0) + row._count.id
      );
    });
    const statuses = await baseDb.status.findMany({
      where: { id: { in: [...countByStatus.keys()] } },
      include: { color: true },
    });
    const statusMap = new Map(statuses.map((st: any) => [st.id, st]));
    const statusCounts = [...countByStatus.entries()].map(
      ([statusId, count]) => ({
        statusId,
        statusName: statusMap.get(statusId)?.name || "Unknown",
        statusColor: statusMap.get(statusId)?.color?.value,
        count,
      })
    );
    const passed = [...countByStatus.entries()].reduce(
      (sum, [statusId, count]) =>
        sum + (statusMap.get(statusId)?.isSuccess ? count : 0),
      0
    );
    const grandTotal = manualTotal + junitTotal;
    aggregates = {
      statusCounts,
      passRate: grandTotal > 0 ? (passed / grandTotal) * 100 : 0,
    };
  }

  const total = manualTotal + junitTotal;
  const response: DrillDownResponse = {
    data,
    total,
    hasMore: offset + data.length < total,
    context,
    aggregates,
  };
  return Response.json(response);
}

/**
 * The results behind a result field's figure: the hand-recorded results of
 * the cell's group that hold a number in that field, each with its value.
 * Automated results carry no result fields, so a cell that names that
 * source (or a classified root cause, which only automated results have)
 * lists nothing.
 *
 * A stored value that is not a number is not part of the figure, and that
 * can only be told after reading it. The ids and values of the group are
 * read first, so the list and its total match the cell.
 */
async function handleResultFieldDrillDown(
  context: DrillDownRequest["context"],
  fieldId: number,
  offset: number,
  limit: number
) {
  const query = buildTestExecutionQuery(context, offset, limit);
  const rootCauseId = context.dimensions?.rootCause?.id;
  const manualOnly =
    context.dimensions?.resultSource?.id !== "AUTOMATED" &&
    (rootCauseId === undefined || rootCauseId === null || rootCauseId === "");

  const candidates = manualOnly
    ? await baseDb.testRunResults.findMany({
        where: { ...query.where, resultFieldValues: { some: { fieldId } } },
        select: {
          id: true,
          resultFieldValues: { where: { fieldId }, select: { value: true } },
        },
        orderBy: query.orderBy,
      })
    : [];
  const valueById = new Map<number, number>();
  for (const candidate of candidates) {
    for (const stored of candidate.resultFieldValues) {
      const value = parseResultFieldNumber(stored.value);
      if (value !== null) {
        valueById.set(candidate.id, value);
        break;
      }
    }
  }
  const ids = [...valueById.keys()];
  const pageIds = ids.slice(offset, offset + limit);

  const rows =
    pageIds.length > 0
      ? await baseDb.testRunResults.findMany({
          where: { id: { in: pageIds } },
          include: query.include,
        })
      : [];
  const rowById = new Map(rows.map((row: any) => [row.id, row]));
  const data = pageIds
    .map((id) => rowById.get(id))
    .filter((row) => row !== undefined)
    .map((record: any) => ({
      ...record,
      name: record.testRunCase?.repositoryCase?.name || "Unknown Test Case",
      resultFieldValue: valueById.get(record.id),
    }));

  const response: DrillDownResponse = {
    data,
    total: ids.length,
    hasMore: offset + data.length < ids.length,
    context,
  };
  return Response.json(response);
}

/**
 * Milestone-readiness metrics count member ISSUES per readiness state, so a
 * cell drills into the matching member-issue list — computed from the same
 * coverage rollup the report aggregates, never from a result-table query.
 */
const READINESS_STATE_BY_METRIC: Record<string, IssueReadinessState | "all"> = {
  percentReady: "passed",
  passed: "passed",
  failed: "failed",
  inProgress: "inProgress",
  notRun: "notRun",
  uncovered: "uncovered",
  totalIssues: "all",
};

async function handleMilestoneReadinessDrillDown(
  context: DrillDownRequest["context"],
  offset: number,
  limit: number,
  session: any
) {
  const milestoneId = Number(context.dimensions.milestone?.id);
  const projectId = Number(context.projectId);
  if (!milestoneId || !projectId) {
    return Response.json(
      { error: "Milestone readiness drill-down requires a milestone" },
      { status: 400 }
    );
  }

  const milestone = await baseDb.milestones.findFirst({
    where: { id: milestoneId, projectId },
    select: { id: true },
  });
  if (!milestone) {
    return Response.json({ error: "Milestone not found" }, { status: 404 });
  }

  const state = READINESS_STATE_BY_METRIC[context.metricId];
  const accessibleProjectIds = await resolveViewerProjectScope(session.user.id);
  const coverage = await getMemberCoverage(milestoneId, {
    projectId,
    accessibleProjectIds,
  });
  const matchingIssueIds = Object.entries(coverage)
    .filter(
      ([, breakdown]) =>
        state === "all" || rollupIssueReadiness(breakdown) === state
    )
    .map(([issueId]) => Number(issueId));

  const total = matchingIssueIds.length;
  const data: any[] =
    total > 0
      ? await baseDb.issue.findMany({
          where: { id: { in: matchingIssueIds } },
          select: ISSUE_LIST_SELECT,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          skip: offset,
          take: limit,
        })
      : [];

  const response: DrillDownResponse = {
    data,
    total,
    hasMore: offset + data.length < total,
    context,
  };
  return Response.json(response);
}

/**
 * Fill in `status` on run-case rows that carry none, from the case's latest
 * automated result within the same run (the shared effective-status
 * accessor). Mutates the rows in place so the response shape stays identical
 * to a manually-executed case — the drill-down columns read `row.status` and
 * shouldn't have to know which table it came from. Rows that genuinely never
 * executed keep a null status.
 */
async function resolveAutomatedRunCaseStatuses(rows: any[]) {
  const pending = (rows ?? []).filter(
    (r) => r?.status == null && r?.id != null
  );
  if (pending.length === 0) return;

  const effectiveStatuses = await getEffectiveRunCaseStatuses(
    pending.map((r) => r.id)
  );
  for (const row of pending) {
    const resolved = effectiveStatuses.get(row.id);
    if (resolved) row.status = resolved;
  }
}

async function reportPost(req: NextRequest) {
  try {
    // Check authentication
    const session = await getServerSession(authOptions);
    if (!session) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Parse request body
    const body: DrillDownRequest = await req.json();
    const { context, offset = 0 } = body;
    const limit = Math.min(
      Math.max(Number(body.limit) || 50, 1),
      DRILL_DOWN_MAX_PAGE_SIZE
    );

    // Validate required fields
    if (!context || !context.metricId || !context.reportType) {
      return Response.json(
        { error: "Invalid drill-down context" },
        { status: 400 }
      );
    }

    // Reject dimension keys the report's builders don't handle — a silently
    // ignored filter makes the drawer stop matching its cell.
    const allowedDimensions =
      DRILL_DOWN_DIMENSIONS_BY_REPORT[
        context.reportType.replace(/^cross-project-/, "")
      ];
    if (allowedDimensions) {
      const unknownKeys = Object.keys(context.dimensions ?? {}).filter(
        (key) => !allowedDimensions.has(key)
      );
      if (unknownKeys.length > 0) {
        console.warn(
          `Drill-down: unknown dimension key(s) [${unknownKeys.join(", ")}] for report type ${context.reportType}`
        );
        return Response.json(
          {
            error: `Unknown dimension(s) for ${context.reportType}: ${unknownKeys.join(", ")}`,
          },
          { status: 400 }
        );
      }
    }

    // Check admin access for cross-project reports
    if (context.mode === "cross-project" && session.user.access !== "ADMIN") {
      return Response.json(
        { error: "Admin access required for cross-project drill-down" },
        { status: 403 }
      );
    }

    // A drill-down that is not cross-project belongs to one project: the
    // request has to name it and the caller has to be able to open it
    // (checked through the enhanced client, so it follows the app's access
    // rules). The queries below run on the policy-free client and filter on
    // the project checked here.
    if (context.mode !== "cross-project") {
      const projectId = parseReportProjectId(context.projectId);
      if (projectId === undefined) {
        return Response.json(
          { error: "Project ID is required" },
          { status: 400 }
        );
      }
      if (session.user.access !== "ADMIN") {
        const enhanced = await getEnhancedDb(session);
        const project = await enhanced.projects.findFirst({
          where: { id: projectId },
          select: { id: true },
        });
        if (!project) {
          return Response.json({ error: "Forbidden" }, { status: 403 });
        }
      }
      context.projectId = projectId;
    }

    // When the folder dimension was rolled up (descendants included), resolve
    // the clicked folder's subtree so the drill-down matches the shown count.
    const folderDimension = context.dimensions?.folder;
    if (
      context.folderIncludeDescendants &&
      folderDimension?.id != null &&
      folderDimension.id !== ""
    ) {
      folderDimension.subtreeIds = await getFolderSubtreeIds(
        baseDb,
        Number(folderDimension.id)
      );
    }

    // Milestone-readiness cells drill into member-issue lists computed from
    // the same coverage rollup the report aggregates.
    if (
      context.reportType === "milestone-readiness" &&
      READINESS_STATE_BY_METRIC[context.metricId]
    ) {
      return await handleMilestoneReadinessDrillDown(
        context,
        offset,
        limit,
        session
      );
    }

    // A result field's figure, on the test execution report.
    const resultFieldMetric = parseResultFieldMetricId(context.metricId);
    if (
      resultFieldMetric &&
      context.reportType.replace(/^cross-project-/, "") === "test-execution"
    ) {
      return await handleResultFieldDrillDown(
        context,
        resultFieldMetric.fieldId,
        offset,
        limit
      );
    }

    // Result-level metric cells combine manual and automated results, so
    // their drill-down reads both tables.
    if (isDualSourceResultDrillDown(context)) {
      return await handleDualSourceDrillDown(context, offset, limit);
    }

    // Get the appropriate query builder for this metric
    const queryBuilder = getQueryBuilderForMetric(
      context.metricId,
      context.reportType
    );
    const modelName = getModelForMetric(context.metricId);

    // Build the query
    const query = queryBuilder(context, offset, limit);

    // Project-scoped issue drill-downs use the project-relevant population
    // (direct FK plus case/run/session links), matching the aggregation,
    // without the issues the viewer cannot read.
    if (
      (context.metricId === "issues" || context.metricId === "issueCount") &&
      context.projectId
    ) {
      const relevantIssueIds = await getProjectRelevantIssueIds(
        Number(context.projectId)
      );
      delete (query.where as any).projectId;
      (query.where as any).id = { in: relevantIssueIds };
      const scope = await resolveViewerProjectScope(session.user.id);
      if (scope !== null) {
        (query.where as any).AND = [issueReadableWhere(scope)];
      }
    }

    // Same for the linked-cases metric, whose issue population is nested
    // under the case's caseIssues join.
    if (context.metricId === "linkedCaseCount" && context.projectId) {
      const relevantIssueIds = await getProjectRelevantIssueIds(
        Number(context.projectId)
      );
      const scope = await resolveViewerProjectScope(session.user.id);
      const issueWhere = (query.where as any).caseIssues?.some?.issue;
      if (issueWhere) {
        delete issueWhere.projectId;
        issueWhere.id = { in: relevantIssueIds };
        if (scope !== null) {
          issueWhere.AND = [issueReadableWhere(scope)];
        }
      }
      // A shared tracker issue is linked from other projects too.
      if (scope !== null) {
        (query.where as any).projectId = { in: scope };
      }
    }

    // Execute the query using dynamic model access
    const model = (baseDb as any)[modelName];
    if (!model) {
      return Response.json(
        { error: `Invalid model: ${modelName}` },
        { status: 400 }
      );
    }

    // Fetch data and count in parallel
    const [rawData, total] = await Promise.all([
      model.findMany(query),
      model.count({ where: query.where }),
    ]);

    // Automated runs (JUnit, TestNG, Mocha, etc.) never denormalise a status
    // onto TestRunCases.statusId — the outcome lives in JUnitTestResult — so a
    // run-case with no status here may well have executed. Resolve those before
    // shaping the response, otherwise the drill-down reports "Completed: No"
    // for every automated case and contradicts the metric it drills into.
    if (context.metricId === "milestoneCompletion") {
      await resolveAutomatedRunCaseStatuses(rawData);
    }

    // Transform data to ensure 'name' field is populated correctly
    const data = rawData.map((record: any) => {
      // For test execution records, use the test case name
      if (
        context.metricId === "testResults" ||
        context.metricId === "passRate" ||
        context.metricId === "avgElapsed" ||
        context.metricId === "sumElapsed"
      ) {
        return {
          ...record,
          name: record.testRunCase?.repositoryCase?.name || "Unknown Test Case",
        };
      }
      // For other records, name should already be correct
      return record;
    });

    // Calculate if there are more records
    const hasMore = offset + data.length < total;

    const response: DrillDownResponse = {
      data,
      total,
      hasMore,
      context,
    };

    return Response.json(response);
  } catch (error: any) {
    console.error("Drill-down error:", error);
    return Response.json(
      { error: error.message || "Failed to fetch drill-down data" },
      { status: 500 }
    );
  }
}

export const POST = withReplicaRoute(reportPost);
