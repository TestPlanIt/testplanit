import { createColumnHelper } from "@/components/tables/tableFeatures";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Compass } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useMemo } from "react";
import {
  DIMENSION_LABEL_KEYS,
  getDimensionHelpKey,
  getMetricHelpKey,
} from "~/lib/constants/reportConstants";
import { hasMessage, metricLabelKey } from "~/lib/constants/reportLabelKeys";
import { toHumanReadable } from "~/utils/duration";
import { getDateFnsLocale } from "~/utils/locales";
import {
  formatNumberMetric,
  metricUnit,
  SPAN_METRICS,
} from "~/utils/metricUnits";
import { parseResultFieldMetricId } from "~/utils/resultFieldMetrics";
import { getUserIdFromRow } from "~/utils/reportUtils";
import { formatReportPeriod } from "~/utils/reportPeriodFormat";
import type { DateGrouping } from "~/lib/reports/dateGrouping";

// Component imports - only using existing components
import { ConfigurationNameDisplay } from "~/components/ConfigurationNameDisplay";
import { FolderNameDisplay } from "~/components/FolderNameDisplay";
import { IssuePriorityDisplay } from "~/components/IssuePriorityDisplay";
import { IssueStatusDisplay } from "~/components/IssueStatusDisplay";
import { IssueTypeNameDisplay } from "~/components/IssueTypeNameDisplay";
import { MilestoneIconAndName } from "~/components/MilestoneIconAndName";
import { RelativeTimeTooltip } from "~/components/RelativeTimeTooltip";
import { RoleNameDisplay } from "~/components/RoleNameDisplay";
import StatusDisplay from "~/components/StatusDisplay";
import { ClassificationBadge } from "~/components/triage/badges";
import { CaseDisplay } from "~/components/tables/CaseDisplay";
import { TagsDisplay } from "~/components/tables/TagDisplay";
import { GroupNameCell } from "~/components/tables/GroupNameCell";
import { UserNameCell } from "~/components/tables/UserNameCell";
import { TemplateNameDisplay } from "~/components/TemplateNameDisplay";
import { TestRunNameDisplay } from "~/components/TestRunNameDisplay";
import { HelpPopover } from "~/components/ui/help-popover";
import { WorkflowStateDisplay } from "~/components/WorkflowStateDisplay";

// Generic helper to check if all subrows have the same dimension value
function getAggregatedDimensionDisplay(
  subRows: any[],
  dimensionAccessor: (row: any) => any,
  renderSingleValue: (value: any) => React.ReactNode,
  mixedText: string = "Mixed"
) {
  if (!subRows || subRows.length === 0) return "-";

  const firstValue = dimensionAccessor(subRows[0]);
  if (!firstValue) return "-";

  // For objects, compare by ID if available, otherwise by reference
  const getComparisonKey = (value: any) => {
    if (!value) return null;
    if (typeof value === "object" && value.id !== undefined) return value.id;
    if (typeof value === "object" && value.name !== undefined)
      return value.name;
    return value;
  };

  const firstKey = getComparisonKey(firstValue);
  const allSameValue = subRows.every((subRow) => {
    const value = dimensionAccessor(subRow);
    return getComparisonKey(value) === firstKey;
  });

  if (allSameValue) {
    return renderSingleValue(firstValue);
  } else {
    return mixedText;
  }
}

// Helper to check if all subrows have the same user ID and return appropriate display
function getAggregatedUserDisplay(
  subRows: any[],
  userAccessor: (row: any) => any,
  allUsersText: string,
  t: any
) {
  return getAggregatedDimensionDisplay(
    subRows,
    userAccessor,
    (user) => {
      // Handle None/null case explicitly
      if (!user || user.id === null) {
        // Check if the name is "None" from the API and translate it
        const displayName =
          user?.name === "None" ? t("common.fields.none") : user?.name;
        return <span>{displayName || t("common.fields.none")}</span>;
      }
      return <UserNameCell userId={user.id} hideLink={true} />;
    },
    allUsersText
  );
}

