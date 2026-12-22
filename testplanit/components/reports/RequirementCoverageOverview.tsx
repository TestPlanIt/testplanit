"use client";

import TestRunResultsDonut from "@/components/dataVisualizations/TestRunResultsDonut";
import { Separator } from "@/components/ui/separator";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useLocale, useTranslations } from "next-intl";
import { Link } from "~/lib/navigation";
import { useMemo } from "react";
import {
  summarizeRequirementTraceability,
  type HierarchyGroup,
  type RequirementTraceabilitySummary,
} from "~/utils/requirementReportSummaries";
import { RequirementCoverageSummaryTiles } from "./RequirementCoverageSummaryTiles";

export type { HierarchyGroup } from "~/utils/requirementReportSummaries";

/**
 * The Requirement Traceability report's visualization panel: a donut of
 * the four coverage states with the requirement total in the hole, the
 * stat tiles (which double as the donut's legend — same colors, labeled),
 * and a "coverage by top-level requirement" stacked-bar breakdown — the
 * hierarchy-aware view that answers "which areas are least covered?"
 * without a sunburst (a tracker-imported forest has thousands of roots;
 * see the 2026-08-30 design discussion).
 *
 * All three read the SAME rows the table renders, deduped per
 * requirement, so the panel can never disagree with the table.
 *
 * Colors are a STATUS palette validated with the dataviz six-checks
 * script for both surfaces: every adjacent pair in the shared state
 * order clears CVD ΔE ≥ 8 (Failed is red-600, not red-500 — red-500
 * sits too close to both the amber and the green for deutan/protan
 * readers). The deliberate neutral gray reads gray by design. Green and
 * amber sit below 3:1 contrast on the light surface, which obligates
 * visible labels — the tiles, tooltips, and the table below carry them.
 */

export const REQUIREMENT_COVERAGE_CHART_COLORS: Record<string, string> = {
  PASSED: "#22c55e",
  NOT_RUN: "#6b7280",
  UNCOVERED: "#f59e0b",
  FAILED: "#dc2626",
};

/** One shared state order for the donut's arcs and the bars' segments —
 * chosen so every ADJACENT color pair (including the donut's wrap-around)
 * passes the CVD separation check. Reordering this is a palette change:
 * re-run the validator on the new adjacencies. */
export const REQUIREMENT_COVERAGE_STATE_ORDER = [
  "PASSED",
  "NOT_RUN",
  "UNCOVERED",
  "FAILED",
] as const;

interface OverviewRow {
  requirementId: number;
  coverageStatus?: string;
  requirementParentPath?: string;
  requirementKey?: string;
  requirementTitle?: string | null;
  requirementRootId?: number;
}

export function stateLabel(t: (key: string) => string, status: string): string {
  switch (status) {
    case "PASSED":
      return t("statusPassed");
    case "FAILED":
      return t("statusFailed");
    case "NOT_RUN":
      return t("statusNotRun");
    default:
      return t("uncovered");
  }
}

export function RequirementCoverageOverview({
  rows,
  summary: serverSummary,
}: {
  rows: OverviewRow[];
  /** The server's numbers over the whole set; when present, `rows` may
   * be one page and the panel draws from this instead. */
  summary?: RequirementTraceabilitySummary | null;
}) {
  const t = useTranslations("requirements.coverage");
  const tReports = useTranslations("reports.ui.requirementCoverage");

  // The arithmetic lives in utils/requirementReportSummaries (shared with
  // the handler); this only attaches labels and colors.
  const summary = useMemo(
    () => serverSummary ?? summarizeRequirementTraceability(rows),
    [serverSummary, rows]
  );
  const { groups, foldedCount } = summary;
  const donutData = useMemo(
    () =>
      REQUIREMENT_COVERAGE_STATE_ORDER.filter(
        (status) => (summary.stateCounts[status] ?? 0) > 0
      ).map((status) => ({
        id: status,
        name: stateLabel(t, status),
        value: summary.stateCounts[status],
        color: REQUIREMENT_COVERAGE_CHART_COLORS[status],
      })),
    [summary, t]
  );

  if (donutData.length === 0) {
    return null;
  }

  // The tail fold is a footnote row, not a bar: in a mostly-flat project
  // "Other" holds thousands of single-requirement roots and would own the
  // length scale, crushing every REAL hierarchy's bar into a sliver. So
  // bars scale against the largest real hierarchy, and Other reports its
  // numbers as text.
  const realGroups = groups.filter((group) => group.label !== "");
  const otherGroup = groups.find((group) => group.label === "");

  return (
    // The layout follows the panel's own width, not the window's: the report
    // settings and the project navigation take a varying share of the window.
    // Wide: donut, numbers and bars in one row. Medium: the bars move under
    // the numbers, beside the donut. Narrow: the bars take a row of their own.
    <div
      className="@container h-full min-h-0"
      data-testid="requirement-coverage-overview"
    >
      <div className="grid h-full min-h-0 grid-cols-[280px_minmax(0,190px)] content-start gap-x-3 gap-y-4 @2xl:grid-cols-[280px_minmax(0,1fr)] @2xl:grid-rows-[auto_minmax(0,1fr)] @4xl:flex @4xl:gap-4">
        {/* Donut with compact stat rows beside it (operator direction
            2026-08-30: the donut gets the room, the numbers stay but small).
            labelScale shrinks the donut's own arc/center text. */}
        <div className="min-h-[220px] w-[280px] shrink-0 @2xl:row-span-2 @4xl:-me-1">
          <TestRunResultsDonut data={donutData} height={260} labelScale={0.7} />
        </div>
        <div className="min-w-0 @4xl:w-[190px] @4xl:shrink-0">
          <RequirementCoverageSummaryTiles
            rows={rows}
            summary={summary.tiles}
            className="grid-cols-1 @2xl:grid-cols-2 @4xl:grid-cols-1"
            compact
          />
        </div>

        {/* One separator between the two graphs, matching the stacking
            axis: vertical beside the bars in the wide layout, horizontal
            above them when the panel stacks. */}
        <Separator orientation="vertical" className="hidden @4xl:block" />
        <Separator className="col-span-2 @2xl:hidden" />

        <RequirementHierarchyBars
          heading={tReports("byHierarchy")}
          groups={realGroups}
          states={REQUIREMENT_COVERAGE_STATE_ORDER}
          otherLabel={
            otherGroup ? tReports("otherRoots", { count: foldedCount }) : null
          }
          otherTotal={otherGroup?.total ?? null}
          className="col-span-2 min-h-0 min-w-0 flex-1 overflow-auto @2xl:col-span-1"
          containerTestId="requirement-top-hierarchies"
          barTestIdPrefix="requirement-hierarchy-bar"
          segmentTestIdPrefix="hierarchy-segment"
          otherTestId="requirement-hierarchy-other"
        />
      </div>
    </div>
  );
}

