import { IssuePriorityDisplay } from "@/components/IssuePriorityDisplay";
import { IssueStatusDisplay } from "@/components/IssueStatusDisplay";
import { CaseDisplay } from "@/components/tables/CaseDisplay";
import { IssuesDisplay } from "@/components/tables/IssuesDisplay";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { RepositoryCaseSource } from "~/zenstack/models";
import {
  ColumnDef,
  createColumnHelper,
} from "@/components/tables/tableFeatures";
import { format, formatDistanceToNow } from "date-fns";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { cn } from "~/utils";

// Flat row structure for grouping
interface IssueTestCoverageRow {
  id: number;

  // Issue dimension
  issueId: number;
  issueName: string;
  issueTitle: string;
  issueStatus: string | null;
  issueExternalStatus: string | null;
  issuePriority: string | null;
  issueTypeName: string | null;
  issueTypeIconUrl: string | null;
  issueData: any;
  externalId: string | null;
  externalKey: string | null;
  externalUrl: string | null;
  lastSyncedAt: string | null;
  integrationId: number | null;
  integrationProvider: string | null;

  // Test case dimension
  testCaseId: number;
  testCaseName: string;
  testCaseSource: string;
  testCaseHasParameters: boolean;
  testCaseAutomated: boolean;

  // Test case metrics
  lastStatusId: number | null;
  lastStatusName: string | null;
  lastStatusColor: string | null;
  lastStatusIsSuccess: boolean | null;
  lastStatusIsFailure: boolean | null;
  lastExecutedAt: string | null;

  // Issue-level summary
  linkedTestCases: number;
  passedTestCases: number;
  failedTestCases: number;
  untestedTestCases: number;
  passRate: number;

  project?: {
    id: number;
    name?: string;
  };
}

