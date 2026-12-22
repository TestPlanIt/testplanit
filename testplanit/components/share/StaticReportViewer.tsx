"use client";

import { ReportRenderer } from "@/components/reports/ReportRenderer";
import { buildSharedReportSearchParamsWithState } from "@/components/reports/reportShareParams";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ExpandedState,
  VisibilityState,
} from "@/components/tables/tableFeatures";
import { AlertCircle, BarChart3, ExternalLink } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";
import { FrozenReportBanner } from "./FrozenReportBanner";
import {
  resetSharedReportLoading,
  SharedReportLoading,
} from "./SharedReportLoading";
import { useReportCsvExport } from "~/hooks/useReportCsvExport";
import { localizeResultFieldMetricOption } from "~/utils/resultFieldMetrics";
import { Link } from "~/lib/navigation";
import { sortSharedReportRows } from "~/lib/reports/sortSharedReportRows";
import { useRelativeDateRangeLabel } from "~/hooks/useRelativeDateRangeLabel";
import {
  parseRelativeDateRange,
  resolveRequestDateRange,
} from "~/lib/reports/dateRangePresets";
import { formatDateRange } from "~/utils/dateFormat";
import { getBaseReportType } from "~/utils/reportCsvUtils";
import { apiFetch, withBasePath } from "~/lib/basePath";

interface StaticReportViewerProps {
  shareData: any;
  shareMode: string;
  isAuthenticatedUser?: boolean;
}

