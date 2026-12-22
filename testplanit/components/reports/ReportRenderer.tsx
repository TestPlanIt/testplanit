"use client";

import { isDateGrouping, type DateGrouping } from "~/lib/reports/dateGrouping";
import { AutomationCandidatesReportPreset } from "@/components/automationCandidates/AutomationCandidatesReportPreset";
import { ReportChart } from "@/components/dataVisualizations/ReportChart";
import { DateFormatter } from "@/components/DateFormatter";
import { Loading } from "@/components/Loading";
import { MatrixReportPreset } from "@/components/matrix/MatrixReportPreset";
import { DataTable } from "@/components/tables/DataTable";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import {
  ColumnDef,
  ExpandedState,
  OnChangeFn,
  VisibilityState,
} from "@/components/tables/tableFeatures";
import { Download, Loader2 } from "lucide-react";
import { useSession } from "next-auth/react";
import { useLocale, useTranslations } from "next-intl";
import { useMemo } from "react";
import { useResultsTrendColumns } from "~/hooks/useResultsTrendColumns";
import { useAutomationTrendsColumns } from "~/hooks/useAutomationTrendsColumns";
import { useExecutionLogColumns } from "~/hooks/useExecutionLogColumns";
import { useFlakyTestsColumns } from "~/hooks/useFlakyTestsColumns";
import { useIssueTestCoverageSummaryColumns } from "~/hooks/useIssueTestCoverageColumns";
import { useReportColumns } from "~/hooks/useReportColumns";
import {
  useRequirementCoverageChangeColumns,
  useRequirementCoverageGapColumns,
  useRequirementTraceabilityColumns,
} from "~/hooks/useRequirementCoverageReportColumns";
import { useCodePinCoverageColumns } from "~/hooks/useCodePinCoverageColumns";
import { useImpactAnalysisColumns } from "~/hooks/useImpactAnalysisColumns";
import { useTestCaseHealthColumns } from "~/hooks/useTestCaseHealthColumns";
import { sortRequirementReportRows } from "~/utils/requirementReportSort";
import type {
  RequirementDebtSummary,
  RequirementTraceabilitySummary,
} from "~/utils/requirementReportSummaries";
import { isServerPagedReport } from "~/utils/serverPagedReports";
import type { RequirementCoverageChangesSummary } from "@/components/reports/RequirementCoverageChangesOverview";
import { RequirementCoverageChangesOverview } from "@/components/reports/RequirementCoverageChangesOverview";
import { RequirementCoverageOverview } from "@/components/reports/RequirementCoverageOverview";
import { RequirementDebtOverview } from "@/components/reports/RequirementDebtOverview";
import type { ResultsTrendMeta } from "~/utils/resultsTrendShared";

// Helper functions for report type matching
// These helpers allow us to write code that works with both project-level and cross-project variants
// without having to explicitly check for both (e.g., "automation-trends" and "cross-project-automation-trends")

/**
 * Strips the "cross-project-" prefix from a report type ID
 * @example getBaseReportType("cross-project-automation-trends") => "automation-trends"
 * @example getBaseReportType("automation-trends") => "automation-trends"
 */
function getBaseReportType(reportType: string): string {
  return reportType.replace(/^cross-project-/, "");
}

/**
 * Checks if a report type matches a base type (handles both project and cross-project variants)
 * @example matchesReportType("automation-trends", "automation-trends") => true
 * @example matchesReportType("cross-project-automation-trends", "automation-trends") => true
 * @example matchesReportType("flaky-tests", "automation-trends") => false
 */
function matchesReportType(reportType: string, baseType: string): boolean {
  return getBaseReportType(reportType) === baseType;
}

interface ReportRendererProps {
  // Data
  results: any[];
  chartData?: any[];
  // A server-paged report's chart numbers over its whole filtered set
  // (test-case-health `summary`), when `results` is only a page.
  chartSummary?: unknown;
  // Multi-line chart: also plot the sum of every series at each date.
  showChartTotals?: boolean;

  // Config
  reportType: string;
  dimensions?: Array<{ value: string; label: string }>;
  metrics?: Array<{ value: string; label: string }>;

  // Pre-generated columns (optional - if provided, these will be used instead of generating new ones)
  // This is useful for ReportBuilder which needs columns with drill-down handlers
  preGeneratedColumns?: ColumnDef<any>[];

