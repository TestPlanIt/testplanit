/**
 * Hook for generating table columns for drill-down data
 */

import {
  createColumnHelper,
  type ColumnDef,
} from "@/components/tables/tableFeatures";
import { format } from "date-fns";
import { useLocale, useTranslations } from "next-intl";
import { useMemo } from "react";
import type { DrillDownRecord } from "~/lib/types/reportDrillDown";
import { toHumanReadable } from "~/utils/duration";
import { getDateFnsLocale } from "~/utils/locales";

// Component imports
import { ConfigurationNameDisplay } from "~/components/ConfigurationNameDisplay";
import { IssuePriorityDisplay } from "~/components/IssuePriorityDisplay";
import { IssueStatusDisplay } from "~/components/IssueStatusDisplay";
import { MilestoneIconAndName } from "~/components/MilestoneIconAndName";
import { SessionNameDisplay } from "~/components/SessionNameDisplay";
import StatusDisplay from "~/components/StatusDisplay";
import { UserNameCell } from "~/components/tables/UserNameCell";
import { CaseDisplay } from "~/components/tables/CaseDisplay";
import { CodeRepositoryName } from "~/components/CodeRepositoryName";
import { TestRunNameDisplay } from "~/components/TestRunNameDisplay";
import { WorkflowStateDisplay } from "~/components/WorkflowStateDisplay";
import { formatNumberMetric } from "~/utils/metricUnits";
import { isResultFieldMetricId } from "~/utils/resultFieldMetrics";
import { Link } from "~/lib/navigation";

interface UseDrillDownColumnsProps {
  /** The metric ID to determine which columns to show */
  metricId: string;
  /** The report type, for metrics whose domain depends on the report */
  reportType?: string;
  /** For a result field's figure: the field's name, heading its values. */
  resultFieldName?: string;
}

/**
 * Milestone-readiness metrics count member ISSUES per readiness state, so
 * their drill-downs list issues.
 */
const READINESS_ISSUE_METRICS = new Set([
  "percentReady",
  "passed",
  "failed",
  "inProgress",
  "notRun",
  "uncovered",
  "totalIssues",
]);

/**
 * Hook to generate columns for drill-down tables based on metric type
 */
