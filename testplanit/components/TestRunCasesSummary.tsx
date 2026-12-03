import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { DateFormatter } from "@/components/DateFormatter";
import { IssuesListDisplay } from "@/components/tables/IssuesListDisplay";
import { PENDING_SEGMENT_CLASS } from "@/components/StatusDisplay";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpDown,
  Calendar,
  CalendarClock,
  CheckCircle2,
  Clock,
  Combine,
  HelpCircle,
  ListChecks,
  Loader2,
  MessageSquare,
  Timer,
  User,
} from "lucide-react";
import { useSession } from "next-auth/react";
import { useLocale, useTranslations } from "next-intl";
import {
  QUARANTINED_COLOR,
  QUARANTINED_RESULT_TYPE,
} from "~/lib/services/testRunSummary-shared";
import { useParams } from "next/navigation";
import { useMemo, useState } from "react";
import type { TestRunSummaryData } from "~/app/api/test-runs/[testRunId]/summary/route";
import { Link } from "~/lib/navigation";
import { aggregateRunCounts } from "~/lib/services/testRunSummary-shared";
import { cn } from "~/utils";
import { wallClockSecondsBetween } from "~/utils/automatedRunMetrics";
import {
  contrastingTextColor,
  statusSurfaceVars,
} from "~/utils/contrastingTextColor";
import { toHumanReadable } from "~/utils/duration";
import { isAutomatedTestRunType } from "~/utils/testResultTypes";
import { sortSummaryItems } from "~/utils/summarySort";
import { computeStatusBarSegmentWidths } from "~/utils/statusBarSegmentWidths";
import { apiFetch } from "~/lib/basePath";

interface TestRunCasesSummaryProps {
  testRunId: number;
  testRunIds?: number[]; // For multi-config support
  projectId?: string | number;
  className?: string;
  testRunType?: string;
  // Support for pre-fetched data (batch mode)
  summaryData?: TestRunSummaryData;
  /**
   * True while the parent's BATCH summary fetch is still in flight. Suppresses
   * this component's own per-run fallback fetch — without it, a list of N rows
   * fans out N `/summary` requests during the window before the batch lands
   * (a network storm on big milestones), all of which the batch then obsoletes.
   */
  summaryLoading?: boolean;
}

