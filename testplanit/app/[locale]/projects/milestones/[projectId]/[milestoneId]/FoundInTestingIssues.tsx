"use client";

import { IssueStatusDisplay } from "@/components/IssueStatusDisplay";
import { IssueDescription } from "@/components/issues/IssueDescription";
import { IssueLabelFilter } from "@/components/issues/IssueLabelFilter";
import {
  IssueLabelColorsContext,
  IssueLabelsDisplay,
} from "@/components/issues/IssueLabelsDisplay";
import {
  DEFAULT_ISSUE_LABEL_MATCH,
  distinctIssueLabels,
  issueLabelColorsAcross,
  issueLabelColorsOf,
  issueLabelsOf,
  matchesIssueLabels,
  type IssueLabelMatch,
} from "~/lib/issues/issueLabels";
import { issueDescriptionText } from "~/utils/issueDescription";
import { IssuesDisplay } from "@/components/tables/IssuesDisplay";
import { DataTable } from "@/components/tables/DataTable";
import { Badge } from "@/components/ui/badge";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";
import type {
  ColumnDef,
  VisibilityState,
} from "@/components/tables/tableFeatures";
import { Bug, ChevronDown, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import type { MilestoneIssue } from "~/lib/services/milestoneSummary";
import { useMilestoneSummary } from "~/hooks/useMilestoneSummary";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import {
  COMPLETED_CARD_PINNED_HEADER_STYLE,
  COMPLETED_CARD_PINNED_STYLE,
} from "./MemberIssuesColumns";

const FOUND_IN_TESTING_COLLAPSED_KEY = "tpi.milestone.foundInTesting.collapsed";

interface FoundInTestingIssuesProps {
  milestoneId: number;
  // Member ("in scope") issueIds reported up by the sibling section — used
  // to compute the "In scope" cross-badge on overlapping rows.
  memberIssueIds: number[];
}

/**
 * "Found in testing" accordion section of the Issues card (D-16 vocabulary):
 * a read-only, descendant-inclusive rollup of issues linked to test runs,
 * sessions, and session results within this milestone's tree. Reuses the
 * SAME summary query MilestoneSummary fetches (`["milestoneSummary",
 * milestoneId]`) — no duplicate request. Distinct from the sibling
 * "In scope" section (MemberIssuesTable), which is this-milestone-only
 * `MilestoneIssue` links (D-15).
 */
export function FoundInTestingIssues({
  milestoneId,
  memberIssueIds,
}: FoundInTestingIssuesProps) {
  const t = useTranslations("milestones.members");
  const tMilestones = useTranslations("milestones");
  const tCommon = useTranslations("common");

  const { data: summaryData, isLoading } = useMilestoneSummary(milestoneId);
  const issues: MilestoneIssue[] = useMemo(
    () => summaryData?.issues ?? [],
    [summaryData]
  );

  // Completed milestones render in a tinted card; pinned columns must match it.
  const { data: milestoneRow } = useClientQueries(
    schema
  ).milestones.useFindFirst({
    where: { id: milestoneId },
    select: { isCompleted: true },
  });

  const memberIssueIdSet = useMemo(
    () => new Set(memberIssueIds),
    [memberIssueIds]
  );

  // Same table chrome as the sibling "In scope" section (MemberIssuesTable)
  // — read-only columns, local sort, no selection/actions.
  const [sortConfig, setSortConfig] = useState<{
    column: string;
    direction: "asc" | "desc";
  }>({ column: "key", direction: "asc" });
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const handleSortChange = (column: string) => {
    setSortConfig((prev) => ({
      column,
      direction:
        prev.column === column && prev.direction === "asc" ? "desc" : "asc",
    }));
  };

  // Explicit-direction sort from the header column menu; `null` (Remove sort)
  // restores the default order.
  const handleSortColumn = (
    column: string,
    direction: "asc" | "desc" | null
  ) => {
    if (direction === null) {
      setSortConfig({ column: "key", direction: "asc" });
    } else {
      setSortConfig({ column, direction });
    }
  };

  const [labelFilter, setLabelFilter] = useState<string[]>([]);
  const [labelMatch, setLabelMatch] = useState<IssueLabelMatch>(
    DEFAULT_ISSUE_LABEL_MATCH
  );
  const labelOptions = useMemo(
    () => distinctIssueLabels(issues.map((issue) => issue.data)),
    [issues]
  );

  const hasLabels = labelOptions.length > 0;
  const labelColors = useMemo(
    () => issueLabelColorsAcross(issues.map((issue) => issue.data)),
    [issues]
  );
  const effectiveColumnVisibility = useMemo<VisibilityState>(
    () => ({ labels: hasLabels, ...columnVisibility }),
    [hasLabels, columnVisibility]
  );

  const sortedIssues = useMemo(() => {
    const rows = issues.filter((issue) =>
      matchesIssueLabels(issue.data, labelFilter, labelMatch)
    );
    const dir = sortConfig.direction === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      if (sortConfig.column === "inScope") {
        const av = memberIssueIdSet.has(a.id) ? 1 : 0;
        const bv = memberIssueIdSet.has(b.id) ? 1 : 0;
        return (av - bv) * dir;
      }
      const av =
        sortConfig.column === "status"
          ? (a.externalStatus ?? "")
          : (a.name ?? "");
      const bv =
        sortConfig.column === "status"
          ? (b.externalStatus ?? "")
          : (b.name ?? "");
      return av.localeCompare(bv) * dir;
    });
    return rows;
  }, [issues, sortConfig, memberIssueIdSet, labelFilter, labelMatch]);

  const columns = useMemo<ColumnDef<MilestoneIssue>[]>(
    () => [
      {
        id: "key",
        accessorFn: (row) => row.name ?? "",
        header: tCommon("name"),
        enableSorting: true,
        enableResizing: true,
        enableHiding: false,
        meta: { isPinned: "left" },
        size: 300,
        minSize: 150,
        maxSize: 600,
        cell: ({ row, column }) => {
          const issue = row.original;
          return (
            <div
              style={{ maxWidth: column.getSize() }}
              className="overflow-hidden"
            >
              <IssuesDisplay
                id={issue.id}
                name={issue.name}
                externalId={issue.externalId}
                externalUrl={issue.externalUrl}
                title={issue.title}
                status={issue.externalStatus}
                lastSyncedAt={issue.lastSyncedAt}
                projectIds={issue.projectIds}
                size="small"
                data={issue.data}
                integrationProvider={
                  issue.integration?.provider ||
                  (issue.integrationId ? "JIRA" : undefined)
                }
                integrationId={issue.integrationId || issue.integration?.id}
                issueTypeName={issue.issueTypeName}
                issueTypeIconUrl={issue.issueTypeIconUrl}
              />
            </div>
          );
        },
      },
      {
        id: "description",
        accessorFn: (row) =>
          issueDescriptionText(row.description, row.integration?.provider),
        header: tCommon("fields.description"),
        enableSorting: false,
        enableResizing: true,
        size: 300,
        minSize: 150,
        maxSize: 600,
        cell: ({ row, column }) => {
          const description = row.original.description;
          const provider = row.original.integration?.provider;
          const plainText = issueDescriptionText(description, provider);

          if (!plainText)
            return <span className="text-muted-foreground">-</span>;

          return (
            <Popover>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className="-mx-1 block w-full cursor-pointer rounded px-1 py-0.5 text-start text-sm transition-colors hover:bg-accent/50"
                  style={{ maxWidth: column.getSize() }}
                  title={plainText}
                >
                  <span className="line-clamp-2 text-ellipsis">
                    {plainText}
                  </span>
                </button>
              </PopoverTrigger>
              <PopoverContent className="max-h-[400px] w-[500px] overflow-auto">
                <div className="space-y-2">
                  <h4 className="text-sm font-semibold">
                    {tCommon("fields.description")}
                  </h4>
                  <IssueDescription
                    description={description}
                    provider={provider}
                    className="text-sm"
                  />
                </div>
              </PopoverContent>
            </Popover>
          );
        },
      },
      {
        id: "status",
        accessorFn: (row) => row.externalStatus ?? "",
        header: tCommon("actions.status"),
        enableSorting: true,
        enableResizing: true,
        size: 120,
        minSize: 80,
        maxSize: 200,
        cell: ({ row }) => (
          <IssueStatusDisplay
            status={row.original.externalStatus ?? null}
            className="capitalize"
          />
        ),
      },
      {
        id: "labels",
        accessorFn: (row) => issueLabelsOf(row.data).join(", "),
        header: tCommon("fields.labels"),
        enableSorting: false,
        enableResizing: true,
        size: 240,
        minSize: 100,
        maxSize: 500,
        cell: ({ row }) => (
          <IssueLabelsDisplay
            labels={issueLabelsOf(row.original.data)}
            colors={issueLabelColorsOf(row.original.data)}
          />
        ),
      },
      {
        id: "inScope",
        accessorFn: (row) => (memberIssueIdSet.has(row.id) ? 1 : 0),
        header: t("inScopeCrossBadge"),
        enableSorting: true,
        enableResizing: true,
        size: 100,
        minSize: 80,
        maxSize: 160,
        cell: ({ row }) =>
          memberIssueIdSet.has(row.original.id) ? (
            <Badge
              variant="outline"
              className="text-muted-foreground"
              data-testid="found-in-testing-in-scope-badge"
            >
              {t("inScopeCrossBadge")}
            </Badge>
          ) : (
            <span className="text-muted-foreground">-</span>
          ),
      },
    ],
    [t, tCommon, memberIssueIdSet]
  );

  const [isCollapsed, setIsCollapsed] = useState(false);
  useEffect(() => {
    try {
      setIsCollapsed(
        window.localStorage.getItem(FOUND_IN_TESTING_COLLAPSED_KEY) === "true"
      );
    } catch {
      // localStorage unavailable (private mode etc.) — stay expanded.
    }
  }, []);
  const handleCollapsedChange = (open: boolean) => {
    setIsCollapsed(!open);
    try {
      window.localStorage.setItem(
        FOUND_IN_TESTING_COLLAPSED_KEY,
        String(!open)
      );
    } catch {
      // Persistence is best-effort.
    }
  };

  return (
    <div data-testid="found-in-testing-section">
      <Collapsible open={!isCollapsed} onOpenChange={handleCollapsedChange}>
        <div className="flex flex-col space-y-1.5 px-6 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 leading-none font-semibold tracking-tight">
              <CollapsibleTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 w-6 p-0 text-muted-foreground"
                  aria-expanded={!isCollapsed}
                  aria-label={t("foundInTesting")}
                  data-testid="found-in-testing-collapse-toggle"
                >
                  <ChevronDown
                    className={`h-4 w-4 transition-transform ${
                      isCollapsed ? "-rotate-90" : ""
                    }`}
                  />
                </Button>
              </CollapsibleTrigger>
              <Bug className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="flex items-center gap-1.5">
                {!isLoading && (
                  <span data-testid="found-in-testing-count">
                    {issues.length}
                  </span>
                )}
                {t("foundInTesting")}
              </span>
              {!isLoading && (
                <p className="text-xs text-muted-foreground">
                  {tMilestones("summary.includesChildMilestones")}
                </p>
              )}
              {isLoading && (
                <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
              )}
            </div>
          </div>
        </div>
        <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-slide-up data-[state=open]:animate-slide-down">
          <div className="px-6 pb-6">
            {!isLoading && issues.length === 0 ? (
              <div
                className="py-8 text-center text-sm text-muted-foreground"
                data-testid="found-in-testing-empty"
              >
                {t("foundInTestingEmpty")}
              </div>
            ) : (
              <>
                {labelOptions.length > 0 && (
                  <div className="mb-4 flex w-full flex-wrap items-center gap-2 text-muted-foreground">
                    <IssueLabelFilter
                      labels={labelOptions}
                      colors={labelColors}
                      selected={labelFilter}
                      onChange={setLabelFilter}
                      match={labelMatch}
                      onMatchChange={setLabelMatch}
                      compact
                      testIdPrefix="found-in-testing"
                    />
                  </div>
                )}
                <IssueLabelColorsContext.Provider value={labelColors}>
                  <DataTable
                    virtualized
                    columns={columns as any}
                    data={sortedIssues as any}
                    columnVisibility={effectiveColumnVisibility}
                    onColumnVisibilityChange={setColumnVisibility}
                    sortConfig={sortConfig}
                    onSortChange={handleSortChange}
                    onSortColumn={handleSortColumn}
                    enableColumnPinning
                    pinnedColumnStyle={
                      milestoneRow?.isCompleted
                        ? COMPLETED_CARD_PINNED_STYLE
                        : undefined
                    }
                    pinnedHeaderStyle={
                      milestoneRow?.isCompleted
                        ? COMPLETED_CARD_PINNED_HEADER_STYLE
                        : undefined
                    }
                    hasMore={false}
                    isLoading={isLoading}
                    getRowId={(row: MilestoneIssue) => String(row.id)}
                    estimateSize={56}
                    resetKey={`${JSON.stringify(labelFilter)}|${labelMatch}|${sortConfig.column}|${sortConfig.direction}`}
                    testIdPrefix="found-in-testing-table"
                    rowTestIdPrefix="found-in-testing-row"
                  />
                </IssueLabelColorsContext.Provider>
              </>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