export function useDrillDownColumns({
  metricId,
  reportType,
  resultFieldName,
}: UseDrillDownColumnsProps): ColumnDef<DrillDownRecord, any>[] {
  const tCommon = useTranslations("common");
  const tGlobal = useTranslations();
  const tLinkedCases = useTranslations("linkedCases");
  const tMilestones = useTranslations("milestones");
  const locale = useLocale();
  const dateFnsLocale = getDateFnsLocale(locale);
  const columnHelper = createColumnHelper<DrillDownRecord>();

  // Memoize translation values to avoid issues with useMemo dependencies
  const translations = useMemo(
    () => ({
      milestone: tCommon("fields.milestone"),
      project: tCommon("fields.project"),
      createdBy: tCommon("fields.createdBy"),
      createdAt: tCommon("fields.createdAt"),
      status: tCommon("actions.status"),
      state: tCommon("fields.state"),
      testRuns: tCommon("fields.testRuns"),
      completed: tCommon("fields.completed"),
      folder: tCommon("fields.folder"),
      executedBy: tCommon("fields.executedBy"),
      date: tCommon("fields.date"),
      elapsed: tCommon("fields.elapsed"),
      value: tCommon("fields.value"),
      configuration: tCommon("fields.configuration"),
      steps: tCommon("fields.steps"),
      priority: tCommon("fields.priority"),
      duration: tCommon("fields.duration"),
      startDate: tCommon("fields.startDate"),
      yes: tCommon("yes"),
      no: tCommon("no"),
      name: tCommon("name"),
      statusPending: tCommon("status.pending"),
      statusUntested: tCommon("labels.untested"),
      key: tCommon("fields.key"),
      summary: tCommon("fields.summary"),
      progress: tCommon("fields.progress"),
      automated: tCommon("fields.automated"),
      manual: tCommon("fields.manual"),
      charter: tCommon("fields.charter"),
      session: tCommon("fields.session"),
      testCase: tLinkedCases("testCase"),
      milestoneStatusNotStarted: tMilestones("statusLabels.NOT_STARTED"),
      milestoneStatusInProgress: tMilestones("statusLabels.IN_PROGRESS"),
      milestoneStatusCompleted: tCommon("fields.completed"),
    }),
    [tCommon, tLinkedCases, tMilestones]
  );

  return useMemo(() => {
    // Milestone metrics columns
    if (metricId === "totalMilestones" || metricId === "activeMilestones") {
      return [
        columnHelper.accessor((row: any) => row.name, {
          id: "milestone",
          header: () => translations.milestone,
          cell: (info) => {
            const row = info.row.original as any;
            const projectId = row.projectId || row.project?.id;
            return (
              <MilestoneIconAndName
                milestone={{
                  id: row.id,
                  name: row.name,
                  milestoneType: row.milestoneType,
                }}
                projectId={projectId}
              />
            );
          },
          enableSorting: false,
          size: 300,
          minSize: 200,
          maxSize: 500,
        }),
        columnHelper.accessor((row: any) => row.project?.name, {
          id: "project",
          header: () => translations.project,
          cell: (info) => {
            const value = info.getValue();
            return <span>{value || "-"}</span>;
          },
          enableSorting: false,
          size: 180,
          minSize: 120,
          maxSize: 300,
        }),
        columnHelper.accessor(
          (row: any) => row.creator?.name || row.creator?.email,
          {
            id: "creator",
            header: () => translations.createdBy,
            cell: (info) => {
              const row = info.row.original as any;
              return row.createdBy ? (
                <UserNameCell userId={row.createdBy} hideLink={true} />
              ) : (
                <span>-</span>
              );
            },
            enableSorting: false,
            size: 150,
            minSize: 100,
            maxSize: 250,
          }
        ),
        columnHelper.accessor(
          (row: any) => {
            // Show status based on isStarted and isCompleted
            if (row.isCompleted) return translations.milestoneStatusCompleted;
            if (row.isStarted) return translations.milestoneStatusInProgress;
            return translations.milestoneStatusNotStarted;
          },
          {
            id: "status",
            header: () => translations.status,
            cell: (info) => {
              const row = info.row.original as any;
              const status = row.isCompleted
                ? translations.milestoneStatusCompleted
                : row.isStarted
                  ? translations.milestoneStatusInProgress
                  : translations.milestoneStatusNotStarted;
              // Use a simple badge-like display
              return (
                <span
                  className={`inline-flex items-center rounded px-2 py-1 text-xs font-medium ${
                    row.isCompleted
                      ? "bg-success/10 text-success"
                      : row.isStarted
                        ? "bg-primary/10 text-primary"
                        : "bg-muted text-muted-foreground"
                  }`}
                >
                  {status}
                </span>
              );
            },
            enableSorting: false,
            size: 120,
            minSize: 100,
            maxSize: 200,
          }
        ),
        columnHelper.accessor((row: any) => row.createdAt, {
          id: "createdAt",
          header: () => translations.createdAt,
          cell: (info) => {
            const value = info.getValue();
            if (!value) return <span>-</span>;
            try {
              const date = new Date(value);
              return (
                <span>{format(date, "PP", { locale: dateFnsLocale })}</span>
              );
            } catch {
              return <span>-</span>;
            }
          },
          enableSorting: false,
          size: 150,
          minSize: 120,
          maxSize: 200,
        }),
      ];
    }

    // Milestone Completion columns - shows test cases from test runs
    if (metricId === "milestoneCompletion") {
      return [
        columnHelper.accessor((row: any) => row.repositoryCase?.name, {
          id: "testCase",
          header: () => translations.testCase,
          cell: (info) => {
            const row = info.row.original as any;
            const projectId = row.repositoryCase?.project?.id;
            return (
              <CaseDisplay
                testCase={{
                  id: row.repositoryCase?.id || row.repositoryCaseId || 0,
                  name: row.repositoryCase?.name || "",
                  hasParameters: row.repositoryCase?.hasParameters,
                }}
                projectId={projectId}
              />
            );
          },
          enableSorting: false,
          size: 300,
          minSize: 200,
          maxSize: 500,
        }),
        columnHelper.accessor((row: any) => row.testRun?.name, {
          id: "testRun",
          header: () => translations.testRuns,
          cell: (info) => {
            const row = info.row.original as any;
            const projectId = row.repositoryCase?.project?.id;
            return (
              <TestRunNameDisplay
                testRun={{
                  id: row.testRun?.id || row.testRunId || 0,
                  name: row.testRun?.name || "",
                }}
                projectId={projectId}
              />
            );
          },
          enableSorting: false,
          size: 250,
          minSize: 150,
          maxSize: 400,
        }),
        columnHelper.accessor((row: any) => row.status?.name, {
          id: "status",
          header: () => translations.status,
          cell: (info) => {
            const row = info.row.original as any;
            if (!row.status) {
              // A completed run is locked, so a case with no status there can
              // no longer be executed: it is Untested, not Pending.
              if (row.testRun?.isCompleted) {
                return (
                  <span className="text-muted-foreground">
                    {translations.statusUntested}
                  </span>
                );
              }
              return (
                <StatusDisplay
                  name={translations.statusPending}
                  nameClassName="text-muted-foreground"
                  unfilled
                />
              );
            }
            return (
              <StatusDisplay
                name={row.status.name}
                color={row.status.color?.value}
              />
            );
          },
          enableSorting: false,
          size: 150,
          minSize: 100,
          maxSize: 200,
        }),
        columnHelper.accessor((row: any) => row.status?.isCompleted, {
          id: "completed",
          header: () => translations.completed,
          cell: (info) => {
            const value = info.getValue();
            if (value === true) {
              return (
                <span className="inline-flex items-center rounded bg-success/10 px-2 py-1 text-xs font-medium text-success">
                  {translations.yes}
                </span>
              );
            }
            return (
              <span className="inline-flex items-center rounded bg-muted px-2 py-1 text-xs font-medium text-muted-foreground">
                {translations.no}
              </span>
            );
          },
          enableSorting: false,
          size: 120,
          minSize: 80,
          maxSize: 150,
        }),
        columnHelper.accessor((row: any) => row.repositoryCase?.folder?.name, {
          id: "folder",
          header: () => translations.folder,
          cell: (info) => {
            const value = info.getValue();
            return <span>{value || "-"}</span>;
          },
          enableSorting: false,
          size: 180,
          minSize: 120,
          maxSize: 300,
        }),
        columnHelper.accessor((row: any) => row.repositoryCase?.project?.name, {
          id: "project",
          header: () => translations.project,
          cell: (info) => {
            const value = info.getValue();
            return <span>{value || "-"}</span>;
          },
          enableSorting: false,
          size: 180,
          minSize: 120,
          maxSize: 300,
        }),
      ];
    }

    // Test execution metrics columns
    if (
      metricId === "testResults" ||
      metricId === "testResultCount" ||
      metricId === "executionCount" ||
      metricId === "passRate"
    ) {
      return [
        columnHelper.accessor(
          (row: any) => row.testRunCase?.repositoryCase?.name,
          {
            id: "testCase",
            header: () => translations.testCase,
            cell: (info) => {
              const row = info.row.original as any;
              const projectId = row.testRun?.projectId;
              return (
                <CaseDisplay
                  testCase={{
                    id: row.testRunCase?.repositoryCase?.id || 0,
                    name: row.testRunCase?.repositoryCase?.name || "",
                    hasParameters:
                      row.testRunCase?.repositoryCase?.hasParameters,
                  }}
                  projectId={projectId}
                  className="truncate"
                />
              );
            },
            enableSorting: false,
            size: 250,
            minSize: 150,
            maxSize: 500,
          }
        ),
        columnHelper.accessor((row: any) => row.testRun?.name, {
          id: "testRun",
          header: () => translations.testRuns,
          cell: (info) => {
            const row = info.row.original as any;
            const projectId = row.testRun?.projectId;
            return (
              <TestRunNameDisplay
                testRun={{
                  id: row.testRunId,
                  name: row.testRun?.name || "",
                }}
                projectId={projectId}
                className="truncate"
              />
            );
          },
          enableSorting: false,
          size: 250,
          minSize: 150,
          maxSize: 500,
        }),
        columnHelper.accessor((row: any) => row.status?.name, {
          id: "status",
          header: () => translations.status,
          cell: (info) => {
            const row = info.row.original as any;
            return (
              <StatusDisplay
                name={row.status?.name || ""}
                color={row.status?.color?.value}
              />
            );
          },
          enableSorting: false,
          size: 120,
          minSize: 100,
          maxSize: 200,
        }),
        columnHelper.accessor((row: any) => row.executedBy?.name, {
          id: "executedBy",
          header: () => translations.executedBy,
          cell: (info) => {
            const row = info.row.original as any;
            return row.executedById ? (
              <UserNameCell userId={row.executedById} hideLink={true} />
            ) : (
              <span>-</span>
            );
          },
          enableSorting: false,
          size: 150,
          minSize: 100,
          maxSize: 250,
        }),
        columnHelper.accessor((row: any) => row.executedAt, {
          id: "executedAt",
          header: () => translations.date,
          cell: (info) => {
            const value = info.getValue();
            if (!value) return <span>-</span>;
            try {
              const date = new Date(value);
              return (
                <span>{format(date, "PPp", { locale: dateFnsLocale })}</span>
              );
            } catch {
              return <span>-</span>;
            }
          },
          enableSorting: false,
          size: 180,
          minSize: 150,
          maxSize: 250,
        }),
        columnHelper.accessor((row: any) => row.elapsed, {
          id: "elapsed",
          header: () => translations.elapsed,
          cell: (info) => {
            const value = info.getValue();
            if (value === null || value === undefined) return <span>-</span>;
            return <span>{toHumanReadable(value, { isSeconds: true })}</span>;
          },
          enableSorting: false,
          size: 120,
          minSize: 80,
          maxSize: 180,
        }),
        columnHelper.accessor((row: any) => row.testRun?.configuration?.name, {
          id: "configuration",
          header: () => translations.configuration,
          cell: (info) => {
            const row = info.row.original as any;
            return (
              <ConfigurationNameDisplay
                configuration={row.testRun?.configuration}
              />
            );
          },
          enableSorting: false,
          size: 200,
          minSize: 150,
          maxSize: 350,
        }),
      ];
    }

    // Average Elapsed Time metric columns. A result field's figures list
    // the same results, with the field's value in place of the duration.
    const isResultFieldMetric = isResultFieldMetricId(metricId);
    if (
      isResultFieldMetric ||
      metricId === "avgElapsed" ||
      metricId === "avgElapsedTime" ||
      metricId === "averageElapsed"
    ) {
      return [
        isResultFieldMetric
          ? columnHelper.accessor((row: any) => row.resultFieldValue, {
              id: "resultFieldValue",
              header: () => resultFieldName ?? translations.value,
              cell: (info) => (
                <span data-testid="drill-down-result-field-value">
                  {formatNumberMetric(info.getValue(), locale)}
                </span>
              ),
              enableSorting: false,
              size: 150,
              minSize: 100,
              maxSize: 200,
            })
          : columnHelper.accessor((row: any) => row.elapsed, {
              id: "elapsed",
              header: () => translations.elapsed,
              cell: (info) => {
                const value = info.getValue();
                if (value === null || value === undefined)
                  return <span>-</span>;
                return (
                  <span>{toHumanReadable(value, { isSeconds: true })}</span>
                );
              },
              enableSorting: false,
              size: 150,
              minSize: 100,
              maxSize: 200,
            }),
        columnHelper.accessor(
          (row: any) => row.testRunCase?.repositoryCase?.name,
          {
            id: "testCase",
            header: () => translations.testCase,
            cell: (info) => {
              const row = info.row.original as any;
              const projectId = row.testRun?.projectId;
              return (
                <CaseDisplay
                  testCase={{
                    id: row.testRunCase?.repositoryCase?.id || 0,
                    name: row.testRunCase?.repositoryCase?.name || "",
                    hasParameters:
                      row.testRunCase?.repositoryCase?.hasParameters,
                  }}
                  projectId={projectId}
                  className="truncate"
                />
              );
            },
            enableSorting: false,
            size: 250,
            minSize: 150,
            maxSize: 500,
          }
        ),
        columnHelper.accessor((row: any) => row.testRun?.name, {
          id: "testRun",
          header: () => translations.testRuns,
          cell: (info) => {
            const row = info.row.original as any;
            const projectId = row.testRun?.projectId;
            return (
              <TestRunNameDisplay
                testRun={{
                  id: row.testRunId,
                  name: row.testRun?.name || "",
                }}
                projectId={projectId}
                className="truncate"
              />
            );
          },
          enableSorting: false,
          size: 250,
          minSize: 150,
          maxSize: 500,
        }),
        columnHelper.accessor((row: any) => row.executedBy?.name, {
          id: "executedBy",
          header: () => translations.executedBy,
          cell: (info) => {
            const row = info.row.original as any;
            return row.executedById ? (
              <UserNameCell userId={row.executedById} hideLink={true} />
            ) : (
              <span>-</span>
            );
          },
          enableSorting: false,
          size: 150,
          minSize: 100,
          maxSize: 250,
        }),
        columnHelper.accessor((row: any) => row.executedAt, {
          id: "executedAt",
          header: () => translations.date,
          cell: (info) => {
            const value = info.getValue();
            if (!value) return <span>-</span>;
            try {
              const date = new Date(value);
              return (
                <span>{format(date, "PPp", { locale: dateFnsLocale })}</span>
              );
            } catch {
              return <span>-</span>;
            }
          },
          enableSorting: false,
          size: 180,
          minSize: 150,
          maxSize: 250,
        }),
      ];
    }

    // Total Elapsed Time metric columns
    if (metricId === "sumElapsed" || metricId === "totalElapsedTime") {
      return [
        columnHelper.accessor((row: any) => row.elapsed, {
          id: "elapsed",
          header: () => translations.elapsed,
          cell: (info) => {
            const value = info.getValue();
            if (value === null || value === undefined) return <span>-</span>;
            return <span>{toHumanReadable(value, { isSeconds: true })}</span>;
          },
          enableSorting: false,
          size: 150,
          minSize: 100,
          maxSize: 200,
        }),
        columnHelper.accessor(
          (row: any) => row.testRunCase?.repositoryCase?.name,
          {
            id: "testCase",
            header: () => translations.testCase,
            cell: (info) => {
              const row = info.row.original as any;
              const projectId = row.testRun?.projectId;
              return (
                <CaseDisplay
                  testCase={{
                    id: row.testRunCase?.repositoryCase?.id || 0,
                    name: row.testRunCase?.repositoryCase?.name || "",
                    hasParameters:
                      row.testRunCase?.repositoryCase?.hasParameters,
                  }}
                  projectId={projectId}
                  className="truncate"
                />
              );
            },
            enableSorting: false,
            size: 250,
            minSize: 150,
            maxSize: 500,
          }
        ),
        columnHelper.accessor((row: any) => row.testRun?.name, {
          id: "testRun",
          header: () => translations.testRuns,
          cell: (info) => {
            const row = info.row.original as any;
            const projectId = row.testRun?.projectId;
            return (
              <TestRunNameDisplay
                testRun={{
                  id: row.testRunId,
                  name: row.testRun?.name || "",
                }}
                projectId={projectId}
                className="truncate"
              />
            );
          },
          enableSorting: false,
          size: 250,
          minSize: 150,
          maxSize: 500,
        }),
        columnHelper.accessor((row: any) => row.executedBy?.name, {
          id: "executedBy",
          header: () => translations.executedBy,
          cell: (info) => {
            const row = info.row.original as any;
            return row.executedById ? (
              <UserNameCell userId={row.executedById} hideLink={true} />
            ) : (
              <span>-</span>
            );
          },
          enableSorting: false,
          size: 150,
          minSize: 100,
          maxSize: 250,
        }),
        columnHelper.accessor((row: any) => row.executedAt, {
          id: "executedAt",
          header: () => translations.date,
          cell: (info) => {
            const value = info.getValue();
            if (!value) return <span>-</span>;
            try {
              const date = new Date(value);
              return (
                <span>{format(date, "PPp", { locale: dateFnsLocale })}</span>
              );
            } catch {
              return <span>-</span>;
            }
          },
          enableSorting: false,
          size: 180,
          minSize: 150,
          maxSize: 250,
        }),
      ];
    }

    // Impact analyses: what started each one, what it selected, and the run
    // it composed (linked when there is one).
    if (
      metricId === "impactAnalysisCount" ||
      metricId === "affectedCasesSelected" ||
      metricId === "selectionPrecision"
    ) {
      return [
        columnHelper.accessor((row: any) => row.triggerLabel ?? row.id, {
          id: "name",
          header: () => tGlobal("reports.ui.impactAnalysis.analysis"),
          cell: (info) => {
            const row = info.row.original as any;
            const label =
              row.triggerLabel ||
              `${tGlobal("reports.ui.impactAnalysis.analysis")} #${row.id}`;
            return row.triggerUrl ? (
              <a
                href={row.triggerUrl}
                target="_blank"
                rel="noreferrer"
                className="truncate hover:underline"
              >
                {label}
              </a>
            ) : (
              <span className="truncate">{label}</span>
            );
          },
          enableSorting: false,
          size: 260,
          minSize: 150,
          maxSize: 500,
        }),
        columnHelper.accessor((row: any) => row.config?.repository?.name, {
          id: "repository",
          header: () => tCommon("pageTitles.repository"),
          cell: (info) => {
            const row = info.row.original as any;
            return row.config?.repository ? (
              <CodeRepositoryName
                name={row.config.repository.name}
                provider={row.config.repository.provider}
                branch={row.config.branch}
              />
            ) : (
              <span>-</span>
            );
          },
          enableSorting: false,
          size: 240,
          minSize: 150,
          maxSize: 400,
        }),
        columnHelper.accessor((row: any) => row.trigger, {
          id: "trigger",
          header: () => tGlobal("reports.dimensions.trigger"),
          cell: (info) => {
            const trigger = info.getValue() as string | null;
            return (
              <span>
                {trigger === "pull_request"
                  ? tGlobal("runs.impact.pull.label")
                  : trigger === "push"
                    ? tGlobal("reports.ui.impactAnalysis.triggerPush")
                    : tCommon("fields.manual")}
              </span>
            );
          },
          enableSorting: false,
          size: 130,
          minSize: 100,
          maxSize: 200,
        }),
        columnHelper.accessor(
          (row: any) =>
            (row.pinnedCaseCount ?? 0) + (row.affectedCaseCount ?? 0),
          {
            id: "selected",
            header: () => tGlobal("reports.metrics.affectedCasesSelected"),
            cell: (info) => <span>{String(info.getValue())}</span>,
            enableSorting: false,
            size: 170,
            minSize: 120,
            maxSize: 240,
          }
        ),
        columnHelper.accessor((row: any) => row.testRun?.name, {
          id: "testRun",
          header: () => tCommon("actions.junit.import.testRun.label"),
          cell: (info) => {
            const row = info.row.original as any;
            const projectId = row.project?.id;
            return row.testRun ? (
              <TestRunNameDisplay
                testRun={row.testRun}
                projectId={projectId}
                className="truncate"
              />
            ) : (
              <span>-</span>
            );
          },
          enableSorting: false,
          size: 240,
          minSize: 150,
          maxSize: 500,
        }),
        columnHelper.accessor((row: any) => row.createdAt, {
          id: "createdAt",
          header: () => tCommon("fields.started"),
          cell: (info) => {
            const value = info.getValue();
            if (!value) return <span>-</span>;
            return (
              <span>
                {format(new Date(value), "PPp", { locale: dateFnsLocale })}
              </span>
            );
          },
          enableSorting: false,
          size: 180,
          minSize: 140,
          maxSize: 260,
        }),
      ];
    }

    // Test runs columns
    if (metricId === "testRuns") {
      return [
        columnHelper.accessor((row: any) => row.name, {
          id: "name",
          header: () => translations.testRuns,
          cell: (info) => {
            const row = info.row.original as any;
            const projectId = row.projectId || row.project?.id;
            return (
              <TestRunNameDisplay
                testRun={{
                  id: row.id,
                  name: row.name,
                }}
                projectId={projectId}
                className="truncate"
              />
            );
          },
          enableSorting: false,
          size: 250,
          minSize: 150,
          maxSize: 500,
        }),
        columnHelper.accessor((row: any) => row.state?.name, {
          id: "status",
          header: () => translations.status,
          cell: (info) => {
            const row = info.row.original as any;
            return (
              <StatusDisplay
                name={row.state?.name || ""}
                color={row.state?.color?.value}
              />
            );
          },
          enableSorting: false,
          size: 120,
          minSize: 100,
          maxSize: 200,
        }),
        columnHelper.accessor((row: any) => row.createdBy?.name, {
          id: "createdBy",
          header: () => translations.createdBy,
          cell: (info) => {
            const row = info.row.original as any;
            return row.createdById ? (
              <UserNameCell userId={row.createdById} hideLink={true} />
            ) : (
              <span>-</span>
            );
          },
          enableSorting: false,
          size: 150,
          minSize: 100,
          maxSize: 250,
        }),
        columnHelper.accessor((row: any) => row.startedAt, {
          id: "startedAt",
          header: () => translations.startDate,
          cell: (info) => {
            const value = info.getValue();
            if (!value) return <span>-</span>;
            try {
              const date = new Date(value);
              return (
                <span>{format(date, "PPp", { locale: dateFnsLocale })}</span>
              );
            } catch {
              return <span>-</span>;
            }
          },
          enableSorting: false,
          size: 180,
          minSize: 150,
          maxSize: 250,
        }),
        columnHelper.accessor(
          (row: any) => {
            const row_ = row as any;
            const total =
              (row_.passed || 0) +
              (row_.failed || 0) +
              (row_.blocked || 0) +
              (row_.untested || 0);
            const executed = total - (row_.untested || 0);
            return total > 0 ? `${executed}/${total}` : "-";
          },
          {
            id: "progress",
            header: () => translations.progress,
            cell: (info) => <span>{info.getValue()}</span>,
            enableSorting: false,
            size: 100,
            minSize: 80,
            maxSize: 150,
          }
        ),
        columnHelper.accessor((row: any) => row.milestone?.name, {
          id: "milestone",
          header: () => translations.milestone,
          cell: (info) => {
            const value = info.getValue();
            return <span>{value || "-"}</span>;
          },
          enableSorting: false,
          size: 150,
          minSize: 100,
          maxSize: 250,
        }),
      ];
    }

    // Average Steps and Total Steps columns - show test case name and step count
    if (
      metricId === "averageSteps" ||
      metricId === "totalSteps" ||
      metricId === "avgStepsPerCase"
    ) {
      return [
        columnHelper.accessor((row: any) => row.name, {
          id: "testCase",
          header: () => translations.testCase,
          cell: (info) => {
            const row = info.row.original as any;
            const projectId = row.projectId || row.project?.id;
            return (
              <CaseDisplay
                testCase={{
                  id: row.id,
                  name: row.name,
                  hasParameters: row.hasParameters,
                }}
                projectId={projectId}
                className="truncate"
              />
            );
          },
          enableSorting: false,
          size: 250,
          minSize: 150,
          maxSize: 500,
        }),
        columnHelper.accessor(
          (row: any) => {
            const row_ = row as any;
            return row_.steps?.length || 0;
          },
          {
            id: "stepCount",
            header: () => translations.steps,
            cell: (info) => {
              const value = info.getValue();
              return <span>{value}</span>;
            },
            enableSorting: false,
            size: 100,
            minSize: 80,
            maxSize: 150,
          }
        ),
      ];
    }

    // Test cases columns
    if (metricId === "testCases") {
      return [
        columnHelper.accessor((row: any) => row.name, {
          id: "name",
          header: () => translations.testCase,
          cell: (info) => {
            const row = info.row.original as any;
            const projectId = row.projectId || row.project?.id;
            return (
              <CaseDisplay
                testCase={{
                  id: row.id,
                  name: row.name,
                  hasParameters: row.hasParameters,
                }}
                projectId={projectId}
                className="truncate"
              />
            );
          },
          enableSorting: false,
          size: 250,
          minSize: 150,
          maxSize: 500,
        }),
        columnHelper.accessor((row: any) => row.state?.name, {
          id: "state",
          header: () => translations.state,
          cell: (info) => {
            const row = info.row.original as any;
            if (!row.state) return <span>-</span>;
            return <WorkflowStateDisplay state={row.state} size="sm" />;
          },
          enableSorting: false,
          size: 150,
          minSize: 100,
          maxSize: 220,
        }),
        columnHelper.accessor((row: any) => row.folder?.name, {
          id: "folder",
          header: () => translations.folder,
          cell: (info) => {
            const value = info.getValue();
            return <span>{value || "-"}</span>;
          },
          enableSorting: false,
          size: 180,
          minSize: 120,
          maxSize: 300,
        }),
        columnHelper.accessor((row: any) => row.createdAt, {
          id: "createdAt",
          header: () => translations.createdAt,
          cell: (info) => {
            const value = info.getValue();
            if (!value) return <span>-</span>;
            try {
              const date = new Date(value);
              return (
                <span>{format(date, "PP", { locale: dateFnsLocale })}</span>
              );
            } catch {
              return <span>-</span>;
            }
          },
          enableSorting: false,
          size: 150,
          minSize: 120,
          maxSize: 200,
        }),
      ];
    }

    // Repository stats test case metrics (testCaseCount, automatedCount,
    // manualCount, automationRate, the creation-window metrics, and the
    // issue-tracking Linked Cases metric — all of which drill into cases)
    if (
      metricId === "testCaseCount" ||
      metricId === "createdCaseCount" ||
      metricId === "automatedCount" ||
      metricId === "manualCount" ||
      metricId === "automationRate" ||
      metricId === "firstCaseCreated" ||
      metricId === "lastCaseCreated" ||
      metricId === "caseCreationSpan" ||
      metricId === "linkedCaseCount"
    ) {
      const columns = [
        columnHelper.accessor((row: any) => row.name, {
          id: "testCase",
          header: () => translations.testCase,
          cell: (info) => {
            const row = info.row.original as any;
            const projectId = row.projectId || row.project?.id;
            return (
              <CaseDisplay
                testCase={{
                  id: row.id,
                  name: row.name,
                  hasParameters: row.hasParameters,
                }}
                projectId={projectId}
                className="truncate"
              />
            );
          },
          enableSorting: false,
          size: 250,
          minSize: 150,
          maxSize: 500,
        }),
        columnHelper.accessor((row: any) => row.state?.name, {
          id: "state",
          header: () => translations.state,
          cell: (info) => {
            const row = info.row.original as any;
            if (!row.state) return <span>-</span>;
            return <WorkflowStateDisplay state={row.state} size="sm" />;
          },
          enableSorting: false,
          size: 150,
          minSize: 100,
          maxSize: 220,
        }),
        columnHelper.accessor((row: any) => row.folder?.name, {
          id: "folder",
          header: () => translations.folder,
          cell: (info) => {
            const value = info.getValue();
            return <span>{value || "-"}</span>;
          },
          enableSorting: false,
          size: 180,
          minSize: 120,
          maxSize: 300,
        }),
        columnHelper.accessor((row: any) => row.project?.name, {
          id: "project",
          header: () => translations.project,
          cell: (info) => {
            const value = info.getValue();
            return <span>{value || "-"}</span>;
          },
          enableSorting: false,
          size: 180,
          minSize: 120,
          maxSize: 300,
        }),
        columnHelper.accessor(
          (row: any) => row.creator?.name || row.creator?.email,
          {
            id: "creator",
            header: () => translations.createdBy,
            cell: (info) => {
              const row = info.row.original as any;
              return row.creatorId ? (
                <UserNameCell userId={row.creatorId} hideLink={true} />
              ) : (
                <span>-</span>
              );
            },
            enableSorting: false,
            size: 150,
            minSize: 100,
            maxSize: 250,
          }
        ),
        columnHelper.accessor((row: any) => row.createdAt, {
          id: "createdAt",
          header: () => translations.createdAt,
          cell: (info) => {
            const value = info.getValue();
            if (!value) return <span>-</span>;
            try {
              const date = new Date(value);
              return (
                <span>{format(date, "PP", { locale: dateFnsLocale })}</span>
              );
            } catch {
              return <span>-</span>;
            }
          },
          enableSorting: false,
          size: 150,
          minSize: 120,
          maxSize: 200,
        }),
      ];

      // Add Automated column for automationRate metric
      if (metricId === "automationRate") {
        columns.splice(
          2,
          0,
          columnHelper.accessor((row: any) => row.automated, {
            id: "automated",
            header: () => translations.automated,
            cell: (info) => {
              const value = info.getValue();
              if (value === null || value === undefined) return <span>-</span>;
              return (
                <span
                  className={
                    value ? "font-medium text-success" : "text-muted-foreground"
                  }
                >
                  {value ? translations.automated : translations.manual}
                </span>
              );
            },
            enableSorting: false,
            size: 120,
            minSize: 100,
            maxSize: 200,
          })
        );
      }

      return columns;
    }

    // Sessions columns
    if (metricId === "sessions" || metricId === "sessionCount") {
      return [
        columnHelper.accessor((row: any) => row.id, {
          id: "name",
          header: () => translations.name,
          cell: (info) => {
            const row = info.row.original as any;
            const projectId = row.project?.id ?? row.projectId;
            const sessionId = row.id;
            const sessionData = {
              id: sessionId,
              name: row.name,
              isDeleted: row.isDeleted,
            };

            const content = (
              <SessionNameDisplay session={sessionData} showIcon={true} />
            );

            if (projectId && sessionId && !sessionData.isDeleted) {
              return (
                <Link
                  href={`/projects/sessions/${projectId}/${sessionId}`}
                  className="inline-flex items-start gap-1 text-primary hover:underline"
                >
                  {content}
                </Link>
              );
            }

            return content;
          },
          enableSorting: false,
          size: 200,
          minSize: 150,
          maxSize: 400,
        }),
        columnHelper.accessor((row: any) => row.charter, {
          id: "charter",
          header: () => translations.charter,
          cell: (info) => {
            const value = info.getValue();
            return <span className="truncate">{value || "-"}</span>;
          },
          enableSorting: false,
          size: 250,
          minSize: 150,
          maxSize: 500,
        }),
        columnHelper.accessor((row: any) => row.createdBy?.name, {
          id: "createdBy",
          header: () => translations.createdBy,
          cell: (info) => {
            const row = info.row.original as any;
            return row.createdById ? (
              <UserNameCell userId={row.createdById} hideLink={true} />
            ) : (
              <span>-</span>
            );
          },
          enableSorting: false,
          size: 150,
          minSize: 100,
          maxSize: 250,
        }),
        columnHelper.accessor((row: any) => row.startedAt, {
          id: "startedAt",
          header: () => translations.startDate,
          cell: (info) => {
            const value = info.getValue();
            if (!value) return <span>-</span>;
            try {
              const date = new Date(value);
              return (
                <span>{format(date, "PPp", { locale: dateFnsLocale })}</span>
              );
            } catch {
              return <span>-</span>;
            }
          },
          enableSorting: false,
          size: 180,
          minSize: 150,
          maxSize: 250,
        }),
        columnHelper.accessor((row: any) => row.duration, {
          id: "duration",
          header: () => translations.duration,
          cell: (info) => {
            const value = info.getValue();
            if (value === null || value === undefined) return <span>-</span>;
            return <span>{toHumanReadable(value)}</span>;
          },
          enableSorting: false,
          size: 120,
          minSize: 80,
          maxSize: 180,
        }),
      ];
    }

    // Session Duration metric columns
    if (
      metricId === "averageTimeSpent" ||
      metricId === "averageDuration" ||
      metricId === "totalDuration"
    ) {
      return [
        columnHelper.accessor((row: any) => row.id, {
          id: "name",
          header: () => translations.name,
          cell: (info) => {
            const row = info.row.original as any;
            const projectId = row.project?.id ?? row.projectId;
            const sessionId = row.id;
            const sessionData = {
              id: sessionId,
              name: row.name,
              isDeleted: row.isDeleted,
            };

            const content = (
              <SessionNameDisplay session={sessionData} showIcon={true} />
            );

            if (projectId && sessionId && !sessionData.isDeleted) {
              return (
                <Link
                  href={`/projects/sessions/${projectId}/${sessionId}`}
                  className="inline-flex items-start gap-1 text-primary hover:underline"
                >
                  {content}
                </Link>
              );
            }

            return content;
          },
          enableSorting: false,
          size: 200,
          minSize: 150,
          maxSize: 400,
        }),
        columnHelper.accessor((row: any) => row.duration, {
          id: "duration",
          header: () => translations.duration,
          cell: (info) => {
            const value = info.getValue();
            if (value === null || value === undefined) return <span>-</span>;
            return <span>{toHumanReadable(value)}</span>;
          },
          enableSorting: false,
          size: 150,
          minSize: 100,
          maxSize: 200,
        }),
        columnHelper.accessor((row: any) => row.charter, {
          id: "charter",
          header: () => translations.charter,
          cell: (info) => {
            const value = info.getValue();
            return <span className="truncate">{value || "-"}</span>;
          },
          enableSorting: false,
          size: 250,
          minSize: 150,
          maxSize: 500,
        }),
        columnHelper.accessor((row: any) => row.createdBy?.name, {
          id: "createdBy",
          header: () => translations.createdBy,
          cell: (info) => {
            const row = info.row.original as any;
            return row.createdById ? (
              <UserNameCell userId={row.createdById} hideLink={true} />
            ) : (
              <span>-</span>
            );
          },
          enableSorting: false,
          size: 150,
          minSize: 100,
          maxSize: 250,
        }),
        columnHelper.accessor((row: any) => row.startedAt, {
          id: "startedAt",
          header: () => translations.startDate,
          cell: (info) => {
            const value = info.getValue();
            if (!value) return <span>-</span>;
            try {
              const date = new Date(value);
              return (
                <span>{format(date, "PPp", { locale: dateFnsLocale })}</span>
              );
            } catch {
              return <span>-</span>;
            }
          },
          enableSorting: false,
          size: 180,
          minSize: 150,
          maxSize: 250,
        }),
      ];
    }

    // Session results columns
    if (metricId === "sessionResultCount") {
      return [
        columnHelper.accessor((row: any) => row.session?.id, {
          id: "session",
          header: () => translations.session,
          cell: (info) => {
            const row = info.row.original as any;
            const session = row.session;

            if (!session) {
              return <span>-</span>;
            }

            const projectId = session.project?.id;
            const sessionData = {
              id: session.id,
              name: session.name,
              isDeleted: session.isDeleted,
            };

            const content = (
              <SessionNameDisplay session={sessionData} showIcon={true} />
            );

            if (projectId && session.id && !sessionData.isDeleted) {
              return (
                <Link
                  href={`/projects/sessions/${projectId}/${session.id}`}
                  className="inline-flex items-start gap-1 text-primary hover:underline"
                >
                  {content}
                </Link>
              );
            }

            return content;
          },
          enableSorting: false,
          size: 250,
          minSize: 150,
          maxSize: 500,
        }),
        columnHelper.accessor((row: any) => row.session?.project?.name, {
          id: "project",
          header: () => translations.project,
          cell: (info) => {
            const value = info.getValue();
            return <span>{value || "-"}</span>;
          },
          enableSorting: false,
          size: 180,
          minSize: 120,
          maxSize: 300,
        }),
        columnHelper.accessor((row: any) => row.createdBy?.name, {
          id: "createdBy",
          header: () => translations.createdBy,
          cell: (info) => {
            const row = info.row.original as any;
            return row.createdById ? (
              <UserNameCell userId={row.createdById} hideLink={true} />
            ) : (
              <span>-</span>
            );
          },
          enableSorting: false,
          size: 150,
          minSize: 100,
          maxSize: 250,
        }),
        columnHelper.accessor((row: any) => row.createdAt, {
          id: "createdAt",
          header: () => translations.createdAt,
          cell: (info) => {
            const value = info.getValue();
            if (!value) return <span>-</span>;
            try {
              const date = new Date(value);
              return (
                <span>{format(date, "PPp", { locale: dateFnsLocale })}</span>
              );
            } catch {
              return <span>-</span>;
            }
          },
          enableSorting: false,
          size: 180,
          minSize: 150,
          maxSize: 250,
        }),
      ];
    }

    // Issues columns
    if (
      metricId === "issues" ||
      metricId === "issueCount" ||
      (reportType === "milestone-readiness" &&
        READINESS_ISSUE_METRICS.has(metricId))
    ) {
      return [
        columnHelper.accessor((row: any) => row.externalKey || row.name, {
          id: "key",
          header: () => translations.key,
          cell: (info) => {
            const value = info.getValue();
            return (
              <span className="font-mono font-medium">{value || "-"}</span>
            );
          },
          enableSorting: false,
          size: 80,
          minSize: 60,
          maxSize: 120,
        }),
        columnHelper.accessor((row: any) => row.title, {
          id: "summary",
          header: () => translations.summary,
          cell: (info) => {
            const value = info.getValue();
            return <span className="block truncate">{value || "-"}</span>;
          },
          enableSorting: false,
          size: 400,
          minSize: 200,
          maxSize: 800,
        }),
        columnHelper.accessor((row: any) => row.externalStatus || row.status, {
          id: "status",
          header: () => translations.status,
          cell: (info) => {
            const value = info.getValue();
            return <IssueStatusDisplay status={value} />;
          },
          enableSorting: false,
          size: 80,
          minSize: 60,
          maxSize: 120,
        }),
        columnHelper.accessor((row: any) => row.priority, {
          id: "priority",
          header: () => translations.priority,
          cell: (info) => {
            const value = info.getValue();
            return <IssuePriorityDisplay priority={value} />;
          },
          enableSorting: false,
          size: 80,
          minSize: 60,
          maxSize: 120,
        }),
        columnHelper.accessor((row: any) => row.createdBy?.name, {
          id: "createdBy",
          header: () => translations.createdBy,
          cell: (info) => {
            const row = info.row.original as any;
            return row.createdById ? (
              <UserNameCell userId={row.createdById} hideLink={true} />
            ) : (
              <span>-</span>
            );
          },
          enableSorting: false,
          size: 150,
          minSize: 100,
          maxSize: 250,
        }),
      ];
    }

    // Default columns (fallback) - try to intelligently display data
    // Check if record has common fields and display them appropriately
    return [
      // Try to find a name field
      columnHelper.accessor(
        (row: any) => {
          const r = row as any;
          return (
            r.name ||
            r.testCase?.name ||
            r.testRunCase?.repositoryCase?.name ||
            r.testRun?.name ||
            ""
          );
        },
        {
          id: "name",
          header: () => translations.name,
          cell: (info) => {
            const row = info.row.original as any;
            // Try to use CaseDisplay if it looks like a test case
            if (
              row.id &&
              (row.name ||
                row.testCase?.name ||
                row.testRunCase?.repositoryCase?.name)
            ) {
              const testCaseId =
                row.id ||
                row.testCase?.id ||
                row.testRunCase?.repositoryCase?.id ||
                0;
              const testCaseName =
                row.name ||
                row.testCase?.name ||
                row.testRunCase?.repositoryCase?.name ||
                "";
              const projectId =
                row.projectId || row.project?.id || row.testRun?.projectId;
              const hasParameters =
                row.hasParameters ??
                row.testCase?.hasParameters ??
                row.testRunCase?.repositoryCase?.hasParameters;
              return (
                <CaseDisplay
                  testCase={{
                    id: testCaseId,
                    name: testCaseName,
                    hasParameters,
                  }}
                  projectId={projectId}
                  className="truncate"
                />
              );
            }
            // Try to use TestRunNameDisplay if it looks like a test run
            if (row.id && row.testRun?.name) {
              const projectId =
                row.projectId || row.project?.id || row.testRun?.projectId;
              return (
                <TestRunNameDisplay
                  testRun={{
                    id: row.id,
                    name: row.testRun.name,
                  }}
                  projectId={projectId}
                  className="truncate"
                />
              );
            }
            // Fallback to plain text
            const value = info.getValue();
            return <span>{value || "-"}</span>;
          },
          enableSorting: false,
          size: 250,
          minSize: 150,
          maxSize: 500,
        }
      ),
      // Try to find a status field
      columnHelper.accessor(
        (row: any) => {
          const r = row as any;
          return r.status?.name || r.state?.name || "";
        },
        {
          id: "status",
          header: () => translations.status,
          cell: (info) => {
            const row = info.row.original as any;
            if (row.status) {
              return (
                <StatusDisplay
                  name={row.status.name}
                  color={row.status.color?.value}
                />
              );
            }
            if (row.state) {
              return (
                <StatusDisplay
                  name={row.state.name}
                  color={row.state.color?.value}
                />
              );
            }
            return <span>-</span>;
          },
          enableSorting: false,
          size: 120,
          minSize: 100,
          maxSize: 200,
        }
      ),
      // Show ID only if name is not available
      columnHelper.accessor("id" as any, {
        id: "id",
        header: () => "ID",
        cell: (info) => {
          const row = info.row.original as any;
          // Only show ID if there's no name field
          if (
            !row.name &&
            !row.testCase?.name &&
            !row.testRunCase?.repositoryCase?.name &&
            !row.testRun?.name
          ) {
            return <span>{info.getValue()}</span>;
          }
          return (
            <span className="text-xs text-muted-foreground">
              {info.getValue()}
            </span>
          );
        },
        enableSorting: false,
        size: 100,
        minSize: 80,
        maxSize: 150,
      }),
    ];
  }, [
    metricId,
    reportType,
    resultFieldName,
    translations,
    locale,
    dateFnsLocale,
    columnHelper,
    tCommon,
    tGlobal,
  ]);
}