/**
 * The stacked-bar list both requirement report panels share: one bar per
 * group, LENGTH relative to the largest group (never a 100%-stacked bar
 * that hides magnitude), segments in the validated state order/palette,
 * and an optional bar-less footnote row for a folded tail (a tail bar
 * would own the length scale — see the fold rationale above). Groups
 * render in the order given; sorting/folding is the caller's job.
 */
export function RequirementHierarchyBars({
  heading,
  groups,
  states,
  otherLabel,
  otherTotal,
  className,
  containerTestId,
  barTestIdPrefix,
  segmentTestIdPrefix,
  otherTestId,
}: {
  heading: string;
  groups: HierarchyGroup[];
  states: readonly string[];
  otherLabel?: string | null;
  otherTotal?: number | null;
  className?: string;
  containerTestId: string;
  barTestIdPrefix: string;
  segmentTestIdPrefix: string;
  otherTestId: string;
}) {
  const t = useTranslations("requirements.coverage");
  const locale = useLocale();
  const maxGroupTotal = Math.max(...groups.map((group) => group.total), 1);

  return (
    <div className={className} data-testid={containerTestId}>
      <div className="mb-2 text-sm font-bold">{heading}</div>
      <div className="space-y-1 pr-2">
        {groups.map((group, index) => {
          const label = group.label;
          return (
            <div
              className="flex items-center gap-2"
              key={group.label}
              data-testid={`${barTestIdPrefix}-${index}`}
            >
              {group.requirementId != null ? (
                <Link
                  href={`/requirement/${group.requirementId}`}
                  className="w-2/5 max-w-[220px] shrink-0 truncate text-xs hover:underline"
                  title={label}
                >
                  {label}
                </Link>
              ) : (
                <span
                  className="w-2/5 max-w-[220px] shrink-0 truncate text-xs"
                  title={label}
                >
                  {label}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <div
                  className="flex h-4 gap-[2px]"
                  style={{
                    width: `${Math.max((group.total / maxGroupTotal) * 100, 2)}%`,
                  }}
                >
                  {states
                    .filter((status) => (group.counts[status] ?? 0) > 0)
                    .map((status) => (
                      <Tooltip key={status}>
                        <TooltipTrigger asChild>
                          <div
                            className="min-w-[3px] rounded-[2px]"
                            style={{
                              flexGrow: group.counts[status],
                              backgroundColor:
                                REQUIREMENT_COVERAGE_CHART_COLORS[status],
                            }}
                            data-testid={`${segmentTestIdPrefix}-${index}-${status.toLowerCase()}`}
                          />
                        </TooltipTrigger>
                        <TooltipContent>
                          {`${stateLabel(t, status)}: ${(group.counts[status] ?? 0).toLocaleString(locale)} (${Math.round(((group.counts[status] ?? 0) / group.total) * 100)}%)`}
                        </TooltipContent>
                      </Tooltip>
                    ))}
                </div>
              </div>
              <span className="w-14 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                {group.total.toLocaleString(locale)}
              </span>
            </div>
          );
        })}
        {otherLabel != null && otherTotal != null ? (
          <div
            className="flex items-center gap-2 pt-1 text-xs text-muted-foreground"
            data-testid={otherTestId}
          >
            <span className="w-2/5 max-w-[220px] shrink-0 truncate">
              {otherLabel}
            </span>
            <span className="min-w-0 flex-1" />
            <span className="w-14 shrink-0 text-right tabular-nums">
              {otherTotal.toLocaleString(locale)}
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