export function TestRunCasesSummary({
  testRunId,
  testRunIds,
  projectId: propProjectId,
  className,
  testRunType: _testRunType,
  summaryData: preFetchedSummaryData,
  summaryLoading = false,
}: TestRunCasesSummaryProps) {
  const tCommon = useTranslations("common");
  const tGlobal = useTranslations();
  const locale = useLocale();
  const { data: session } = useSession();
  const params = useParams();

  // Use projectId from props if provided, otherwise from URL params
  const projectId = propProjectId || params.projectId;

  // Determine which test run IDs to fetch (use testRunIds if provided, otherwise just testRunId)
  const effectiveTestRunIds =
    testRunIds && testRunIds.length > 0 ? testRunIds : [testRunId];
  const isMultiConfig = effectiveTestRunIds.length > 1;

  // Fetch summary data from API - for multi-config, fetch all and aggregate.
  // If pre-fetched data is provided, skip the API call. Live updates are NOT
  // driven from inside this component — the parent page (run detail or runs
  // list) owns the SSE stream and invalidates this query's key on wake-up so
  // there's at most one EventSource per browser tab regardless of how many
  // summary widgets are rendered.
  const { data: fetchedSummaryData, isLoading } = useQuery<TestRunSummaryData>({
    queryKey: ["testRunSummary", ...effectiveTestRunIds],
    queryFn: async () => {
      if (!isMultiConfig) {
        // Single test run - use existing endpoint with case details for color bar
        const response = await apiFetch(
          `/api/test-runs/${testRunId}/summary?includeCaseDetails=true`
        );
        if (!response.ok) {
          throw new Error("Failed to fetch test run summary");
        }
        return response.json();
      }

      // Multi-config - fetch all and aggregate
      const summaries = await Promise.all(
        effectiveTestRunIds.map(async (id) => {
          const response = await apiFetch(
            `/api/test-runs/${id}/summary?includeCaseDetails=true`
          );
          if (!response.ok) {
            throw new Error(`Failed to fetch test run summary for ${id}`);
          }
          return response.json() as Promise<TestRunSummaryData>;
        })
      );

      // Aggregate the summaries
      return aggregateSummaries(summaries);
    },
    enabled:
      !preFetchedSummaryData &&
      !summaryLoading &&
      effectiveTestRunIds.length > 0 &&
      effectiveTestRunIds[0] > 0,
    // No refetchInterval — live updates come from the parent's SSE stream
    // invalidating the query above. The 30s stale window is kept so a manual
    // revisit after an idle minute still re-fetches even if no SSE wake-up
    // arrived (e.g. the tab was backgrounded long enough for the stream to
    // drop and reconnect).
    staleTime: 30000,
  });

  // Use pre-fetched data if available, otherwise use fetched data
  const summaryData = preFetchedSummaryData || fetchedSummaryData;

  // Helper function to aggregate multiple summaries
  function aggregateSummaries(
    summaries: TestRunSummaryData[]
  ): TestRunSummaryData {
    if (summaries.length === 0) {
      return {
        testRunType: "REGULAR",
        totalCases: 0,
        statusCounts: [],
        completionRate: 0,
        totalElapsed: 0,
        totalEstimate: 0,
        commentsCount: 0,
        issues: [],
        caseDetails: [],
      };
    }

    if (summaries.length === 1) {
      return summaries[0];
    }

    // Aggregate status counts
    const statusCountMap = new Map<
      string,
      {
        statusId: number | null;
        statusName: string;
        colorValue: string;
        count: number;
        isCompleted?: boolean;
      }
    >();

    let totalCases = 0;
    let totalElapsed = 0;
    let totalEstimate = 0;
    let commentsCount = 0;
    // ISO strings compare correctly as strings (all UTC via toISOString).
    let firstResultAt: string | null = null;
    let lastResultAt: string | null = null;
    const allIssues: TestRunSummaryData["issues"] = [];
    const allCaseDetails: NonNullable<TestRunSummaryData["caseDetails"]> = [];

    summaries.forEach((summary) => {
      totalCases += summary.totalCases;
      totalElapsed += summary.totalElapsed;
      totalEstimate += summary.totalEstimate;
      commentsCount += summary.commentsCount;
      if (
        summary.firstResultAt &&
        (!firstResultAt || summary.firstResultAt < firstResultAt)
      ) {
        firstResultAt = summary.firstResultAt;
      }
      if (
        summary.lastResultAt &&
        (!lastResultAt || summary.lastResultAt > lastResultAt)
      ) {
        lastResultAt = summary.lastResultAt;
      }

      // Aggregate status counts
      summary.statusCounts.forEach((sc) => {
        // Unexecuted cases of every configuration share one bucket even when
        // some configurations are completed (Untested) and others open
        // (Pending); the label is resolved from the aggregate below.
        const key =
          sc.statusId === null && !sc.resultType
            ? "unexecuted"
            : `${sc.statusId}-${sc.statusName}`;
        const existing = statusCountMap.get(key);
        if (existing) {
          existing.count += sc.count;
        } else {
          statusCountMap.set(key, { ...sc });
        }
      });

      // Collect all issues (dedupe by id)
      summary.issues.forEach((issue) => {
        if (!allIssues.some((i) => i.id === issue.id)) {
          allIssues.push(issue);
        }
      });

      // Collect all case details
      if (summary.caseDetails) {
        allCaseDetails.push(...summary.caseDetails);
      }
    });

    // Calculate aggregated completion rate via the shared helper so the
    // in-app summary and the test_run.completed Slack formatter use one
    // source of truth for "completed" semantics.
    const statusCounts = Array.from(statusCountMap.values());
    const { completionPct } = aggregateRunCounts({ totalCases, statusCounts });
    const completionRate = completionPct;

    return {
      testRunType: summaries[0].testRunType,
      isCompleted: summaries.every((summary) => summary.isCompleted === true),
      totalCases,
      statusCounts,
      completionRate,
      totalElapsed,
      totalEstimate,
      commentsCount,
      firstResultAt,
      lastResultAt,
      issues: allIssues,
      caseDetails: allCaseDetails,
      junitSummary: summaries[0].junitSummary, // JUnit summary doesn't aggregate well
    };
  }

  const { data: firstStatus } = useClientQueries(schema).status.useFindFirst({
    where: { isDeleted: false },
    orderBy: { order: "asc" },
    include: { color: true },
  });

  const [sortMode, setSortMode] = useState<"date" | "status">("date");

  const sortedCaseDetails = useMemo(
    () =>
      sortSummaryItems(
        summaryData?.caseDetails ?? [],
        sortMode,
        firstStatus?.id,
        firstStatus?.order ?? 0
      ),
    [summaryData, sortMode, firstStatus?.id, firstStatus?.order]
  );

  // Get date format from user preferences
  const dateTimeFormat = session?.user.preferences?.dateFormat
    ? `${session.user.preferences.dateFormat} ${session.user.preferences.timeFormat || "HH:mm"}`
    : undefined;

  // Only show loading skeleton if we're actually loading (not using pre-fetched data)
  if ((isLoading || summaryLoading) && !preFetchedSummaryData) {
    return (
      <div className={cn("flex w-full flex-col space-y-1", className)}>
        <Skeleton className="h-2.5 w-full rounded-full" />
        <Skeleton className="h-5 w-40" />
      </div>
    );
  }

  if (!summaryData) {
    return (
      <div className={cn("flex w-full flex-col space-y-1", className)}>
        <div className="flex items-center gap-1 text-xs text-foreground">
          <HelpCircle className="h-4 w-4" />
          <span>{tCommon("labels.noResults")}</span>
        </div>
      </div>
    );
  }

  const isJUnitRun = isAutomatedTestRunType(summaryData.testRunType);

  // A case with no status has never been executed. While the run is open it
  // is Pending; once the run is completed it is locked, so it is Untested.
  const unexecutedLabel = tCommon(
    summaryData.isCompleted ? "labels.untested" : "status.pending"
  );
  const isUnexecutedCount = (status: {
    statusId: number | null;
    resultType?: string;
  }) => status.statusId === null && !status.resultType;

  // If there are no cases, show a default message
  if (summaryData.totalCases === 0) {
    return (
      <div className={cn("flex w-full flex-col space-y-1", className)}>
        <div
          className="flex h-2.5 w-full overflow-x-auto overflow-y-hidden rounded-full"
          data-status-bar
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <Link
                href={`/projects/runs/${projectId}/${testRunId}`}
                className="h-full w-full cursor-pointer transition-all hover:opacity-80"
                style={{
                  backgroundColor: firstStatus?.color?.value || "#B1B2B3",
                  display: "block",
                }}
                aria-label={tCommon("labels.viewTestRunDetails")}
              />
            </TooltipTrigger>
            <TooltipContent
              side="top"
              className="border-0 px-3 py-2"
              data-status-surface
              style={{
                ...statusSurfaceVars(firstStatus?.color?.value || "#B1B2B3"),
                backgroundColor: firstStatus?.color?.value || "#B1B2B3",
                color: contrastingTextColor(
                  firstStatus?.color?.value || "#B1B2B3"
                ),
              }}
            >
              <div className="text-sm font-semibold">
                {firstStatus?.name || tCommon("labels.untested")}
              </div>
              <div className="text-xs opacity-90">
                {tCommon("labels.noResults")}
              </div>
            </TooltipContent>
          </Tooltip>
        </div>

        <div className="flex items-center gap-1 text-xs text-foreground">
          <HelpCircle className="h-4 w-4" />
          <span>{tCommon("labels.noResults")}</span>
        </div>
      </div>
    );
  }

  // Handle JUnit test run display
  if (isJUnitRun && summaryData.junitSummary) {
    // Failures of quarantined cases arrive as their own segment with a
    // fixed English name; show it in the viewer's language.
    const quarantinedLabel = tGlobal("triage.quarantine.label");
    const resultSegments = summaryData.junitSummary.resultSegments.map(
      (segment) =>
        segment.resultType === QUARANTINED_RESULT_TYPE
          ? { ...segment, statusName: quarantinedLabel }
          : segment
    );
    const totalItems = summaryData.totalCases;
    const totalTestCount = resultSegments.reduce(
      (sum, result) => sum + result.count,
      0
    );

    // Generate summary text from status counts
    const summaryText = summaryData.statusCounts
      .map(
        (status) =>
          `${status.count} ${
            status.resultType === QUARANTINED_RESULT_TYPE
              ? quarantinedLabel
              : isUnexecutedCount(status)
                ? unexecutedLabel
                : status.statusName
          }`
      )
      .join(", ");

    const totalElapsedDisplay =
      summaryData.totalElapsed > 0
        ? toHumanReadable(summaryData.totalElapsed, {
            isSeconds: true,
            locale,
          })
        : null;

    // Wall-clock window of the run (first result → last result) — with
    // parallel execution this is far shorter than the summed test time above.
    const wallClockSeconds = wallClockSecondsBetween(
      summaryData.firstResultAt,
      summaryData.lastResultAt
    );
    const runDurationDisplay =
      wallClockSeconds !== null && wallClockSeconds >= 1
        ? toHumanReadable(wallClockSeconds, {
            isSeconds: true,
            locale,
          })
        : null;

    const summaryTitle =
      [
        summaryText,
        runDurationDisplay
          ? `${tCommon("fields.runDuration")}: ${runDurationDisplay}`
          : null,
        totalElapsedDisplay
          ? `${tCommon("fields.totalElapsed")}: ${totalElapsedDisplay}`
          : null,
      ]
        .filter(Boolean)
        .join(" • ") || undefined;

    return (
      <div className={cn("flex w-full flex-col space-y-1", className)}>
        {/* Color bar for JUnit test results */}
        <div
          className="flex h-2.5 w-full overflow-x-auto overflow-y-hidden rounded-full bg-muted"
          data-status-bar
          data-testid="test-run-cases-status-bar"
        >
          {resultSegments.map((result, index) => {
            const testCount = result.count;
            const widthPercent =
              totalTestCount > 0
                ? (testCount / totalTestCount) * 100
                : 100 / Math.max(resultSegments.length, 1);
            const segmentStyle = {
              backgroundColor: result.statusColor,
              width: `${widthPercent}%`,
              minWidth: "4px",
            };
            const segmentClass = cn(
              "h-full cursor-default rounded-sm border-x-[0.5px] border-primary-foreground transition-all"
            );
            const testCountLabel = `${testCount} ${tCommon("plural.case", {
              count: testCount,
            })}`;

            return (
              <Tooltip key={`${result.id}-${index}`}>
                <TooltipTrigger asChild>
                  <div
                    className={segmentClass}
                    style={segmentStyle}
                    aria-label={testCountLabel}
                    tabIndex={0}
                  />
                </TooltipTrigger>
                <TooltipContent
                  className="border-0 px-3 py-2"
                  data-status-surface
                  style={{
                    ...statusSurfaceVars(result.statusColor),
                    backgroundColor: result.statusColor,
                    color: contrastingTextColor(result.statusColor),
                  }}
                >
                  <div className="flex items-center gap-1 text-sm font-semibold">
                    <div className="h-2 w-2 rounded-full bg-muted" />
                    {result.statusName}
                  </div>
                  <div className="mt-1 space-y-1 text-xs opacity-90">
                    <div className="flex items-center gap-1">
                      <ListChecks className="h-3 w-3" />
                      {testCountLabel}
                    </div>
                    <div className="flex items-center gap-1">
                      <HelpCircle className="h-3 w-3" />
                      {result.resultType}
                    </div>
                  </div>
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
        {/* Summary text below the bar */}
        <div className="flex items-center justify-between">
          <div
            className="me-2 grow truncate text-xs text-muted-foreground"
            title={summaryTitle}
          >
            <span className="shrink truncate">
              {`${tCommon("labels.total")}: ${totalItems} ${tCommon("plural.case", { count: totalItems })}`}
              {summaryText ? ` (${summaryText})` : ""}
            </span>
            {runDurationDisplay ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    className="ms-1 inline-flex min-w-0 shrink-[999] cursor-default items-center overflow-hidden whitespace-nowrap"
                    data-testid="run-duration-display"
                  >
                    {" • "}
                    <Timer className="ms-1 h-3 w-3" />
                    {runDurationDisplay}
                  </span>
                </TooltipTrigger>
                <TooltipContent>
                  <div>
                    {`${tCommon("fields.runDuration")}: ${runDurationDisplay}`}
                  </div>
                  <div className="text-xs opacity-80">
                    {tCommon("labels.runDurationHint")}
                  </div>
                </TooltipContent>
              </Tooltip>
            ) : null}
            {totalElapsedDisplay ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    className="ms-1 inline-flex min-w-0 shrink-[9999] cursor-default items-center overflow-hidden whitespace-nowrap"
                    data-testid="total-test-time-display"
                  >
                    {" • "}
                    <Clock className="ms-1 h-3 w-3" />
                    {totalElapsedDisplay}
                  </span>
                </TooltipTrigger>
                <TooltipContent>
                  <div>
                    {`${tCommon("fields.totalElapsed")}: ${totalElapsedDisplay}`}
                  </div>
                  <div className="text-xs opacity-80">
                    {tCommon("labels.totalElapsedHint")}
                  </div>
                </TooltipContent>
              </Tooltip>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {/* Display loading spinner when automated test run is still adding cases, otherwise show completion percentage */}
            {summaryData.workflowType === "IN_PROGRESS" ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    <span className="font-medium">
                      {tCommon("status.importing")}
                    </span>
                  </span>
                </TooltipTrigger>
                <TooltipContent>
                  {tCommon("status.addingTestCases")}
                </TooltipContent>
              </Tooltip>
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                    <CheckCircle2 className="h-3 w-3" />
                    <span className="font-medium">
                      {summaryData.completionRate.toFixed(0)}
                      {"%"}
                    </span>
                  </span>
                </TooltipTrigger>
                <TooltipContent>
                  {tCommon("fields.completionRate")}:{" "}
                  {summaryData.completionRate.toFixed(1)}
                  {"%"}
                </TooltipContent>
              </Tooltip>
            )}

            {/* Display comments count if any exist */}
            {summaryData.commentsCount > 0 && (
              <Link
                href={`/projects/runs/${projectId}/${testRunId}#comments`}
                className="flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex items-center gap-1">
                      <MessageSquare className="h-3 w-3" />
                      {summaryData.commentsCount}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>
                    {tCommon("plural.comment", {
                      count: summaryData.commentsCount,
                    })}
                  </TooltipContent>
                </Tooltip>
              </Link>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Handle regular test runs
  const totalItems = summaryData.totalCases;
  const segmentWidths = computeStatusBarSegmentWidths(
    sortedCaseDetails,
    summaryData.totalElapsed > 0
  );

  // Generate summary text from status counts (the Quarantined bucket from
  // failure triage carries a fixed English name; show it translated).
  const summaryText = summaryData.statusCounts
    .map(
      (status) =>
        `${status.count} ${
          status.resultType === QUARANTINED_RESULT_TYPE
            ? tGlobal("triage.quarantine.label")
            : isUnexecutedCount(status)
              ? unexecutedLabel
              : status.statusName
        }`
    )
    .join(", ");

  // Calculate total elapsed time text
  const totalElapsedText =
    summaryData.totalElapsed > 0
      ? toHumanReadable(summaryData.totalElapsed, {
          isSeconds: true,
          locale,
        })
      : "";

  // Calculate total estimate time text
  const totalEstimateText =
    summaryData.totalEstimate > 0
      ? toHumanReadable(summaryData.totalEstimate, {
          isSeconds: true,
          locale,
        })
      : "";

  return (
    <div className={cn("flex w-full flex-col space-y-1", className)}>
      {/* Color bar for individual test results */}
      <div
        className="flex h-2.5 w-full overflow-x-auto overflow-y-hidden rounded-full bg-muted"
        data-status-bar
        data-testid="test-run-cases-status-bar"
      >
        {sortedCaseDetails.map((item, index) => {
          // A quarantined case's failure (failure triage) is drawn as its
          // own bucket, matching the counts above.
          const color = item.quarantined
            ? QUARANTINED_COLOR
            : item.statusId !== null
              ? item.colorValue
              : (firstStatus?.color?.value ?? item.colorValue);
          const segmentStatusName = item.quarantined
            ? tGlobal("triage.quarantine.label")
            : item.statusId === null
              ? unexecutedLabel
              : item.statusName;

          const segmentWidth = segmentWidths[index];

          // Pending is nothing recorded yet, so its segment is left unfilled:
          // an outline with no status colour, which keeps it apart from a
          // recorded Untested of a similar grey.
          const isPendingSegment =
            !item.quarantined &&
            item.statusId === null &&
            !summaryData.isCompleted;

          // Use the item's testRunId if available (for multi-config), otherwise fall back to prop
          const itemTestRunId = item.testRunId || testRunId;

          return (
            <Tooltip key={`${item.id}-${index}`}>
              <TooltipTrigger asChild>
                <Link
                  href={`/projects/runs/${projectId}/${itemTestRunId}?selectedCase=${item.repositoryCaseId}`}
                  className={cn(
                    "h-full cursor-pointer rounded-sm border-x-[0.5px] border-primary-foreground transition-all hover:opacity-80",
                    isPendingSegment && PENDING_SEGMENT_CLASS
                  )}
                  style={{
                    ...(isPendingSegment ? {} : { backgroundColor: color }),
                    width: `${segmentWidth}%`,
                    minWidth: "4px",
                  }}
                  data-pending-segment={isPendingSegment ? "" : undefined}
                  aria-label={item.caseName || `Test case ${index + 1}`}
                />
              </TooltipTrigger>
              <TooltipContent
                className={
                  isPendingSegment ? "px-3 py-2" : "border-0 px-3 py-2"
                }
                {...(isPendingSegment
                  ? {}
                  : {
                      "data-status-surface": true,
                      style: {
                        ...statusSurfaceVars(color),
                        backgroundColor: color,
                        color: contrastingTextColor(color),
                      },
                    })}
              >
                <div className="flex items-center gap-1 text-sm font-semibold">
                  <div className="h-2 w-2 rounded-full bg-muted" />
                  {segmentStatusName || tCommon("labels.untested")}
                </div>
                <div className="mt-1 text-xs opacity-90">
                  <div className="flex items-center gap-1">
                    <ListChecks className="h-3 w-3" />
                    {item.caseName || `Test case ${index + 1}`}
                  </div>
                  {item.configurationName && (
                    <div className="mt-0.5 flex items-center gap-1">
                      <Combine className="h-3 w-3" />
                      <span>{item.configurationName}</span>
                    </div>
                  )}
                </div>
                {!item.isPending ? (
                  <div className="mt-1 text-xs opacity-90">
                    {item.executedAt && (
                      <div className="flex items-center gap-1">
                        <Calendar className="h-3 w-3" />
                        <DateFormatter
                          date={item.executedAt}
                          formatString={dateTimeFormat}
                          timezone={session?.user.preferences?.timezone}
                        />
                      </div>
                    )}

                    <div className="mt-0.5 flex items-center gap-1">
                      <User className="h-3 w-3" />
                      {item.executedByName || tCommon("labels.unknown")}
                    </div>

                    {item.elapsed && item.elapsed > 0 ? (
                      <div className="mt-0.5 flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {toHumanReadable(item.elapsed, {
                          isSeconds: true,
                          locale,
                        })}
                        {item.resultCount && item.resultCount > 1 && (
                          <span className="ms-1">
                            {`(${item.resultCount} ${tGlobal("common.results")})`}
                          </span>
                        )}
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div className="mt-1 text-xs opacity-90">
                    <div className="flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      {unexecutedLabel}
                    </div>
                    <div className="mt-1 flex items-center gap-1">
                      {item.estimate && item.estimate > 0 && (
                        <>
                          <CalendarClock className="h-3 w-3" />
                          <span>
                            {tCommon("labels.estimateFromCases", {
                              value: toHumanReadable(item.estimate, {
                                isSeconds: true,
                                locale,
                              }),
                            })}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>

      {/* Container for Summary Text and Issues */}
      <div className="flex items-center justify-between">
        {/* Summary text below the bar */}
        <div
          className="me-2 grow truncate text-xs text-muted-foreground"
          title={`${summaryText}${totalElapsedText ? ` • ${tCommon("fields.totalElapsed")}: ${totalElapsedText}` : ""}${totalEstimateText ? ` • ${tCommon("fields.totalEstimate")}: ${totalEstimateText}` : ""}`}
        >
          <span className="shrink truncate">
            {`${tCommon("labels.total")}: ${totalItems} ${tCommon("plural.case", { count: totalItems })}`}
            {summaryText ? ` (${summaryText})` : ""}
          </span>
          {totalElapsedText ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span
                  className="ms-1 inline-flex min-w-0 shrink-[999] cursor-default items-center overflow-hidden whitespace-nowrap"
                  data-testid="total-elapsed-display"
                >
                  {" • "}
                  <Clock className="ms-1 h-3 w-3" />
                  {`${totalElapsedText}`}
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {`${tCommon("fields.totalElapsed")}: ${totalElapsedText}`}
              </TooltipContent>
            </Tooltip>
          ) : (
            ""
          )}
          {totalEstimateText ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span
                  className="ms-1 inline-flex min-w-0 shrink-[9999] cursor-default items-center overflow-hidden whitespace-nowrap"
                  data-testid="total-estimate-display"
                >
                  {" • "}
                  <CalendarClock className="ms-1 h-3 w-3" />
                  {`${totalEstimateText}`}
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {tCommon("labels.estimateFromCases", {
                  value: totalEstimateText,
                })}
              </TooltipContent>
            </Tooltip>
          ) : (
            ""
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                role="button"
                tabIndex={0}
                onClick={() =>
                  setSortMode((m) => (m === "date" ? "status" : "date"))
                }
                onKeyDown={(e) =>
                  e.key === "Enter" &&
                  setSortMode((m) => (m === "date" ? "status" : "date"))
                }
                className="inline-flex cursor-pointer items-center text-muted-foreground transition-colors hover:text-foreground"
                aria-label={
                  sortMode === "date"
                    ? tCommon("labels.sortByStatus")
                    : tCommon("labels.sortByDate")
                }
                data-testid="sort-toggle"
              >
                <ArrowUpDown className="h-3 w-3" />
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {sortMode === "date"
                ? tCommon("labels.sortByStatus")
                : tCommon("labels.sortByDate")}
            </TooltipContent>
          </Tooltip>
          {/* Display completion percentage */}
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                <CheckCircle2 className="h-3 w-3" />
                <span className="font-medium">
                  {summaryData.completionRate.toFixed(0)}
                  {"%"}
                </span>
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {tCommon("fields.completionRate")}:{" "}
              {summaryData.completionRate.toFixed(1)}
              {"%"}
            </TooltipContent>
          </Tooltip>

          {/* Display comments count if any exist */}
          {summaryData.commentsCount > 0 && (
            <Link
              href={`/projects/runs/${projectId}/${testRunId}#comments`}
              className="flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex items-center gap-1">
                    <MessageSquare className="h-3 w-3" />
                    {summaryData.commentsCount}
                  </span>
                </TooltipTrigger>
                <TooltipContent>
                  {tCommon("plural.comment", {
                    count: summaryData.commentsCount,
                  })}
                </TooltipContent>
              </Tooltip>
            </Link>
          )}

          {/* Display aggregated issues list if any exist */}
          {summaryData.issues && summaryData.issues.length > 0 && (
            <div className="mt-1">
              <IssuesListDisplay issues={summaryData.issues} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default TestRunCasesSummary;