export function useIssueTestCoverageSummaryColumns(
  projectId?: number | string,
  dimensions?: string[],
  isCrossProject?: boolean
): ColumnDef<IssueTestCoverageRow, any>[] {
  const t = useTranslations();
  const tCommon = useTranslations("common");

  return useMemo(() => {
    const columnHelper = createColumnHelper<IssueTestCoverageRow>();
    const columns: ColumnDef<IssueTestCoverageRow, any>[] = [];

    // Add project column first if "project" is in dimensions or if it's cross-project
    if (dimensions?.includes("project") || (isCrossProject && !projectId)) {
      columns.push(
        columnHelper.accessor(
          (row) => {
            const project = row.project;
            if (!project) return null;
            return project.id ?? project.name ?? null;
          },
          {
            id: "project",
            enableGrouping: false,
            header: () => <span>{tCommon("fields.project")}</span>,
            cell: (info) => {
              const projectData = info.row.original.project;
              return (
                <span className="font-medium">
                  {projectData?.name || tCommon("labels.unknown")}
                </span>
              );
            },
            // Without these, the table sums the numeric project ids of the
            // grouped rows and prints the total.
            aggregationFn: "unique",
            aggregatedCell: (info) => {
              const projectData = info.row.subRows[0]?.original.project;
              return (
                <span className="font-medium">
                  {projectData?.name || tCommon("labels.unknown")}
                </span>
              );
            },
            enableSorting: true,
            sortFn: (rowA, rowB) => {
              const aVal = rowA.original.project;
              const bVal = rowB.original.project;
              const aStr = aVal?.name || String(aVal || "");
              const bStr = bVal?.name || String(bVal || "");
              return aStr.localeCompare(bStr);
            },
            size: 200,
            minSize: 150,
            maxSize: 400,
          }
        )
      );
    }

    // Column: Issue (dimension for grouping)
    columns.push(
      columnHelper.accessor("issueId", {
        id: "issueId",
        enableHiding: false,
        enableGrouping: true, // Enable grouping by issue
        header: () => <span>{t("reports.ui.issueTestCoverage.issue")}</span>,
        cell: ({ row, column }) => {
          const original = row.original;
          const parentProjectId = original.project?.id || projectId;

          return (
            <div
              data-row-id={original.issueId}
              style={{ maxWidth: column.getSize() }}
              className="overflow-hidden"
            >
              <IssuesDisplay
                id={original.issueId}
                name={original.issueName}
                externalId={original.externalId}
                externalUrl={original.externalUrl}
                title={original.issueTitle}
                status={original.issueExternalStatus}
                size="small"
                projectIds={parentProjectId ? [Number(parentProjectId)] : []}
                data={original.issueData}
                integrationProvider={original.integrationProvider ?? undefined}
                integrationId={original.integrationId ?? undefined}
                issueTypeName={original.issueTypeName}
                issueTypeIconUrl={original.issueTypeIconUrl}
              />
            </div>
          );
        },
        aggregationFn: "unique",
        aggregatedCell: ({ row, column }) => {
          // When grouped, show the issue info with count
          const firstRow = row.subRows[0]?.original;
          if (!firstRow) return null;

          const parentProjectId = firstRow.project?.id || projectId;

          return (
            <div
              data-row-id={firstRow.issueId}
              style={{ maxWidth: column.getSize() }}
              className="overflow-hidden"
            >
              <IssuesDisplay
                id={firstRow.issueId}
                name={firstRow.issueName}
                externalId={firstRow.externalId}
                externalUrl={firstRow.externalUrl}
                title={firstRow.issueTitle}
                status={firstRow.issueExternalStatus}
                size="small"
                projectIds={parentProjectId ? [Number(parentProjectId)] : []}
                data={firstRow.issueData}
                integrationProvider={firstRow.integrationProvider ?? undefined}
                integrationId={firstRow.integrationId ?? undefined}
                issueTypeName={firstRow.issueTypeName}
                issueTypeIconUrl={firstRow.issueTypeIconUrl}
              />
            </div>
          );
        },
        enableSorting: true,
        size: 350,
        minSize: 200,
        maxSize: 600,
      })
    );

    // Column: Test Case (dimension for grouping)
    columns.push(
      columnHelper.accessor("testCaseId", {
        id: "testCaseId",
        enableHiding: false,
        enableGrouping: true, // Enable grouping by test case
        header: () => <span>{t("reports.ui.issueTestCoverage.testCase")}</span>,
        cell: (info) => {
          const row = info.row.original;
          const parentProjectId = row.project?.id || projectId;

          return (
            <CaseDisplay
              id={row.testCaseId}
              name={row.testCaseName}
              source={row.testCaseSource as RepositoryCaseSource}
              hasParameters={row.testCaseHasParameters}
              automated={row.testCaseAutomated}
              link={
                parentProjectId
                  ? `/projects/repository/${parentProjectId}/${row.testCaseId}`
                  : undefined
              }
              size="small"
              maxLines={2}
            />
          );
        },
        aggregationFn: "count",
        aggregatedCell: (info) => {
          // When grouped by issue, show test case count
          const count = info.row.subRows.length;
          return (
            <span className="text-sm text-muted-foreground">
              {count} {t("reports.ui.issueTestCoverage.testCases", { count })}
            </span>
          );
        },
        enableSorting: true,
        sortFn: (rowA, rowB, _columnId) => {
          // When grouped, rows have subRows - sort by the count of subRows (which equals linkedTestCases)
          const hasSubRowsA = rowA.subRows && rowA.subRows.length > 0;
          const hasSubRowsB = rowB.subRows && rowB.subRows.length > 0;

          if (hasSubRowsA || hasSubRowsB) {
            const aVal = hasSubRowsA ? rowA.subRows.length : 0;
            const bVal = hasSubRowsB ? rowB.subRows.length : 0;
            return aVal - bVal;
          }

          // When not grouped, sort by test case name
          const aName = rowA.original.testCaseName || "";
          const bName = rowB.original.testCaseName || "";
          return aName.localeCompare(bName);
        },
        size: 250,
        minSize: 150,
        maxSize: 600,
      })
    );

    // Column: Issue Status
    columns.push(
      columnHelper.accessor("issueStatus", {
        id: "issueStatus",
        enableHiding: false,
        enableGrouping: false,
        header: () => <span>{tCommon("actions.status")}</span>,
        cell: (info) => {
          return <IssueStatusDisplay status={info.row.original.issueStatus} />;
        },
        aggregatedCell: (info) => {
          const firstRow = info.row.subRows[0]?.original;
          return <IssueStatusDisplay status={firstRow?.issueStatus} />;
        },
        enableSorting: true,
        size: 120,
        minSize: 100,
      })
    );

    // Column: Issue Priority
    columns.push(
      columnHelper.accessor("issuePriority", {
        id: "issuePriority",
        enableHiding: false,
        enableGrouping: false,
        header: () => <span>{tCommon("fields.priority")}</span>,
        cell: (info) => {
          return (
            <IssuePriorityDisplay priority={info.row.original.issuePriority} />
          );
        },
        aggregatedCell: (info) => {
          const firstRow = info.row.subRows[0]?.original;
          return <IssuePriorityDisplay priority={firstRow?.issuePriority} />;
        },
        enableSorting: true,
        size: 140,
        minSize: 100,
      })
    );

    // Column: Last Test Status (for individual test cases)
    columns.push(
      columnHelper.accessor("lastStatusName", {
        id: "lastStatusName",
        enableHiding: false,
        enableGrouping: false,
        header: () => (
          <span>{t("reports.ui.issueTestCoverage.lastStatus")}</span>
        ),
        cell: (info) => {
          const row = info.row.original;
          const statusName = row.lastStatusName;
          const statusColor = row.lastStatusColor;

          if (!statusName) {
            return (
              <span className="text-sm text-muted-foreground italic">
                {t("reports.ui.issueTestCoverage.notTested")}
              </span>
            );
          }

          return (
            <div className="flex items-center gap-2">
              <div
                className="h-3 w-3 rounded-full"
                style={{ backgroundColor: statusColor || "#6b7280" }}
              />
              <span className="text-sm">{statusName}</span>
            </div>
          );
        },
        // The table uses aggregatedCell only on a column with an aggregation
        // function, and infers none for text: without one, the issue row
        // shows its first test case's value.
        aggregationFn: "unique",
        aggregatedCell: () => null, // Don't show for grouped rows
        enableSorting: true,
        size: 140,
        minSize: 100,
      })
    );

    // Column: Last Executed (for individual test cases)
    columns.push(
      columnHelper.accessor("lastExecutedAt", {
        id: "lastExecutedAt",
        enableHiding: false,
        enableGrouping: false,
        header: () => (
          <span>{t("reports.ui.issueTestCoverage.lastExecuted")}</span>
        ),
        cell: (info) => {
          const lastExecuted = info.row.original.lastExecutedAt;

          if (!lastExecuted) {
            return (
              <span className="text-sm text-muted-foreground italic">
                {tCommon("never")}
              </span>
            );
          }

          const date = new Date(lastExecuted);
          return (
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="cursor-default text-sm">
                    {formatDistanceToNow(date, { addSuffix: true })}
                  </span>
                </TooltipTrigger>
                <TooltipContent>
                  <span>{format(date, "PPp")}</span>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          );
        },
        // The table uses aggregatedCell only on a column with an aggregation
        // function, and infers none for text: without one, the issue row
        // shows its first test case's value.
        aggregationFn: "unique",
        aggregatedCell: () => null, // Don't show for grouped rows
        enableSorting: true,
        size: 160,
        minSize: 120,
      })
    );

    // Column: Test Results Summary (aggregated metric)
    columns.push(
      columnHelper.accessor("passedTestCases", {
        id: "testResults",
        enableHiding: false,
        enableGrouping: false,
        header: () => (
          <span>{t("reports.ui.issueTestCoverage.testResults")}</span>
        ),
        cell: () => null, // Only show for grouped rows
        aggregatedCell: (info) => {
          const firstRow = info.row.subRows[0]?.original;
          if (!firstRow) return null;

          return (
            <div className="flex items-center gap-2 text-sm">
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="cursor-default font-mono text-success">
                      {firstRow.passedTestCases}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>
                    {t("reports.ui.issueTestCoverage.passed")}
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
              <span className="text-muted-foreground">/</span>
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="cursor-default font-mono text-destructive">
                      {firstRow.failedTestCases}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>
                    {t("reports.ui.issueTestCoverage.failed")}
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
              <span className="text-muted-foreground">/</span>
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="cursor-default font-mono text-muted-foreground">
                      {firstRow.untestedTestCases}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>{tCommon("labels.untested")}</TooltipContent>
                </Tooltip>
              </TooltipProvider>
            </div>
          );
        },
        // No row property backs this column (leaf cells render null, the
        // breakdown only appears on grouped rows), so a sort on it was a
        // silent no-op — the menu item promised an order it never applied.
        enableSorting: false,
        size: 120,
        minSize: 100,
      })
    );

    // Column: Pass Rate (aggregated metric)
    columns.push(
      columnHelper.accessor("passRate", {
        id: "passRate",
        enableHiding: false,
        enableGrouping: false,
        header: () => <span>{tCommon("fields.passRate")}</span>,
        cell: () => null, // Only show for grouped rows
        aggregatedCell: (info) => {
          const firstRow = info.row.subRows[0]?.original;
          if (!firstRow) return null;

          const rate = firstRow.passRate;
          const testedCount =
            firstRow.passedTestCases + firstRow.failedTestCases;

          if (testedCount === 0) {
            return <span className="text-muted-foreground">-</span>;
          }

          const getPassRateColor = (r: number) => {
            if (r >= 90) return "text-success";
            if (r >= 70) return "text-yellow-700 dark:text-yellow-400";
            if (r >= 50) return "text-orange-600 dark:text-orange-400";
            return "text-destructive";
          };

          return (
            <span
              className={cn("font-mono font-semibold", getPassRateColor(rate))}
            >
              {rate}
              {"%"}
            </span>
          );
        },
        enableSorting: true,
        size: 100,
        minSize: 80,
      })
    );

    return columns;
  }, [t, tCommon, projectId, dimensions, isCrossProject]);
}