export function StaticReportViewer({
  shareData,
  shareMode: _shareMode,
  isAuthenticatedUser = false,
}: StaticReportViewerProps) {
  const [isLoading, setIsLoading] = useState(true);
  const [reportData, setReportData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);

  // UI state for ReportRenderer
  const [sortConfig, setSortConfig] = useState<{
    column: string;
    direction: "asc" | "desc";
  } | null>(null);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  // Issue test coverage is always grouped by issue: its Test Results and Pass
  // Rate columns have a value only on the issue rows.
  const [grouping, setGrouping] = useState<string[]>(() =>
    getBaseReportType(shareData.entityConfig?.reportType ?? "") ===
    "issue-test-coverage"
      ? ["issueId"]
      : []
  );
  const [expanded, setExpanded] = useState<ExpandedState>({});

  const t = useTranslations("reports.sharedReport");
  const tGlobal = useTranslations();
  const locale = useLocale();

  // Extract config from shareData
  const config = shareData.entityConfig;
  // A saved report keeps its project inside the config.
  const projectId: number | undefined =
    shareData.projectId ?? config?.projectId ?? undefined;
  const isFrozen = !!(reportData?.frozen ?? shareData.frozen);
  const relativeLabel = useRelativeDateRangeLabel();
  const relativeRange = parseRelativeDateRange(config);
  const dateRange =
    relativeRange && !isFrozen
      ? resolveRequestDateRange(config)
      : { startDate: config?.startDate, endDate: config?.endDate };

  // Full report URL for the "View in Full App" button. Resolved once the
  // builder selection is saved server-side, so a shared report with a large
  // filter list opens in the builder through a short URL. Only a signed-in
  // viewer of a live report sees the button, and only they may save it.
  const [fullReportUrl, setFullReportUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!projectId || !config || !isAuthenticatedUser || isFrozen) {
      setFullReportUrl(null);
      return;
    }
    let cancelled = false;
    void buildSharedReportSearchParamsWithState(config, projectId).then(
      (params) => {
        if (cancelled) return;
        setFullReportUrl(`/projects/reports/${projectId}?${params.toString()}`);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [projectId, config, isAuthenticatedUser, isFrozen]);

  // Client-side sorting only — the whole shared result set is in memory and the
  // table virtualizes it (no paging).
  const sortedResults = useMemo(
    () =>
      sortSharedReportRows(
        reportData?.results ?? [],
        sortConfig,
        reportData?.metrics ?? [],
        locale
      ),
    [reportData?.results, reportData?.metrics, sortConfig, locale]
  );

  // Handle sort changes
  const handleSortChange = useCallback((columnId: string) => {
    setSortConfig((prev) => ({
      column: columnId,
      direction:
        prev?.column === columnId && prev.direction === "asc" ? "desc" : "asc",
    }));
  }, []);

  // Explicit-direction sort from the header column menu; `null` (Remove sort)
  // restores the default order.
  const handleSortColumn = useCallback(
    (column: string, direction: "asc" | "desc" | null) => {
      if (direction === null) {
        setSortConfig(null);
      } else {
        setSortConfig({ column, direction });
      }
    },
    []
  );

  // A result field's metric arrives with its English label; show it in the
  // viewer's language and keep the English one for reading the rows.
  const displayMetrics = useMemo(
    () =>
      (reportData?.metrics ?? []).map((metric: any) =>
        localizeResultFieldMetricOption(metric, tGlobal)
      ),
    [reportData?.metrics, tGlobal]
  );

  // CSV export — the shared payload holds the full result set in memory.
  const { isExporting: isExportingCsv, exportCsv } = useReportCsvExport();
  const handleExportCsv = useCallback(() => {
    void exportCsv({
      reportType: config?.reportType ?? "report",
      isCrossProject: config?.mode === "cross-project",
      getRows: () => reportData?.results ?? [],
      dimensions: reportData?.dimensions ?? [],
      metrics: displayMetrics,
      projects: reportData?.projects ?? [],
      dateGrouping: reportData?.dateGrouping || config?.dateGrouping,
      projectId,
    });
  }, [exportCsv, config, reportData, displayMetrics, projectId]);

  const fetchReportData = useCallback(async () => {
    if (
      shareData.entityType !== "REPORT" &&
      shareData.entityType !== "SAVED_REPORT"
    ) {
      setError(t("errors.onlyReportSharing"));
      setIsLoading(false);
      return;
    }

    try {
      if (!config) {
        throw new Error(t("errors.failedToLoad"));
      }

      // Get the verified token from sessionStorage (for password-protected shares)
      const shareKey = window.location.pathname.split("/share/")[1];
      const tokenKey = `share_token_${shareKey}`;
      const stored = sessionStorage.getItem(tokenKey);
      let token = null;

      if (stored) {
        try {
          const parsed = JSON.parse(stored);
          token = parsed.token;
        } catch {
          // Invalid token, ignore
        }
      }

      // Call the share report API to fetch data
      const url = new URL(
        withBasePath(`/api/share/${shareKey}/report`),
        window.location.origin
      );
      if (token) {
        url.searchParams.set("token", token);
      }

      const response = await apiFetch(url.toString());

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || t("errors.failedToLoad"));
      }

      const data = await response.json();
      setReportData(data);
    } catch (error) {
      console.error("Error fetching report data:", error);
      setError(
        error instanceof Error ? error.message : t("errors.failedToLoad")
      );
    } finally {
      setIsLoading(false);
    }
  }, [shareData, t, config]);

  useEffect(() => {
    void fetchReportData();
  }, [fetchReportData]);

  // The report (or its error) is on screen; the next load times its spinner
  // delay from scratch.
  useEffect(() => {
    if (!isLoading) resetSharedReportLoading();
  }, [isLoading]);

  if (isLoading) {
    return <SharedReportLoading />;
  }

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <Alert variant="destructive" className="max-w-md">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      </div>
    );
  }

  if (!reportData) {
    return null;
  }

  return (
    <div data-testid="shared-report-viewer" className="min-h-screen">
      {/* Header */}
      <div className="border-b bg-background/95 backdrop-blur supports-backdrop-filter:bg-background/60">
        <div className="container mx-auto px-4 py-6">
          <div className="flex items-start justify-between gap-4">
            <div className="flex-1">
              <div className="mb-2 flex items-center gap-2">
                <BarChart3 className="h-5 w-5 text-muted-foreground" />
                <Badge variant="outline">
                  {shareData.entityType === "SAVED_REPORT"
                    ? "REPORT"
                    : shareData.entityType}
                </Badge>
              </div>
              <h1
                data-testid="shared-report-title"
                className="mb-1 text-2xl font-bold"
              >
                {shareData.title || t("defaultTitle")}
              </h1>
              {shareData.description && (
                <p className="text-sm text-muted-foreground">
                  {shareData.description}
                </p>
              )}
            </div>
            {/* The full app runs the report live; a frozen report stays put. */}
            {isAuthenticatedUser && fullReportUrl && !isFrozen && (
              <div>
                <Link href={fullReportUrl}>
                  <Button variant="outline" size="sm">
                    <ExternalLink className="h-4 w-4" />
                    {t("viewInFullApp")}
                  </Button>
                </Link>
              </div>
            )}
          </div>

          {/* Project info */}
          {shareData.projectName && (
            <div className="mt-4 flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">{t("fromProject")}</span>
              <span className="font-medium">{shareData.projectName}</span>
            </div>
          )}

          {/* Date range if applicable. A relative range names itself and,
              on a live share, resolves on today's calendar; a frozen share
              keeps the dates it was captured on. */}
          {dateRange.startDate && dateRange.endDate && (
            <div
              className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
              data-testid="shared-report-date-range"
            >
              {relativeRange ? (
                <>
                  <span className="font-medium text-foreground">
                    {relativeLabel(relativeRange)}
                  </span>
                  <span aria-hidden="true">{"·"}</span>
                  <span>
                    {isFrozen ? t("reportedRange") : t("currentlyReporting")}
                  </span>
                </>
              ) : (
                <span>{t("dateRange")}</span>
              )}
              <span>
                {formatDateRange(dateRange.startDate, dateRange.endDate, {
                  locale,
                  // A relative range's days are the saver's calendar days.
                  timeZone: relativeRange ? config?.dateRangeTimezone : null,
                })}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Report content */}
      <div className="container mx-auto px-4 py-6">
        {reportData.frozen && (
          <div className="mb-4">
            <FrozenReportBanner frozen={reportData.frozen} />
          </div>
        )}
        <ReportRenderer
          results={sortedResults}
          chartData={reportData.chartData || reportData.results}
          chartSummary={reportData.chartSummary}
          showChartTotals={config.includeTotals === true}
          reportType={config.reportType}
          dimensions={reportData.dimensions || []}
          metrics={displayMetrics}
          projectId={projectId}
          mode={config.mode}
          projects={reportData.projects || []}
          consecutiveRuns={
            reportData.consecutiveRuns || config.consecutiveRuns || 5
          }
          staleDaysThreshold={config.staleDaysThreshold}
          minExecutionsForRate={config.minExecutionsForRate}
          lookbackDays={config.lookbackDays}
          dateGrouping={reportData.dateGrouping || config.dateGrouping}
          totalFlakyTests={reportData.totalFlakyTests}
          matrixAxes={reportData.matrixAxes}
          automationCandidatesSnapshot={reportData.automationCandidatesSnapshot}
          resultsTrend={
            reportData.periods && reportData.settings
              ? {
                  periods: reportData.periods,
                  projects: reportData.projects || [],
                  settings: reportData.settings,
                }
              : undefined
          }
          loadedCount={sortedResults.length}
          totalCount={
            reportData.pagination?.totalCount || reportData.results?.length || 0
          }
          hasMore={false}
          isLoading={false}
          onExportCsv={handleExportCsv}
          isExportingCsv={isExportingCsv}
          sortConfig={sortConfig}
          onSortChange={handleSortChange}
          onSortColumn={handleSortColumn}
          columnVisibility={columnVisibility}
          onColumnVisibilityChange={setColumnVisibility}
          grouping={grouping}
          onGroupingChange={setGrouping}
          expanded={expanded}
          onExpandedChange={setExpanded}
          readOnly={true}
        />
        <p className="mt-6 text-center text-sm text-muted-foreground">
          {t("readOnlyNotice")}
        </p>
      </div>
    </div>
  );
}