export function useReportColumns(
  dimensions: string[],
  metrics: string[],
  dimensionOptions?: any[], // Keep for compatibility but not used currently
  metricOptions?: any[],
  onMetricClick?: (context: {
    metricId: string;
    metricLabel: string;
    metricValue: number;
    row: any;
  }) => void,
  /** Project ID for generating links in project-specific reports */
  projectId?: number | string,
  /** The period each date row covers; its label spells the period out. */
  dateGrouping: DateGrouping = "daily"
) {
  const t = useTranslations();
  const tCommon = useTranslations("common");
  const tReportsMetrics = useTranslations("reports.metrics");
  const locale = useLocale();
  const dateFnsLocale = getDateFnsLocale(locale);
  const columnHelper = createColumnHelper<any>();

  return useMemo(() => {
    // Shared by the leaf cell and the grouped row's single-value aggregate,
    // so a collapsed group shows the same localized label as its children
    // (the display objects carry the API's English names).
    const renderResultSourceValue = (value: any) => {
      if (value?.id === "MANUAL") {
        return <span>{t("common.fields.manual")}</span>;
      }
      if (value?.id === "AUTOMATED") {
        return <span>{t("common.fields.automated")}</span>;
      }
      return <span>{tCommon("access.none")}</span>;
    };
    const renderTriggerValue = (value: any) => {
      const triggerId = value?.id;
      const triggerKey =
        triggerId === "pull_request"
          ? "runs.impact.pull.label"
          : triggerId === "push"
            ? "reports.ui.impactAnalysis.triggerPush"
            : triggerId === "manual"
              ? "common.fields.manual"
              : null;
      return (
        <span>
          {triggerKey
            ? t(triggerKey as any)
            : value?.name || tCommon("labels.unknown")}
        </span>
      );
    };
    const renderIssueValue = (value: any) => {
      if (!value?.id) {
        return <span>{tCommon("access.none")}</span>;
      }
      return (
        <span className="line-clamp-2 break-words" title={value.name}>
          {value.name}
        </span>
      );
    };
    const renderRootCauseValue = (value: any) => {
      // The "None" group mixes manual results, passing results and
      // unclassified failures — the badge's own "unclassified" fallback
      // would misname it, so render a plain localized None instead.
      if (!value?.id) {
        return <span>{tCommon("access.none")}</span>;
      }
      return (
        <ClassificationBadge
          classification={{
            id: value.id,
            name: value.name,
            color: value.color ? { value: value.color } : null,
          }}
        />
      );
    };

    const renderOutcomeValue = (value: any) => (
      <span>
        {value?.id === "true"
          ? t("common.fields.success")
          : value?.id === "false"
            ? t("reports.metrics.failed")
            : value?.name || tCommon("labels.unknown")}
      </span>
    );
    // Dimensions with no display of their own show the name on the row; the
    // accessor only exposes the id.
    const renderNamedValue = (value: any) => {
      if (value && typeof value === "object") {
        const isNone = value.id === null && value.name === "None";
        return (
          <span>
            {isNone
              ? tCommon("access.none")
              : value.name || value.title || tCommon("labels.unknown")}
          </span>
        );
      }
      return <span>{value || tCommon("labels.unknown")}</span>;
    };

    const columns: any[] = [];

    // Add dimension columns
    dimensions.forEach((dimensionId) => {
      const labelKey = DIMENSION_LABEL_KEYS[dimensionId];
      const label = labelKey ? t(labelKey as any) : dimensionId;
      const helpKey = getDimensionHelpKey(dimensionId);

      // Most dimensions return objects, so we need a custom accessor for proper grouping
      // The accessor should return a primitive value (string/number) for comparison
      const accessor = (row: any) => {
        const value = row[dimensionId];

        // Handle null/undefined
        if (!value) return null;

        // If already a primitive, return as-is
        if (typeof value === "string" || typeof value === "number")
          return value;

        // For objects, try to get a unique identifier
        if (typeof value === "object") {
          // For date objects
          if (value instanceof Date) return value.getTime();

          // For objects with id property (most common case)
          if ("id" in value) {
            // Special handling for "None" values that have id: null
            if (value.id === null && value.name === "None") {
              return "$$none$$"; // Special marker for None values
            }
            return value.id;
          }

          // For objects with name property (fallback)
          if ("name" in value) return value.name;

          // For template objects with templateName property
          if ("templateName" in value) return value.templateName;

          // For date dimensions with executedAt or createdAt
          if ("executedAt" in value) return value.executedAt;
          if ("createdAt" in value) return value.createdAt;
        }

        // Fallback to string representation
        return String(value);
      };

      columns.push(
        columnHelper.accessor(accessor, {
          id: dimensionId,
          header: () => (
            <div className="flex items-center gap-2">
              <span>{label}</span>
              {helpKey && helpKey.trim() !== "" && (
                <HelpPopover helpKey={helpKey} />
              )}
            </div>
          ),
          enableSorting: true,
          enableGrouping: true,
          // Explicit so grouped rows always render this column's
          // aggregatedCell: TanStack v9 treats a cell as aggregated only when
          // the column HAS an aggregation fn, and the auto fn is inferred
          // from the first row's accessor value — present for numeric ids
          // but absent for string group keys (trigger, source, priority,
          // result source), which otherwise fall back to the plain cell and
          // show the first child's value instead of "Multiple Values".
          aggregationFn: "unique",
          cell: (info) => {
            const value = info.getValue();

            // Handle different dimension types with simplified display
            switch (dimensionId) {
              case "user":
              case "creator":
              case "assignedTo": {
                // Get the full assignedTo object from the row data
                const assignedToData = info.row.original[dimensionId];

                // Extract userId from the dimension value or assignedToData
                let userId: string | undefined;
                let userName: string | undefined;

                // Handle different value formats
                if (assignedToData && typeof assignedToData === "object") {
                  // If we have the full object from the API
                  userId = assignedToData.id;
                  userName = assignedToData.name;
                } else if (typeof value === "string") {
                  // If value is already a string ID
                  userId = value;
                } else if (
                  value &&
                  typeof value === "object" &&
                  "id" in value
                ) {
                  // If value is an object with an id property
                  userId = value.id;
                  userName = value.name;
                } else {
                  // Try to get it from the row as fallback
                  userId = getUserIdFromRow(info.row);
                }

                // Ensure userId is a string, not an object
                if (userId && typeof userId !== "string") {
                  console.error("Invalid userId type:", typeof userId, userId);
                  userId = undefined;
                }

                // Handle None/null case
                if (!userId) {
                  // Check if the name is "None" from the API and translate it
                  const displayName =
                    userName === "None" ? tCommon("access.none") : userName;
                  return <span>{displayName || tCommon("access.none")}</span>;
                }

                return <UserNameCell userId={userId} hideLink={true} />;
              }
              case "status": {
                // Get the full status object from the row data
                const statusData = info.row.original[dimensionId];
                return (
                  <StatusDisplay
                    name={statusData?.name || tCommon("labels.unknown")}
                    color={statusData?.color}
                  />
                );
              }
              case "date":
                // Check for executedAt first (most common), then other date fields
                const dateValue =
                  value?.executedAt || value?.createdAt || value;

                // Ensure we have a valid date string
                if (!dateValue || dateValue === "Invalid Date") {
                  return <span>-</span>;
                }

                // The backend keys the row by the UTC start of its period;
                // the label spells out the day/week/month/quarter/year.
                const label = formatReportPeriod(
                  dateValue,
                  dateGrouping,
                  locale
                );
                if (!label) return <span>-</span>;
                return <span className="whitespace-nowrap">{label}</span>;
              case "project": {
                // Get the full project object from the row data
                const projectData = info.row.original[dimensionId];
                return (
                  <span className="font-medium">
                    {projectData?.name ||
                      projectData?.title ||
                      tCommon("labels.unknown")}
                  </span>
                );
              }
              case "state": {
                // Get the full state object from the row data
                const stateData = info.row.original[dimensionId];

                // Handle workflow state with icon and color
                if (!stateData || typeof stateData !== "object") {
                  return <span>-</span>;
                }

                // Transform the API response to match WorkflowStateDisplay's expected structure
                // API returns: { name: string, icon: string, color: string }
                // WorkflowStateDisplay expects: { name: string, icon: { name: string }, color: { value: string } }
                const transformedState = {
                  name: stateData.name,
                  icon: { name: stateData.icon },
                  color: { value: stateData.color },
                };

                return (
                  <WorkflowStateDisplay state={transformedState} size="sm" />
                );
              }
              case "source":
                // Translate source values
                const sourceValue = value?.name || value;
                if (sourceValue === "MANUAL") {
                  return <span>{t("common.fields.manual")}</span>;
                } else if (sourceValue === "JUNIT") {
                  return <span>{t("common.fields.JUNIT")}</span>;
                } else if (sourceValue === "API") {
                  return <span>{t("common.fields.API")}</span>;
                }
                return <span>{sourceValue || tCommon("labels.unknown")}</span>;
              case "template": {
                // Get the full template object from the row data
                const templateData = info.row.original[dimensionId];
                return (
                  <TemplateNameDisplay
                    name={
                      templateData?.name || templateData?.templateName || ""
                    }
                  />
                );
              }
              case "group": {
                // Get the group ID from the accessor
                const groupId = value;
                if (!groupId) {
                  return <span>{tCommon("labels.unknown")}</span>;
                }
                return <GroupNameCell groupId={String(groupId)} />;
              }
              case "configuration": {
                // Get the full object from the row data
                const configData = info.row.original[dimensionId];
                return <ConfigurationNameDisplay configuration={configData} />;
              }
              case "milestone": {
                // Get the full milestone object from the row data
                const milestoneData = info.row.original[dimensionId];
                if (!milestoneData || !milestoneData.id) {
                  return <span>{tCommon("labels.unknown")}</span>;
                }

                // Ensure milestoneType exists with proper structure
                const milestoneWithType = {
                  ...milestoneData,
                  milestoneType: milestoneData.milestoneType || { icon: null },
                };

                // Get project ID from the row if available
                const projectId =
                  info.row.original.projectId || info.row.original.project?.id;
                return (
                  <MilestoneIconAndName
                    milestone={milestoneWithType}
                    projectId={projectId}
                  />
                );
              }
              case "testRun": {
                // Get the full object from the row data
                const testRunData = info.row.original[dimensionId];
                return <TestRunNameDisplay testRun={testRunData} />;
              }
              case "testCase": {
                // Get the full object from the row data
                const testCaseData = info.row.original[dimensionId];
                // Get project ID from the row if available, or use the passed projectId for project-specific reports
                const rowProjectId =
                  info.row.original.projectId ||
                  info.row.original.project?.id ||
                  projectId;
                const testCaseId = testCaseData?.id;
                const testCaseName =
                  testCaseData?.name || tCommon("labels.unknown");
                const testCaseSource = testCaseData?.source || "MANUAL";
                const testCaseAutomated = testCaseData?.automated;
                const testCaseHasParameters = testCaseData?.hasParameters;
                const linkHref =
                  rowProjectId && testCaseId
                    ? `/projects/repository/${rowProjectId}/${testCaseId}`
                    : undefined;
                return (
                  <CaseDisplay
                    id={testCaseId}
                    name={testCaseName}
                    source={testCaseSource}
                    automated={testCaseAutomated}
                    hasParameters={testCaseHasParameters}
                    link={linkHref}
                    size="medium"
                    maxLines={2}
                  />
                );
              }
              case "folder": {
                // Get the full object from the row data
                const folderData = info.row.original[dimensionId];
                const folderProjectId =
                  info.row.original.projectId ||
                  info.row.original.project?.id ||
                  projectId;
                const folderId = folderData?.id;
                // Link to the repository with this folder selected (?node=).
                const folderLink =
                  folderProjectId && folderId != null
                    ? `/projects/repository/${folderProjectId}?node=${folderId}`
                    : undefined;
                return (
                  <FolderNameDisplay
                    folder={folderData}
                    maxLines={2}
                    link={folderLink}
                  />
                );
              }
              case "tag": {
                // Read the full object (the accessor only exposes the id).
                // Untagged cases group under a null "None" value; TagsDisplay
                // needs both id and name, so render "None" plainly there.
                const tagData = info.row.original[dimensionId];
                const tagName = tagData?.name;
                if (!tagData?.id || !tagName || tagName === "None") {
                  return <span>{tCommon("access.none")}</span>;
                }
                const tagProjectId =
                  info.row.original.projectId ||
                  info.row.original.project?.id ||
                  projectId;
                // Link to the project-scoped tag page.
                const tagLink = tagProjectId
                  ? `/projects/tags/${tagProjectId}/${tagData.id}`
                  : undefined;
                return (
                  <TagsDisplay id={tagData.id} name={tagName} link={tagLink} />
                );
              }
              case "role": {
                // Get the full object from the row data
                const roleData = info.row.original[dimensionId];
                return <RoleNameDisplay role={roleData} />;
              }
              case "session": {
                // Get the full object from the row data
                const sessionData = info.row.original[dimensionId];
                return (
                  <span className="flex items-center gap-1">
                    <Compass className="h-4 w-4" />
                    {sessionData?.name || tCommon("labels.unknown")}
                  </span>
                );
              }
              case "issueType": {
                // Get the full object from the row data
                const issueTypeData = info.row.original[dimensionId];
                return <IssueTypeNameDisplay issueType={issueTypeData} />;
              }
              case "issueTracker": {
                // Get the full object from the row data
                const issueTrackerData = info.row.original[dimensionId];
                return (
                  <span>
                    {issueTrackerData?.name || tCommon("labels.unknown")}
                  </span>
                );
              }
              case "priority": {
                // Get the full object from the row data
                const priorityData = info.row.original[dimensionId];
                const priorityName = priorityData?.name || priorityData;
                return <IssuePriorityDisplay priority={priorityName} />;
              }
              case "issueStatus": {
                // For issue tracking reports, issueStatus is the issue status
                const issueStatusData = info.row.original[dimensionId];
                const issueStatusName =
                  issueStatusData?.name || issueStatusData;
                return <IssueStatusDisplay status={issueStatusName} />;
              }
              case "issue":
                // Linked-issue dimension: "KEY: title" (built server-side);
                // cases with no linked issue group under a null "None".
                return renderIssueValue(info.row.original[dimensionId]);
              case "resultSource":
                // Group keys are the source strings; show localized labels.
                return renderResultSourceValue(info.row.original[dimensionId]);
              case "rootCause":
                // Failure-pattern root cause, as the triage pages badge it.
                return renderRootCauseValue(info.row.original[dimensionId]);
              case "trigger":
                // Group keys are the trigger ids; show the localized label.
                return renderTriggerValue(info.row.original[dimensionId]);
              case "codeRepository": {
                const repoData = info.row.original[dimensionId];
                return (
                  <span>{repoData?.name || tCommon("labels.unknown")}</span>
                );
              }
              case "outcome":
                return renderOutcomeValue(info.row.original[dimensionId]);
              default:
                return renderNamedValue(info.row.original[dimensionId]);
            }
          },
          aggregatedCell: (info) => {
            // A group whose children differ on this dimension says how many
            // rows it spans, so the totals beside it have a denominator.
            const multipleValuesLabel = t("common.fields.multipleValuesCount", {
              count: info.row.subRows.length,
            });

            // Special handling for user, creator, and assignedTo dimensions
            if (
              dimensionId === "user" ||
              dimensionId === "creator" ||
              dimensionId === "assignedTo"
            ) {
              return getAggregatedUserDisplay(
                info.row.subRows,
                (subRow) => {
                  const value = subRow.getValue(dimensionId);

                  // Handle special "None" marker
                  if (value === "$$none$$") {
                    return { id: null, name: "None" };
                  }

                  // For assignedTo, we need to get the full object from row.original
                  const fullValue = subRow.original[dimensionId];
                  if (
                    fullValue &&
                    typeof fullValue === "object" &&
                    "id" in fullValue
                  ) {
                    return fullValue;
                  }

                  // Handle different value formats
                  if (typeof value === "string") {
                    return { id: value, name: value };
                  } else if (
                    value &&
                    typeof value === "object" &&
                    "id" in value
                  ) {
                    return value;
                  } else {
                    // Try to get it from the row as fallback
                    const userId = getUserIdFromRow(subRow);
                    return userId ? { id: userId, name: userId } : null;
                  }
                },
                multipleValuesLabel,
                t
              );
            }

            // Special handling for status dimension
            if (dimensionId === "status") {
              return getAggregatedDimensionDisplay(
                info.row.subRows,
                (subRow) => subRow.original[dimensionId],
                (status) => (
                  <StatusDisplay
                    name={status?.name || tCommon("labels.unknown")}
                    color={status?.color}
                  />
                ),
                multipleValuesLabel
              );
            }

            // Special handling for date dimension
            if (dimensionId === "date") {
              return getAggregatedDimensionDisplay(
                info.row.subRows,
                (subRow) => {
                  const date = subRow.getValue(dimensionId);
                  return (
                    (date as any)?.executedAt ||
                    (date as any)?.createdAt ||
                    date
                  );
                },
                (dateValue) => {
                  const label = formatReportPeriod(
                    dateValue,
                    dateGrouping,
                    locale
                  );
                  if (!label) return "-";
                  return <span className="whitespace-nowrap">{label}</span>;
                },
                multipleValuesLabel
              );
            }

            // Special handling for state dimension
            if (dimensionId === "state") {
              return getAggregatedDimensionDisplay(
                info.row.subRows,
                (subRow) => subRow.original[dimensionId],
                (state) => {
                  if (!state || typeof state !== "object") return "-";
                  const transformedState = {
                    name: state.name,
                    icon: { name: state.icon },
                    color: { value: state.color },
                  };
                  return (
                    <WorkflowStateDisplay state={transformedState} size="sm" />
                  );
                },
                multipleValuesLabel
              );
            }

            // Special handling for source dimension
            if (dimensionId === "source") {
              return getAggregatedDimensionDisplay(
                info.row.subRows,
                (subRow) => subRow.getValue(dimensionId),
                (source) => {
                  const sourceValue = source?.name || source;
                  if (sourceValue === "MANUAL") {
                    return <span>{t("common.fields.manual")}</span>;
                  } else if (sourceValue === "JUNIT") {
                    return <span>{t("common.fields.JUNIT")}</span>;
                  } else if (sourceValue === "API") {
                    return <span>{t("common.fields.API")}</span>;
                  }
                  return (
                    <span>{sourceValue || tCommon("labels.unknown")}</span>
                  );
                },
                multipleValuesLabel
              );
            }

            // Result source, trigger and issue reuse their leaf renderers so
            // a single-value group shows the localized label, not the API's
            // English name.
            if (dimensionId === "resultSource") {
              return getAggregatedDimensionDisplay(
                info.row.subRows,
                (subRow) => subRow.original[dimensionId],
                renderResultSourceValue,
                multipleValuesLabel
              );
            }
            if (dimensionId === "trigger") {
              return getAggregatedDimensionDisplay(
                info.row.subRows,
                (subRow) => subRow.original[dimensionId],
                renderTriggerValue,
                multipleValuesLabel
              );
            }
            if (dimensionId === "issue") {
              return getAggregatedDimensionDisplay(
                info.row.subRows,
                (subRow) => subRow.original[dimensionId],
                renderIssueValue,
                multipleValuesLabel
              );
            }
            if (dimensionId === "outcome") {
              return getAggregatedDimensionDisplay(
                info.row.subRows,
                (subRow) => subRow.original[dimensionId],
                renderOutcomeValue,
                multipleValuesLabel
              );
            }
            if (dimensionId === "rootCause") {
              return getAggregatedDimensionDisplay(
                info.row.subRows,
                (subRow) => subRow.original[dimensionId],
                renderRootCauseValue,
                multipleValuesLabel
              );
            }

            // Special handling for template dimension
            if (dimensionId === "template") {
              return getAggregatedDimensionDisplay(
                info.row.subRows,
                (subRow) => subRow.original[dimensionId],
                (value) => (
                  <TemplateNameDisplay
                    name={value?.name || value?.templateName || ""}
                  />
                ),
                multipleValuesLabel
              );
            }

            // Special handling for group dimension
            if (dimensionId === "group") {
              return getAggregatedDimensionDisplay(
                info.row.subRows,
                (subRow) => subRow.getValue(dimensionId),
                (groupId) => {
                  if (!groupId) {
                    return <span>{tCommon("labels.unknown")}</span>;
                  }
                  return <GroupNameCell groupId={String(groupId)} />;
                },
                multipleValuesLabel
              );
            }

            // Special handling for configuration dimension
            if (dimensionId === "configuration") {
              return getAggregatedDimensionDisplay(
                info.row.subRows,
                (subRow) => subRow.original[dimensionId],
                (configData) => (
                  <ConfigurationNameDisplay configuration={configData} />
                ),
                multipleValuesLabel
              );
            }

            // Special handling for milestone dimension
            if (dimensionId === "milestone") {
              return getAggregatedDimensionDisplay(
                info.row.subRows,
                (subRow) => subRow.original[dimensionId],
                (milestoneData) => {
                  if (!milestoneData || !milestoneData.id) {
                    return <span>{tCommon("labels.unknown")}</span>;
                  }
                  // Try to get project ID from the first subrow that has it
                  const projectId =
                    info.row.subRows[0]?.original?.projectId ||
                    info.row.subRows[0]?.original?.project?.id;
                  return (
                    <MilestoneIconAndName
                      milestone={milestoneData}
                      projectId={projectId}
                    />
                  );
                },
                multipleValuesLabel
              );
            }

            // Special handling for testRun dimension
            if (dimensionId === "testRun") {
              return getAggregatedDimensionDisplay(
                info.row.subRows,
                (subRow) => subRow.original[dimensionId],
                (testRunData) => <TestRunNameDisplay testRun={testRunData} />,
                multipleValuesLabel
              );
            }

            // Special handling for testCase dimension
            if (dimensionId === "testCase") {
              return getAggregatedDimensionDisplay(
                info.row.subRows,
                (subRow) => subRow.original[dimensionId],
                (testCaseData) => {
                  // Try to get project ID from the first subrow, or use the passed projectId
                  const rowProjectId =
                    info.row.subRows[0]?.original?.projectId ||
                    info.row.subRows[0]?.original?.project?.id ||
                    projectId;
                  const testCaseId = testCaseData?.id;
                  const testCaseName =
                    testCaseData?.name || tCommon("labels.unknown");
                  const testCaseSource = testCaseData?.source || "MANUAL";
                  const testCaseAutomated = testCaseData?.automated;
                  const testCaseHasParameters = testCaseData?.hasParameters;
                  const linkHref =
                    rowProjectId && testCaseId
                      ? `/projects/repository/${rowProjectId}/${testCaseId}`
                      : undefined;
                  return (
                    <CaseDisplay
                      id={testCaseId}
                      name={testCaseName}
                      source={testCaseSource}
                      automated={testCaseAutomated}
                      hasParameters={testCaseHasParameters}
                      link={linkHref}
                      size="medium"
                      maxLines={2}
                    />
                  );
                },
                multipleValuesLabel
              );
            }

            // Generic aggregated cell for other dimensions
            return getAggregatedDimensionDisplay(
              info.row.subRows,
              (subRow) => subRow.original[dimensionId],
              renderNamedValue,
              multipleValuesLabel
            );
          },
          sortFn: (rowA, rowB) => {
            const aVal = rowA.getValue(dimensionId) as any;
            const bVal = rowB.getValue(dimensionId) as any;

            // Handle date sorting
            if (dimensionId === "date") {
              const aDate = new Date(
                aVal?.executedAt || aVal?.createdAt || aVal
              ).getTime();
              const bDate = new Date(
                bVal?.executedAt || bVal?.createdAt || bVal
              ).getTime();
              return aDate - bDate;
            }

            // Handle object sorting by name
            const aStr = aVal?.name || aVal?.title || String(aVal || "");
            const bStr = bVal?.name || bVal?.title || String(bVal || "");
            return aStr.localeCompare(bStr);
          },
          // Set column size based on dimension type
          ...(dimensionId === "testCase"
            ? { size: 500, minSize: 150, maxSize: 1500 }
            : dimensionId === "folder" ||
                dimensionId === "tag" ||
                dimensionId === "issue"
              ? { size: 400, minSize: 150, maxSize: 1500 }
              : {}),
        })
      );
    });

    // Add metric columns
    metrics.forEach((metricId) => {
      // Get translated metric label
      // Some metric labels live on shared keys (see METRIC_LABEL_KEYS).
      // Find the metric option to get the apiLabel
      const metricOption = metricOptions?.find((m) => m.value === metricId);
      const apiLabel = metricOption?.apiLabel;

      // A result field metric has no message of its own: its label is built
      // from the field's name when the options are loaded.
      const resultFieldMetric = parseResultFieldMetricId(metricId);
      const metricLabel = resultFieldMetric
        ? (metricOption?.label ?? metricId)
        : hasMessage(t, metricLabelKey(metricId))
          ? t(metricLabelKey(metricId) as any)
          : tReportsMetrics(metricId as any) || metricId;

      // Unit metadata wins; the id/label heuristics only classify metrics
      // that aren't in the units map (custom presets), so renaming a metric
      // cannot silently change how its values render.
      const unit = metricUnit(metricId);
      const isPercentMetric =
        unit !== undefined
          ? unit === "percent"
          : metricId.includes("Rate") ||
            metricId.includes("Percentage") ||
            metricLabel.includes("Rate") ||
            metricLabel.includes("%");
      const isDurationMetric =
        unit !== undefined
          ? unit === "seconds"
          : metricId.includes("Time") ||
            metricId.includes("Duration") ||
            metricId.includes("Elapsed") ||
            metricLabel.includes("Time") ||
            metricLabel.includes("Duration") ||
            metricLabel.includes("Elapsed");
      const isSecondsFormat =
        unit === "seconds" ||
        metricId === "avgElapsedTime" ||
        metricId === "avgElapsed" ||
        metricId === "totalElapsedTime" ||
        metricId === "averageElapsed";
      const isDateMetric =
        unit !== undefined
          ? unit === "date"
          : metricId === "lastActiveDate" || metricLabel.includes("Date");
      // Currency has no label heuristic — only the units map classifies it.
      const isCurrencyMetric = unit === "currency";
      // A plain number with decimals (a result field's figure).
      const isNumberMetric = unit === "number";
      const formatCurrency = (amount: number) =>
        amount.toLocaleString(locale, {
          style: "currency",
          currency: "USD",
          minimumFractionDigits: 2,
          // Per-group LLM costs are often fractions of a cent; two extra
          // digits keep them from collapsing to $0.00.
          maximumFractionDigits: 4,
        });

      // Get help key for this metric using the helper function
      const helpKey = getMetricHelpKey(metricId);

      // Map specific metric IDs to their labels used in the data
      // Use apiLabel if available, otherwise fall back to the hardcoded mapping
      const metricAccessor =
        apiLabel ||
        (metricId === "testResults"
          ? "Test Results Count"
          : metricId === "passRate"
            ? "Pass Rate (%)"
            : metricId === "avgElapsedTime"
              ? "Avg. Elapsed Time"
              : metricId === "totalElapsedTime"
                ? "Total Elapsed Time"
                : metricId === "testRuns"
                  ? "Test Runs Count"
                  : metricId === "testCases"
                    ? "Test Cases Count"
                    : metricLabel);

      columns.push(
        columnHelper.accessor((row) => row[metricAccessor], {
          id: metricId,
          header: () => (
            <div className="flex items-center gap-2">
              <span>{metricLabel}</span>
              {helpKey && helpKey.trim() !== "" && (
                <HelpPopover helpKey={helpKey} />
              )}
            </div>
          ),
          enableSorting: true,
          enableGrouping: false, // Metrics should not be groupable
          aggregationFn: "sum", // Default to sum for metrics
          aggregatedCell: (info) => {
            const subRows = info.row.subRows;
            if (!subRows || subRows.length === 0) {
              return info.getValue();
            }

            // The server sends a group's total where its rows do not add up
            // to it, such as a test run counted in two of them. Otherwise
            // the total is their sum.
            const exactTotal =
              subRows[0].original?.groupTotals?.[metricAccessor];
            const total: number =
              typeof exactTotal === "number"
                ? exactTotal
                : subRows.reduce((sum: number, subRow: any) => {
                    const value = subRow.getValue(metricId);
                    return sum + (typeof value === "number" ? value : 0);
                  }, 0);

            // The earliest "first" and the latest "last" of the group.
            if (isDateMetric) {
              const times = subRows
                .map((subRow: any) => subRow.getValue(metricId))
                .filter(Boolean)
                .map((value: any) => new Date(value).getTime());
              if (times.length === 0) return <span>-</span>;
              const time =
                metricId === "firstCaseCreated"
                  ? Math.min(...times)
                  : Math.max(...times);
              return (
                <RelativeTimeTooltip
                  date={new Date(time).toISOString()}
                  dateFnsLocale={dateFnsLocale}
                />
              );
            }

            // Spans overlap, so only the server can tell the group's span.
            // A report saved without it shows "—".
            if (SPAN_METRICS.has(metricId)) {
              const spans = subRows
                .map((subRow: any) => subRow.getValue(metricId))
                .filter((v: unknown): v is number => typeof v === "number");
              const span = exactTotal ?? (spans.length === 1 ? spans[0] : null);
              return (
                <span className="inline-flex items-center rounded-full px-2 py-1 text-xs font-bold">
                  {span ?? "\u2014"}
                </span>
              );
            }

            // A group's minimum and maximum follow from its rows. Its
            // average, median and percentile do not (the rows rest on
            // different numbers of results), so those show "—".
            if (isNumberMetric) {
              const values = subRows
                .map((subRow: any) => subRow.getValue(metricId))
                .filter((v: unknown): v is number => typeof v === "number");
              const figure = resultFieldMetric?.aggregate;
              const grouped =
                values.length === 0
                  ? null
                  : figure === "min"
                    ? Math.min(...values)
                    : figure === "max"
                      ? Math.max(...values)
                      : null;
              return (
                <span className="inline-flex items-center rounded-full px-2 py-1 text-xs font-bold">
                  {formatNumberMetric(grouped, locale)}
                </span>
              );
            }

            // The server sends a group's own rate. A report saved without it
            // averages the sub-rows that have one; a null rate means "no
            // population", so it neither counts as 0% nor dilutes the
            // average, and an all-null group shows "—".
            if (isPercentMetric) {
              const rates = subRows
                .map((subRow: any) => subRow.getValue(metricId))
                .filter((v: unknown): v is number => typeof v === "number");
              if (rates.length === 0) {
                return (
                  <span className="inline-flex items-center rounded-full px-2 py-1 text-xs font-bold">
                    {"\u2014"}
                  </span>
                );
              }
              const avg =
                typeof exactTotal === "number"
                  ? exactTotal
                  : rates.reduce((sum: number, v: number) => sum + v, 0) /
                    rates.length;
              return (
                <span className="inline-flex items-center rounded-full px-2 py-1 text-xs font-bold">
                  {avg.toFixed(1)}
                  {"%"}
                </span>
              );
            }

            // Time metrics total their children: for an average metric the
            // group row is the sum of the children's averages (one run of
            // all of them — the same figure as the chart's total line), so
            // it carries a Σ marker and a tooltip since the header says
            // "Avg.". A total metric's sum needs no marker.
            if (isDurationMetric) {
              const isAverage =
                metricId.toLowerCase().includes("avg") ||
                metricId.toLowerCase().includes("average") ||
                metricLabel.toLowerCase().includes("avg") ||
                metricLabel.toLowerCase().includes("average");

              if (total === 0) {
                return (
                  <span className="inline-flex items-center rounded-full bg-primary/10 px-2 py-1 text-xs font-bold text-primary">
                    -
                  </span>
                );
              }

              const humanReadableDuration = toHumanReadable(total, {
                isSeconds: isSecondsFormat,
                locale: locale,
                largest: 2,
                round: true,
              });
              if (!isAverage) {
                return (
                  <span className="inline-flex items-center rounded-full bg-primary/10 px-2 py-1 text-xs font-bold text-primary">
                    {humanReadableDuration}
                  </span>
                );
              }
              return (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span
                      className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-1 text-xs font-bold text-primary"
                      data-testid="grouped-duration-total"
                    >
                      <span aria-hidden="true">{"Σ"}</span>
                      {humanReadableDuration}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>
                    {t("reports.ui.groupedTotal", { count: subRows.length })}
                  </TooltipContent>
                </Tooltip>
              );
            }

            // Average steps, to 2 decimal places: the group's own average, or
            // the average of its rows for a report saved without one.
            if (
              metricId === "averageSteps" ||
              metricId === "avgStepsPerCase" ||
              metricLabel.includes("Average Steps per Case") ||
              metricLabel.includes("Avg. Steps per Case")
            ) {
              const avg =
                typeof exactTotal === "number"
                  ? exactTotal
                  : total / subRows.length;
              return (
                <span className="inline-flex items-center rounded-full px-2 py-1 text-xs font-bold">
                  {avg.toFixed(2)}
                </span>
              );
            }

            if (isCurrencyMetric) {
              return (
                <span className="inline-flex items-center rounded-full px-2 py-1 text-xs font-bold">
                  {formatCurrency(total)}
                </span>
              );
            }

            // Default numeric display - show sum
            return (
              <span className="inline-flex items-center rounded-full px-2 py-1 text-xs font-bold">
                {total}
              </span>
            );
          },
          cell: (info) => {
            const value = info.getValue();
            const numericValue = typeof value === "number" ? value : 0;

            // Create click handler for drill-down
            const handleClick = () => {
              if (onMetricClick && numericValue >= 0) {
                onMetricClick({
                  metricId,
                  metricLabel,
                  metricValue: numericValue,
                  row: info.row.original,
                });
              }
            };

            // Handle different metric types with simplified display
            if (isPercentMetric) {
              // Null means "no population" (nothing ran) — render "—" so it
              // can't be mistaken for an all-failed 0%.
              if (value === null || value === undefined) {
                return (
                  <span className="inline-flex items-center rounded-full px-2 py-1 text-xs font-medium">
                    {"\u2014"}
                  </span>
                );
              }
              const percentage = typeof value === "number" ? value : 0;
              const isClickable = onMetricClick && percentage >= 0;

              return (
                <span
                  className={`inline-flex items-center rounded-full px-2 py-1 text-xs font-medium ${
                    isClickable
                      ? "cursor-pointer text-primary hover:underline"
                      : ""
                  }`}
                  onClick={isClickable ? handleClick : undefined}
                >
                  {percentage.toFixed(1)}
                  {"%"}
                </span>
              );
            }

            if (isDurationMetric) {
              const timeValue = typeof value === "number" ? value : 0;

              // Display "-" for zero duration values
              if (timeValue === 0) {
                return (
                  <span className="inline-flex items-center rounded-full bg-primary/10 px-2 py-1 text-xs font-medium text-primary">
                    -
                  </span>
                );
              }

              const humanReadableDuration = toHumanReadable(timeValue, {
                isSeconds: isSecondsFormat,
                locale: locale,
                largest: 2,
                round: true,
              });

              const isClickable = onMetricClick && timeValue > 0;

              return (
                <span
                  className={`inline-flex items-center rounded-full bg-primary/10 px-2 py-1 text-xs font-medium ${
                    isClickable
                      ? "cursor-pointer text-primary hover:underline"
                      : "text-primary"
                  }`}
                  onClick={isClickable ? handleClick : undefined}
                >
                  {humanReadableDuration}
                </span>
              );
            }

            if (isNumberMetric) {
              // Null means no result in the group has a value.
              const hasValue = typeof value === "number";
              const isClickable = onMetricClick && hasValue;
              return (
                <span
                  className={`inline-flex items-center rounded-full px-2 py-1 text-xs font-medium ${
                    isClickable
                      ? "cursor-pointer text-primary hover:underline"
                      : ""
                  }`}
                  onClick={
                    isClickable
                      ? () =>
                          onMetricClick({
                            metricId,
                            metricLabel,
                            metricValue: value as number,
                            row: info.row.original,
                          })
                      : undefined
                  }
                >
                  {formatNumberMetric(value, locale)}
                </span>
              );
            }

            if (isDateMetric) {
              return value ? (
                <RelativeTimeTooltip
                  date={value}
                  dateFnsLocale={dateFnsLocale}
                />
              ) : (
                <span>-</span>
              );
            }

            if (isCurrencyMetric) {
              const isClickable = onMetricClick && numericValue > 0;
              return (
                <span
                  className={`inline-flex items-center rounded-full px-2 py-1 text-xs font-medium ${
                    isClickable
                      ? "cursor-pointer text-primary hover:underline"
                      : ""
                  }`}
                  onClick={isClickable ? handleClick : undefined}
                >
                  {formatCurrency(numericValue)}
                </span>
              );
            }

            // Format averageSteps to 2 decimal places
            if (
              metricId === "averageSteps" ||
              metricId === "avgStepsPerCase" ||
              metricLabel.includes("Average Steps per Case") ||
              metricLabel.includes("Avg. Steps per Case")
            ) {
              const isClickable = onMetricClick && numericValue > 0;
              return (
                <span
                  className={`inline-flex items-center rounded-full px-2 py-1 text-xs font-medium ${
                    isClickable
                      ? "cursor-pointer text-primary hover:underline"
                      : ""
                  }`}
                  onClick={isClickable ? handleClick : undefined}
                >
                  {numericValue.toFixed(2)}
                </span>
              );
            }

            // Default numeric display
            const isClickable = onMetricClick && numericValue > 0;
            return (
              <span
                className={`inline-flex items-center rounded-full px-2 py-1 text-xs font-medium ${
                  isClickable
                    ? "cursor-pointer text-primary hover:underline"
                    : ""
                }`}
                onClick={isClickable ? handleClick : undefined}
              >
                {numericValue}
              </span>
            );
          },
          sortFn: (rowA, rowB) => {
            const aVal = Number(rowA.getValue(metricId)) || 0;
            const bVal = Number(rowB.getValue(metricId)) || 0;
            return aVal - bVal;
          },
        })
      );
    });

    return columns;
  }, [
    dimensions,
    metrics,
    metricOptions,
    columnHelper,
    locale,
    dateFnsLocale,
    t,
    tCommon,
    tReportsMetrics,
    onMetricClick,
    projectId,
    dateGrouping,
  ]);
}