  // Project info
  projectId?: number | string;
  mode?: "project" | "cross-project";
  projects?: Array<{ id: number; name: string }>;

  // Special report parameters
  consecutiveRuns?: number;
  staleDaysThreshold?: number;
  minExecutionsForRate?: number;
  lookbackDays?: number;
  dateGrouping?: string;
  totalFlakyTests?: number;

  // Iteration-matrix shared-link payload: when the share endpoint pre-fetches
  // the matrix axes server-side, this carries them through so MatrixReportPreset
  // can render without re-fetching (the matrix has no public-share aggregate
  // endpoint). `cells` arrives as Array<[key, value]> per JSON-serialization
  // and is reconstructed into a Map by MatrixReportPreset.
  matrixAxes?: {
    caseAxis: any[];
    configAxis: any[];
    cells: Array<[string, any]>;
    cellCount: number;
    statusMap: Record<number, any>;
  };

  // Automation-candidates shared-link payload: the share endpoint reads the
  // latest persisted snapshot directly from the DB and passes it through so
  // the preset renders without firing a (streaming, auth-gated) generation.
  // Snapshot reports are inherently view-only when shared — there's no
  // "regenerate this for a public viewer" interaction.
  automationCandidatesSnapshot?: any;

  // Results trend: the run's period axis, ranked projects and
  // settings, which the chart lays out from (the rows alone cannot say
  // which weeks exist or how they were cut).
  resultsTrend?: ResultsTrendMeta;

  // Results count + infinite scroll. `loadedCount` is how many rows are
  // currently in `results` (the "X" in "Showing X of Y"); `totalCount` is the
  // full match count. For full-set reports loadedCount === totalCount and
  // hasMore is false; execution-log fetches more on scroll.
  loadedCount: number;
  totalCount: number;
  hasMore?: boolean;
  isLoading?: boolean;
  onLoadMore?: () => void;
  loadMoreError?: boolean;
  onRetryLoadMore?: () => void;

  // CSV export (rendered in the results header when provided)
  onExportCsv?: () => void;
  isExportingCsv?: boolean;

  // Sorting
  sortConfig?: { column: string; direction: "asc" | "desc" } | null;
  onSortChange: (columnId: string) => void;
  onSortColumn?: (columnId: string, direction: "asc" | "desc" | null) => void;

  // Column visibility
  columnVisibility: VisibilityState;
  onColumnVisibilityChange: (visibility: VisibilityState) => void;

  // Grouping/Expansion (for hierarchical data)
  grouping?: string[];
  onGroupingChange?: OnChangeFn<string[]>;
  expanded?: ExpandedState;
  onExpandedChange?: OnChangeFn<ExpandedState>;

  // Display options
  reportSummary?: string;
  reportGeneratedAt?: Date | string;
  userTimezone?: string;

  // Read-only mode (for shared links - hides share button, etc.)
  readOnly?: boolean;

  // A report run is pending or in flight and no run has completed yet, so an
  // empty `results` means "still loading", not "no data" — render the Loading
  // indicator instead of the no-results card.
  awaitingFirstRun?: boolean;

  // A report that cannot run yet (the coverage-changes report before a
  // baseline is chosen) shows this instruction instead of "No results
  // found" — nothing was run, so nothing is missing.
  emptyPrompt?: string;

  // Children (for ShareButton in ReportBuilder, omitted in shared view)
  headerActions?: React.ReactNode;
}

export function ReportRenderer({
  results,
  chartData,
  chartSummary,
  showChartTotals = false,
  reportType,
  dimensions = [],
  metrics = [],
  preGeneratedColumns,
  projectId,
  mode = "project",
  projects = [],
  consecutiveRuns = 5,
  staleDaysThreshold: _staleDaysThreshold,
  minExecutionsForRate: _minExecutionsForRate,
  lookbackDays: _lookbackDays,
  dateGrouping,
  totalFlakyTests,
  matrixAxes,
  automationCandidatesSnapshot,
  resultsTrend,
  loadedCount,
  totalCount,
  hasMore = false,
  isLoading = false,
  onLoadMore,
  loadMoreError = false,
  onRetryLoadMore,
  onExportCsv,
  isExportingCsv = false,
  sortConfig,
  onSortChange,
  onSortColumn,
  columnVisibility,
  onColumnVisibilityChange,
  grouping,
  onGroupingChange,
  expanded,
  onExpandedChange,
  reportSummary,
  reportGeneratedAt,
  userTimezone,
  readOnly = false,
  awaitingFirstRun = false,
  emptyPrompt,
  headerActions,
}: ReportRendererProps) {
  const { data: session } = useSession();
  // The viewer's preferred date/time format; the default when signed out.
  const generatedAtFormat = session?.user?.preferences?.dateFormat
    ? `${session.user.preferences.dateFormat} ${session.user.preferences.timeFormat || "HH:mm"}`
    : "PPp";
  const locale = useLocale();
  const tCommon = useTranslations("common");
  const tReports = useTranslations("reports.ui");

  // Extract dimension and metric IDs for useReportColumns
  const dimensionIds = useMemo(
    () => dimensions.map((d) => d.value),
    [dimensions]
  );
  const metricIds = useMemo(() => metrics.map((m) => m.value), [metrics]);

  // Generate columns using all the specialized hooks (only if not pre-generated)
  // Automation trends has always opened weekly; the custom reports group
  // by day unless the run said otherwise.
  const customDateGrouping: DateGrouping = isDateGrouping(dateGrouping)
    ? dateGrouping
    : "daily";
  const standardColumns = useReportColumns(
    dimensionIds,
    metricIds,
    dimensions,
    metrics,
    undefined, // No drill-down for shared reports
    projectId,
    customDateGrouping
  );

  const automationTrendsColumns = useAutomationTrendsColumns(
    projects,
    dateGrouping ?? "weekly"
  );

  const flakyTestsColumns = useFlakyTestsColumns(
    consecutiveRuns,
    projectId,
    dimensionIds,
    mode === "cross-project"
  );

  const testCaseHealthColumns = useTestCaseHealthColumns(
    projectId,
    dimensionIds,
    mode === "cross-project"
  );

  const impactAnalysisColumns = useImpactAnalysisColumns(
    projectId,
    dimensionIds,
    mode === "cross-project"
  );

  const codePinCoverageColumns = useCodePinCoverageColumns(
    projectId,
    dimensionIds,
    mode === "cross-project"
  );

  const resultsTrendColumns = useResultsTrendColumns(
    resultsTrend?.settings.dateGrouping ?? "weekly",
    mode === "cross-project"
  );

  const issueTestCoverageColumns = useIssueTestCoverageSummaryColumns(
    projectId,
    dimensionIds,
    mode === "cross-project"
  );

  const executionLogColumns = useExecutionLogColumns(
    projectId,
    mode === "cross-project"
  );

  // Requirement report types (D-2, COV-04) are pre-built, flat tables — no
  // dimension/metric picker, no grouping. Every covering case's row names
  // its own project, so the only project context the column set needs is
  // whether to add the column naming the REQUIREMENT's project, which only
  // the cross-project variants have more than one of.
  const isCrossProjectRequirementReport = mode === "cross-project";
  const requirementCoverageGapColumns = useRequirementCoverageGapColumns(
    results,
    undefined,
    isCrossProjectRequirementReport
  );
  const requirementTraceabilityColumns = useRequirementTraceabilityColumns(
    isCrossProjectRequirementReport
  );
  const requirementCoverageChangeColumns =
    useRequirementCoverageChangeColumns();

  // Choose which columns to use based on report type (same logic as ReportBuilder)
  // If preGeneratedColumns are provided (e.g., from ReportBuilder with drill-down handlers), use those
  const generatedColumns = matchesReportType(reportType, "automation-trends")
    ? automationTrendsColumns
    : matchesReportType(reportType, "flaky-tests")
      ? flakyTestsColumns
      : matchesReportType(reportType, "test-case-health")
        ? testCaseHealthColumns
        : matchesReportType(reportType, "impact-analysis")
          ? impactAnalysisColumns
          : matchesReportType(reportType, "code-pin-coverage")
            ? codePinCoverageColumns
            : matchesReportType(reportType, "results-trend")
              ? resultsTrendColumns
              : matchesReportType(reportType, "issue-test-coverage")
                ? issueTestCoverageColumns
                : matchesReportType(reportType, "execution-log")
                  ? executionLogColumns
                  : matchesReportType(reportType, "requirement-coverage-gaps")
                    ? requirementCoverageGapColumns
                    : matchesReportType(reportType, "requirement-traceability")
                      ? requirementTraceabilityColumns
                      : matchesReportType(
                            reportType,
                            "requirement-coverage-changes"
                          )
                        ? requirementCoverageChangeColumns
                        : standardColumns;

  const columns = preGeneratedColumns || generatedColumns;

  // Determine which reports are pre-built
  const isAutomationTrends = matchesReportType(reportType, "automation-trends");
  const isFlakyTests = matchesReportType(reportType, "flaky-tests");
  const isTestCaseHealth = matchesReportType(reportType, "test-case-health");
  const isImpactAnalysis = matchesReportType(reportType, "impact-analysis");
  const isCodePinCoverage = matchesReportType(reportType, "code-pin-coverage");
  const isResultsTrend = matchesReportType(reportType, "results-trend");
  const isIssueTestCoverage = matchesReportType(
    reportType,
    "issue-test-coverage"
  );
  const isExecutionLog = matchesReportType(reportType, "execution-log");
  const isIterationMatrix = matchesReportType(reportType, "iteration-matrix");
  const isAutomationCandidates = matchesReportType(
    reportType,
    "automation-candidates"
  );
  const isRequirementCoverageGaps = matchesReportType(
    reportType,
    "requirement-coverage-gaps"
  );
  const isRequirementTraceability = matchesReportType(
    reportType,
    "requirement-traceability"
  );
  const isRequirementCoverageChanges = matchesReportType(
    reportType,
    "requirement-coverage-changes"
  );

  // The virtualized DataTable is manualSorting — the caller owns row
  // order. The requirement reports return their full set in path order
  // and their handler ignores sortColumn, so the sort a header menu
  // requests is applied HERE, to the in-memory rows, rather than as a
  // full-matrix refetch per click. Every other report type keeps its
  // existing (server-ordered) rows untouched.
  const requirementSortedResults = useMemo(() => {
    if (
      !isRequirementCoverageGaps &&
      !isRequirementTraceability &&
      !isRequirementCoverageChanges
    ) {
      return results;
    }
    // A server-paged run already arrives in the requested order (the
    // handler applies the same comparator to the whole set); re-sorting a
    // page here would only reorder the window.
    if (isServerPagedReport(reportType)) {
      return results;
    }
    return sortRequirementReportRows(results ?? [], sortConfig);
  }, [
    isRequirementCoverageGaps,
    isRequirementTraceability,
    isRequirementCoverageChanges,
    reportType,
    results,
    sortConfig,
  ]);

  // The results trend's table rolls each period up: cross-project, the
  // combined row leads and expands to the project rows of that period;
  // single-project, the combined row only repeats the project's own, so the
  // project rows stand alone. The rows arrive sorted, and filtering keeps
  // that order within each level. The CSV keeps the flat rows.
  const trendTableRows = useMemo(() => {
    if (!isResultsTrend) return null;
    const rows = (results ?? []) as any[];
    if (mode !== "cross-project") {
      return rows.filter((row) => row.project !== null);
    }
    const projectRowsByPeriod = new Map<string, any[]>();
    for (const row of rows) {
      if (row.project === null) continue;
      const bucket = projectRowsByPeriod.get(row.periodStart) ?? [];
      bucket.push(row);
      projectRowsByPeriod.set(row.periodStart, bucket);
    }
    return rows
      .filter((row) => row.project === null)
      .map((row) => ({
        ...row,
        subRows: projectRowsByPeriod.get(row.periodStart) ?? [],
      }));
  }, [isResultsTrend, mode, results]);
  const trendNested = trendTableRows !== null && mode === "cross-project";

  // Maximum number of data points to render in charts
  const MAX_CHART_DATA_POINTS = 50;

  // Keyed on what the chart draws, so rows the table loads on scroll leave it alone.
  const dataForChart = chartData || results;

  // Memoize the chart component
  const memoizedChart = useMemo(() => {
    // Check if we should show a chart. Deliberately NOT joined by
    // isRequirementCoverageGaps/isRequirementTraceability -- unlike the five
    // report types listed here, the requirement reports have no chart-shaped
    // aggregation at all (no grouping, unlike issue-test-coverage's
    // getGroupedRowModel-driven summary) and always carry empty
    // dimensionIds/metricIds since they are isPreBuilt with no dimension
    // picker. Leaving them out of this list means this condition's existing
    // `(dimensionIds.length === 0 || metricIds.length === 0)` clause already
    // resolves to "no chart" for both, which is the correct outcome for a
    // flat, table-only report — adding them here would need a
    // requirement-specific chart that does not exist.
    if (
      !dataForChart ||
      dataForChart.length === 0 ||
      (!isAutomationTrends &&
        !isFlakyTests &&
        !isTestCaseHealth &&
        !isImpactAnalysis &&
        !isCodePinCoverage &&
        !isResultsTrend &&
        !isIssueTestCoverage &&
        !isExecutionLog &&
        (dimensionIds.length === 0 || metricIds.length === 0))
    ) {
      return { chart: null, isTruncated: false, totalDataPoints: 0 };
    }

    // For flaky tests, prioritize tests with highest attention score
    let dataToLimit = dataForChart;
    if (isFlakyTests && Array.isArray(dataForChart)) {
      const decayFactor = 0.7;
      dataToLimit = dataForChart
        .map((test: any) => {
          const executions = test.executions || [];
          let recencyScore = 0;
          let weight = 1;

          for (const execution of executions) {
            if (!execution.isSuccess) {
              recencyScore += weight;
            }
            weight *= decayFactor;
          }

          const maxScore =
            executions.length > 0
              ? (1 - Math.pow(decayFactor, executions.length)) /
                (1 - decayFactor)
              : 1;
          const normalizedRecency = maxScore > 0 ? recencyScore / maxScore : 0;

          const normalizedFlips = test.flipCount / (consecutiveRuns - 1 || 1);
          const priorityScore = normalizedFlips * 0.5 + normalizedRecency * 0.5;

          return { ...test, _priorityScore: priorityScore };
        })
        .sort((a: any, b: any) => b._priorityScore - a._priorityScore);
    }

    const isTruncated = dataToLimit.length > MAX_CHART_DATA_POINTS;
    const limitedChartData = isTruncated
      ? dataToLimit.slice(0, MAX_CHART_DATA_POINTS)
      : dataToLimit;

    // For Test Case Health, Issue Test Coverage, and Execution Log, pass all data for accurate summaries
    const chartResults =
      isTestCaseHealth ||
      isImpactAnalysis ||
      isCodePinCoverage ||
      isResultsTrend ||
      isIssueTestCoverage ||
      isExecutionLog
        ? dataForChart
        : limitedChartData;

    return {
      chart: (
        <ReportChart
          results={chartResults}
          chartSummary={chartSummary}
          showTotals={showChartTotals}
          dimensions={dimensions}
          metrics={metrics}
          reportType={reportType}
          projects={projects}
          consecutiveRuns={consecutiveRuns}
          totalFlakyTests={totalFlakyTests}
          projectId={projectId}
          dateGrouping={customDateGrouping}
          resultsTrend={resultsTrend}
        />
      ),
      isTruncated:
        isTestCaseHealth ||
        isImpactAnalysis ||
        isCodePinCoverage ||
        isResultsTrend ||
        isIssueTestCoverage
          ? false
          : isTruncated,
      totalDataPoints: dataForChart.length,
    };
  }, [
    dataForChart,
    chartSummary,
    customDateGrouping,
    showChartTotals,
    reportType,
    dimensions,
    metrics,
    projects,
    consecutiveRuns,
    totalFlakyTests,
    projectId,
    dimensionIds.length,
    metricIds.length,
    isAutomationTrends,
    isFlakyTests,
    isTestCaseHealth,
    isImpactAnalysis,
    isCodePinCoverage,
    isResultsTrend,
    isIssueTestCoverage,
    isExecutionLog,
    resultsTrend,
  ]);

  // Iteration Matrix preset bypasses the chart/table pipeline entirely.
  // MatrixReportPreset is self-fetching (`useMatrixAggregation` +
  // `useMatrixFilters`) so it inherits the dedicated `/projects/[id]/matrix`
  // page's cell-cap handling, filter UX, and URL-backed share state. The
  // ReportBuilder shell still owns title / save / share chrome; the data
  // fetch path is independent of the report-builder POST flow.
  if (isIterationMatrix && projectId) {
    return (
      <MatrixReportPreset
        projectId={
          typeof projectId === "string" ? parseInt(projectId, 10) : projectId
        }
        prefetchedAxes={matrixAxes}
        readOnly={readOnly}
        headerActions={headerActions}
      />
    );
  }

  // Automation Candidates is a snapshot-style LLM report — fundamentally
  // different shape from query-driven aggregations (ranked list with per-row
  // rationale + Generate/History/Delete chrome). Mirrors the matrix preset's
  // self-contained early-return pattern.
  if (isAutomationCandidates && projectId) {
    return (
      <AutomationCandidatesReportPreset
        projectId={
          typeof projectId === "string" ? parseInt(projectId, 10) : projectId
        }
        readOnly={readOnly}
        headerActions={headerActions}
        prefetchedSnapshot={automationCandidatesSnapshot}
      />
    );
  }

  if (!results || results.length === 0) {
    if (awaitingFirstRun) {
      return <Loading />;
    }
    if (emptyPrompt) {
      return (
        <div className="flex h-full items-center justify-center">
          <Card className="max-w-md" data-testid="report-empty-prompt">
            <CardHeader>
              <CardTitle>
                {isRequirementCoverageChanges
                  ? tReports("reportTypes.requirementCoverageChanges.label")
                  : tReports("noResultsFound")}
              </CardTitle>
              <CardDescription>{emptyPrompt}</CardDescription>
            </CardHeader>
          </Card>
        </div>
      );
    }
    return (
      <div className="flex h-full items-center justify-center">
        <Card className="max-w-md">
          <CardHeader>
            <CardTitle>{tReports("noResultsFound")}</CardTitle>
            <CardDescription>
              {dimensionIds.length > 0 && metricIds.length > 0
                ? tReports("noDataMatchingCriteria")
                : // The requirement reports are always dimension/metric-free
                  // (isPreBuilt, no picker), so without these two branches
                  // an empty result would fall through to
                  // "selectAtLeastOneDimensionAndMetric" -- nonsensical for
                  // a report type with no dimension/metric selection at
                  // all. The gaps report gets its own POSITIVE empty-state
                  // message (26-01's requirementCoverage.noGaps): zero rows
                  // there means every requirement is covered, which is good
                  // news, not "no data available."
                  isRequirementCoverageGaps
                  ? tReports("requirementCoverage.noGaps")
                  : isRequirementCoverageChanges
                    ? tReports("requirementCoverage.noChanges")
                    : isRequirementTraceability
                      ? tReports("requirementCoverage.noData")
                      : isAutomationTrends ||
                          isFlakyTests ||
                          isTestCaseHealth ||
                          isImpactAnalysis ||
                          isCodePinCoverage ||
                          isResultsTrend ||
                          isIssueTestCoverage ||
                          isExecutionLog
                        ? tReports("noDataAvailable")
                        : tReports("selectAtLeastOneDimensionAndMetric")}
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  return (
    <ResizablePanelGroup
      direction="vertical"
      // Half of 56rem is the least height that shows a chart whole. On a
      // shorter window the page scrolls to the results table instead.
      className="h-full min-h-[max(calc(100vh-14rem),56rem)]"
      autoSaveId={
        readOnly ? "shared-report-panels" : "report-builder-results-panels"
      }
    >
      {/* Visualization Panel */}
      <ResizablePanel
        id="report-results-top"
        order={1}
        defaultSize={50}
        minSize={20}
        collapsedSize={0}
        collapsible
      >
        <Card className="flex h-full flex-col overflow-hidden rounded-none border-0">
          <CardHeader className="shrink-0 pt-2 pb-2">
            <div className="flex items-start justify-between">
              <div className="flex-1">
                <CardTitle>{tCommon("visualization")}</CardTitle>
                {reportSummary && (
                  <CardDescription>{reportSummary}</CardDescription>
                )}
                {reportGeneratedAt && (
                  <p className="text-xs text-muted-foreground">
                    {tReports("generatedAt")}{" "}
                    <DateFormatter
                      date={reportGeneratedAt}
                      formatString={generatedAtFormat}
                      timezone={userTimezone}
                    />
                  </p>
                )}
                {memoizedChart.isTruncated && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {tReports("chartDataTruncated.message", {
                      shown: MAX_CHART_DATA_POINTS.toLocaleString(locale),
                      total:
                        memoizedChart.totalDataPoints.toLocaleString(locale),
                    })}
                  </p>
                )}
              </div>
              {headerActions}
            </div>
          </CardHeader>
          <CardContent className="flex min-h-0 flex-1 flex-col px-6 pt-2 pb-4">
            {/* Focusable so keyboard users can scroll a report whose content
                has nothing else to focus (WCAG 2.1.1). */}
            <div className="min-h-0 w-full flex-1 overflow-auto" tabIndex={0}>
              {/* The traceability report's visualization: coverage donut
                  + stat tiles (its legend) + a coverage-by-hierarchy
                  breakdown, all computed from the same rows the table
                  shows so the panel can never disagree with it. */}
              {isRequirementTraceability && (results?.length ?? 0) > 0 ? (
                <RequirementCoverageOverview
                  rows={results}
                  summary={
                    chartSummary as RequirementTraceabilitySummary | undefined
                  }
                />
              ) : isRequirementCoverageGaps && (results?.length ?? 0) > 0 ? (
                <RequirementDebtOverview
                  rows={results}
                  summary={chartSummary as RequirementDebtSummary | undefined}
                />
              ) : isRequirementCoverageChanges && (results?.length ?? 0) > 0 ? (
                <RequirementCoverageChangesOverview
                  rows={results}
                  summary={
                    chartSummary as
                      RequirementCoverageChangesSummary | undefined
                  }
                />
              ) : (
                memoizedChart.chart
              )}
            </div>
          </CardContent>
        </Card>
      </ResizablePanel>

      <ResizableHandle withHandle />

      {/* Results Table Panel */}
      <ResizablePanel
        id="report-results-bottom"
        order={2}
        defaultSize={50}
        minSize={20}
        collapsedSize={0}
        collapsible
      >
        <Card className="h-full overflow-hidden rounded-none border-0">
          <CardHeader className="pt-2 pb-2">
            <div className="flex flex-row items-end justify-between gap-4">
              <CardTitle>{tCommon("results")}</CardTitle>
              <div className="flex items-center gap-3">
                {totalCount > 0 && (
                  <div
                    className="text-sm text-muted-foreground"
                    data-testid="report-results-summary"
                  >
                    {tCommon("pagination.showing")}{" "}
                    {(trendTableRows
                      ? trendTableRows.length
                      : loadedCount
                    ).toLocaleString(locale)}{" "}
                    {tCommon("of")}{" "}
                    {(trendTableRows
                      ? trendTableRows.length
                      : totalCount
                    ).toLocaleString(locale)}{" "}
                    {tCommon("results")}
                  </div>
                )}
                {onExportCsv && totalCount > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={onExportCsv}
                    disabled={isExportingCsv}
                    data-testid="report-export-csv-button"
                  >
                    {isExportingCsv ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Download className="h-4 w-4" />
                    )}
                    {tReports("exportCsv")}
                  </Button>
                )}
              </div>
            </div>
          </CardHeader>
          <CardContent className="h-[calc(100%-4rem)] p-6 pt-0">
            <DataTable
              virtualized
              pinLastColumn={false}
              columns={columns as ColumnDef<any>[]}
              data={trendTableRows ?? requirementSortedResults}
              columnVisibility={columnVisibility}
              onColumnVisibilityChange={onColumnVisibilityChange}
              columnSizingStorageKey={`report:${getBaseReportType(reportType)}`}
              sortConfig={sortConfig || undefined}
              onSortChange={onSortChange}
              onSortColumn={onSortColumn}
              grouping={grouping}
              onGroupingChange={onGroupingChange}
              expanded={expanded}
              onExpandedChange={onExpandedChange}
              getSubRows={
                isExecutionLog
                  ? (row: any) => row.steps as any[] | undefined
                  : trendNested
                    ? (row: any) => row.subRows as any[] | undefined
                    : undefined
              }
              subRowsLabel={
                isExecutionLog
                  ? tCommon("fields.steps").toLowerCase()
                  : trendNested
                    ? tCommon("fields.projects").toLowerCase()
                    : undefined
              }
              hasMore={hasMore}
              isLoading={isLoading}
              onLoadMore={onLoadMore}
              loadMoreError={loadMoreError}
              onRetryLoadMore={onRetryLoadMore}
            />
          </CardContent>
        </Card>
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
