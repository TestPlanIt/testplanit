import { bucketDateIso, type DateGrouping } from "~/lib/reports/dateGrouping";
import type { DbClient } from "~/lib/zenstack";
import { DEFECT_SCOPE_WHERE } from "~/lib/services/issueRoleScope";
import { queryEngagementUserIds } from "~/lib/engagementUserIdsQuery";
import { queryProjectRelevantIssueIds } from "~/lib/projectIssueIdsQuery";
import {
  buildFolderAncestorMap,
  groupResults,
  type GroupingOptions,
} from "~/utils/reportGrouping";
import { copyRowRecords, keepRowRecords } from "~/utils/reportGroupTotals";
import {
  NUMERIC_RESULT_FIELD_TYPES,
  parseResultFieldMetricId,
  parseResultFieldNumber,
  RESULT_FIELD_AGGREGATES,
  resultFieldMetricId,
  resultFieldMetricLabel,
  summarizeResultFieldValues,
  type ResultFieldAggregate,
} from "~/utils/resultFieldMetrics";
import {
  buildDateFilter,
  engagementUserSelect,
  fetchEngagementExecutionRows,
  fetchJunitResultRows,
  groupEngagementRows,
  junitResultWhere,
  manualResultWhere,
  RESULT_SOURCE_AUTOMATED,
  RESULT_SOURCE_MANUAL,
  runImpactSelectFor,
  tagManualResultRows,
} from "~/utils/resultUnion";

// Re-export: the date-filter helper predates the union module and many
// callers import it from here.
export { buildDateFilter } from "~/utils/resultUnion";

/**
 * Project-scoped issue population for the issue-tracking report: issues
 * filed under the project directly PLUS issues linked to the project's
 * cases, runs, sessions, and results. Fetching by id keeps the query off
 * the correlated-EXISTS path (see lib/projectIssueIds.ts). Runs the union
 * on the passed db — this module is bundled into client components, so it
 * must never import the server-only prisma stack.
 */
async function findProjectIssues(
  db: DbClient,
  projectId: number,
  args: { where?: Record<string, any> } & Record<string, any> = {}
) {
  const relevantIssueIds = await queryProjectRelevantIssueIds(
    db,
    Number(projectId)
  );
  if (relevantIssueIds.length === 0) return [];
  const { where, ...rest } = args;
  return db.issue.findMany({
    where: {
      id: { in: relevantIssueIds },
      isDeleted: false,
      ...DEFECT_SCOPE_WHERE,
      ...(where ?? {}),
    },
    ...rest,
  });
}

/**
 * Conditional `select` fragment for the executed case, included only when a
 * dimension needs case-level data (folder, tag, issue, or the case id). Tag
 * and issue are many-to-many joins; folder is a scalar FK on the case.
 */
function caseSelectFor(groupBy: string[]) {
  const needsFolder = groupBy.includes("folderId");
  const needsTag = groupBy.includes("tagId");
  const needsIssue = groupBy.includes("issueId");
  const needsCaseId =
    groupBy.includes("testRunCaseId") || groupBy.includes("repositoryCaseId");
  if (!needsFolder && !needsTag && !needsIssue && !needsCaseId) return {};
  return {
    testRunCase: {
      select: {
        repositoryCaseId: true,
        ...(needsFolder || needsTag || needsIssue
          ? {
              repositoryCase: {
                select: {
                  ...(needsFolder ? { folderId: true } : {}),
                  ...(needsTag
                    ? {
                        caseTags: {
                          where: { tag: { isDeleted: false } },
                          select: { tagId: true },
                        },
                      }
                    : {}),
                  ...(needsIssue
                    ? {
                        caseIssues: {
                          where: { issue: { isDeleted: false } },
                          select: { issueId: true },
                        },
                      }
                    : {}),
                },
              },
            }
          : {}),
      },
    },
  };
}

/**
 * Impact analyses shaped like execution rows so `groupResults` can bucket
 * them with the shared dimensions: date = when the analysis started, user =
 * who started it, run = the run it composed, trigger and repository = its
 * own. Status, case, folder and tag groupings do not apply and land in the
 * "unknown" bucket.
 */
export async function fetchImpactAnalysisRows(
  db: DbClient,
  projectId: number | undefined,
  isProjectSpecific: boolean,
  filters?: { startDate?: string; endDate?: string },
  opts: { withRunCases?: boolean } = {}
) {
  const rows = await db.impactAnalysis.findMany({
    where: {
      isDeleted: false,
      ...(isProjectSpecific && projectId
        ? { projectId: Number(projectId) }
        : { project: { isDeleted: false } }),
      ...buildDateFilter(filters, "createdAt"),
    },
    select: {
      id: true,
      createdAt: true,
      createdById: true,
      projectId: true,
      configId: true,
      trigger: true,
      testRunId: true,
      pinnedCaseCount: true,
      affectedCaseCount: true,
      testRun: {
        select: {
          configId: true,
          milestoneId: true,
          ...(opts.withRunCases
            ? {
                testCases: {
                  where: { isDeleted: false },
                  select: {
                    status: {
                      select: { isFailure: true, isCompleted: true },
                    },
                  },
                },
              }
            : {}),
        },
      },
    },
  });
  return rows.map((a: any) => {
    const runCases: Array<{
      status: { isFailure: boolean; isCompleted: boolean } | null;
    }> = a.testRun?.testCases ?? [];
    return {
      analysisId: a.id,
      executedAt: a.createdAt,
      createdAt: a.createdAt,
      executedById: a.createdById,
      statusId: null,
      testRunId: a.testRunId,
      testRun: {
        projectId: a.projectId,
        configId: a.testRun?.configId ?? null,
        milestoneId: a.testRun?.milestoneId ?? null,
        impactAnalyses: [{ trigger: a.trigger, configId: a.configId }],
      },
      selectedCount: a.pinnedCaseCount + a.affectedCaseCount,
      selectedExecuted: runCases.filter((c) => c.status?.isCompleted).length,
      selectedFailed: runCases.filter((c) => c.status?.isFailure).length,
    };
  });
}

/**
 * `select` for repository-stats rows (the case is the row). Always carries the
 * scalar dimension columns; tags only when grouping by tag; metric-specific
 * fields (e.g. `automated`, `steps`) come in via `extra`.
 */
function repositoryCaseSelect(
  groupBy: string[],
  extra: Record<string, any> = {}
) {
  return {
    id: true,
    projectId: true,
    templateId: true,
    creatorId: true,
    stateId: true,
    source: true,
    folderId: true,
    createdAt: true,
    ...(groupBy.includes("tagId")
      ? {
          caseTags: {
            where: { tag: { isDeleted: false } },
            select: { tagId: true },
          },
        }
      : {}),
    ...(groupBy.includes("issueId")
      ? {
          caseIssues: {
            where: { issue: { isDeleted: false } },
            select: { issueId: true },
          },
        }
      : {}),
    ...extra,
  };
}

/**
 * Display label for an issue in report rows and pickers: key + title, the
 * way the issue managers render them (`${externalKey || name}: ${title}`).
 */
function issueDisplayLabel(issue: {
  name?: string | null;
  title?: string | null;
  externalKey?: string | null;
}): string {
  const key = issue.externalKey || issue.name || "";
  if (!issue.title || issue.title === key) return key;
  return key ? `${key}: ${issue.title}` : issue.title;
}

/**
 * The Issue dimension shared by the test-execution and repository-stats
 * registries: groups rows by the issues linked to the (executed) case, so
 * "cases per ticket" and "executions per ticket" read straight off the
 * report. Fans out like tag — a case linked to two issues counts in both
 * groups — and unlinked cases land in a null "None" group. Deliberately NOT
 * defect-scoped: coverage questions are usually asked of requirement-typed
 * issues (stories), so every linked issue participates regardless of role.
 */
function createCaseIssueDimension(isProjectSpecific: boolean) {
  const issueSelect = {
    id: true,
    name: true,
    title: true,
    externalKey: true,
    status: true,
    issueTypeName: true,
    issueTypeIconUrl: true,
  };
  // Only issues linked to at least one live case in scope can produce a
  // group, so the value list stays bounded by the link table.
  const linkedIssueWhere = (projectId?: number) => ({
    isDeleted: false,
    caseIssues: {
      some: {
        case: {
          ...(isProjectSpecific && projectId
            ? { projectId: Number(projectId) }
            : {}),
          isDeleted: false,
        },
      },
    },
  });
  const toOption = (issue: any) => ({
    ...issue,
    name: issueDisplayLabel(issue),
  });
  return {
    id: "issue",
    label: "Issue",
    getValues: async (db: DbClient, projectId?: number) => {
      const issues = await db.issue.findMany({
        where: linkedIssueWhere(projectId),
        select: issueSelect,
        orderBy: { name: "asc" },
      });
      return issues.map(toOption);
    },
    groupBy: "issueId",
    // Dedicated picker lookup with DB-side search and pagination (linked
    // issues can run to thousands).
    filterValues: async (
      db: DbClient,
      projectId: number | undefined,
      opts: { search?: string; ids?: string[]; skip: number; take: number }
    ) => {
      const where = {
        ...(opts.ids ? { id: { in: opts.ids.map(Number) } } : {}),
        ...(opts.search
          ? {
              OR: [
                {
                  name: {
                    contains: opts.search,
                    mode: "insensitive" as const,
                  },
                },
                {
                  title: {
                    contains: opts.search,
                    mode: "insensitive" as const,
                  },
                },
                {
                  externalKey: {
                    contains: opts.search,
                    mode: "insensitive" as const,
                  },
                },
              ],
            }
          : {}),
        ...linkedIssueWhere(projectId),
      };
      const [issues, total] = await Promise.all([
        db.issue.findMany({
          where,
          select: issueSelect,
          orderBy: { name: "asc" },
          skip: opts.skip,
          take: opts.take,
        }),
        db.issue.count({ where }),
      ]);
      return { results: issues.map(toOption), total };
    },
    join: {},
    display: (val: any) => ({
      name: val.name,
      id: val.id,
      externalKey: val.externalKey,
      title: val.title,
      status: val.status,
      issueTypeName: val.issueTypeName,
      issueTypeIconUrl: val.issueTypeIconUrl,
    }),
  };
}

/**
 * The per-request grouping options for `groupResults`: the date dimension's
 * calendar period, and the folder ancestor map when, and only when, the
 * folder dimension is grouped with descendants enabled.
 */
async function folderGroupingOptions(
  db: DbClient,
  projectId: number | undefined,
  isProjectSpecific: boolean,
  groupBy: string[],
  filters?: { folderIncludeDescendants?: boolean; dateGrouping?: DateGrouping }
): Promise<GroupingOptions> {
  const options: GroupingOptions = {};
  if (filters?.dateGrouping) {
    options.dateGrouping = filters.dateGrouping;
  }
  if (groupBy.includes("folderId") && filters?.folderIncludeDescendants) {
    options.folderAncestors = await buildFolderAncestorMap(
      db,
      projectId,
      isProjectSpecific
    );
  }
  return options;
}

// Helper to generate a human-readable summary
export function getReportSummary(
  dimensions: any[],
  metrics: any[],
  t?: (key: string) => string
) {
  if (dimensions.length === 0 || metrics.length === 0) return null;
  const andText = t ? t("common.and") : "and";
  const groupedByText = t ? t("common.groupedBy") : "grouped by";
  const joinWithAnd = (arr: string[]) =>
    arr.length < 2
      ? arr.join("")
      : arr.slice(0, -1).join(", ") + ` ${andText} ` + arr[arr.length - 1];
  const dimLabels = joinWithAnd(dimensions.map((d) => d.label));
  const metricLabels = joinWithAnd(metrics.map((m) => m.label));
  return `${metricLabels} ${groupedByText} ${dimLabels}`;
}

// Helper to get the userId from the row for the User column
export function getUserIdFromRow(row: any) {
  // Try common keys for direct userId
  const directUserId =
    row?.original?.userId || row?.original?.UserId || row?.original?.id;

  if (directUserId) {
    return directUserId;
  }

  // Check user/User properties
  const userValue = row?.original?.user || row?.original?.User;
  if (userValue) {
    // If it's an object with an id property, return the id
    if (typeof userValue === "object" && userValue.id) {
      return userValue.id;
    }
    // If it's a string, return it directly
    if (typeof userValue === "string") {
      return userValue;
    }
  }

  // Fall back to checking name properties
  return row?.original?.name || row?.original?.Name;
}

// Helper for DraggableList: convert dimension options to DraggableField
export function dimensionToDraggableField(dim: any): {
  id: string;
  label: string;
  apiLabel?: string;
} {
  return {
    id: String(dim.value),
    label: dim.label,
    apiLabel: dim.apiLabel,
  };
}

export function draggableFieldToDimension(field: any): {
  value: string;
  label: string;
  apiLabel?: string;
} {
  return {
    value: String(field.id),
    label: field.label,
    apiLabel: field.apiLabel,
  };
}

// Sort results helper
export function getSortValue(row: any, column: string) {
  let value = row[column];

  // Handle nested objects
  if (typeof value === "object" && value !== null) {
    if (value.name) value = value.name;
    else if (value.id) value = value.id;
    else value = String(value);
  }

  // Handle dates
  if (column.includes("At") || column.includes("date")) {
    return new Date(value).getTime();
  }

  // Handle numbers
  if (typeof value === "number") return value;

  // Handle strings
  return String(value || "").toLowerCase();
}

// Source display information helper
export function getSourceDisplayInfo(sourceName: string) {
  const sourceMap: Record<string, { icon: string; color: string }> = {
    MANUAL: { icon: "user", color: "#3b82f6" },
    API: { icon: "globe", color: "#10b981" },
    IMPORT: { icon: "upload", color: "#f59e0b" },
    JUNIT: { icon: "beaker", color: "#8b5cf6" },
  };
  return sourceMap[sourceName] || { icon: "help-circle", color: "#6b7280" };
}

// Shared dimension registry factory
export function createTestExecutionDimensionRegistry(
  isProjectSpecific: boolean = true
) {
  return {
    project: !isProjectSpecific
      ? {
          id: "project",
          label: "Project",
          getValues: async (db: DbClient, _projectId?: number) => {
            const projects = await db.projects.findMany({
              where: {
                isDeleted: false,
                testRuns: {
                  some: {
                    isDeleted: false,
                  },
                },
              },
              select: { id: true, name: true },
              orderBy: { name: "asc" },
            });
            return projects;
          },
          groupBy: "projectId",
          join: { testRun: { select: { project: true } } },
          display: (val: any) => ({ name: val.name, id: val.id }),
        }
      : undefined,
    status: {
      id: "status",
      label: "Status",
      getValues: async (db: DbClient, projectId?: number) => {
        const runScope = {
          ...(isProjectSpecific && projectId
            ? { projectId: Number(projectId) }
            : {}),
          isDeleted: false,
        };
        const statuses = await db.status.findMany({
          where: {
            // Untested rows are placeholders, not executions — every
            // result-level metric excludes them, so the filter value would
            // always produce an empty report.
            systemName: { not: "untested" },
            OR: [
              { testRunResults: { some: { testRun: runScope } } },
              // Statuses used only by automated (JUnit) results
              {
                junitTestResults: {
                  some: { testSuite: { testRun: runScope } },
                },
              },
            ],
          },
          select: { id: true, name: true, color: { select: { value: true } } },
          orderBy: { name: "asc" },
        });
        return statuses;
      },
      groupBy: "statusId",
      join: { status: true },
      display: (val: any) => ({
        name: val?.name ?? "None",
        color: val?.color?.value ?? "#6b7280", // Default gray color for "None" status
        id: val?.id ?? null, // Changed from 0 to null
      }),
    },
    user: {
      id: "user",
      label: "Executor",
      getValues: async (db: DbClient, projectId?: number) => {
        const runScope = {
          ...(isProjectSpecific && projectId
            ? { projectId: Number(projectId) }
            : {}),
          isDeleted: false,
        };
        const users = await db.user.findMany({
          where: {
            isDeleted: false,
            OR: [
              { testRunResults: { some: { testRun: runScope } } },
              // Users who only submitted automated (JUnit) results
              {
                junitTestResults: {
                  some: { testSuite: { testRun: runScope } },
                },
              },
            ],
          },
          select: { id: true, name: true, email: true },
          orderBy: { name: "asc" },
        });
        return users;
      },
      groupBy: "executedById",
      join: { executedBy: true },
      display: (val: any) => ({ name: val.name, id: val.id, email: val.email }),
    },
    configuration: {
      id: "configuration",
      label: "Configuration",
      getValues: async (db: DbClient, projectId?: number) => {
        const configurations = await db.configurations.findMany({
          where: {
            testRuns: {
              some: {
                ...(isProjectSpecific && projectId
                  ? { projectId: Number(projectId) }
                  : {}),
                isDeleted: false,
              },
            },
          },
          select: { id: true, name: true },
          orderBy: { name: "asc" },
        });
        return configurations;
      },
      groupBy: "configId",
      join: { testRun: { select: { configuration: true } } },
      display: (val: any) => ({
        name: val.name,
        id: val.id,
      }),
    },
    date: {
      id: "date",
      label: "Execution Date",
      getValues: async (
        db: DbClient,
        projectId?: number,
        filters?: { startDate?: string; endDate?: string }
      ) => {
        const dates = await db.testRunResults.findMany({
          where: {
            testRun: {
              ...(isProjectSpecific && projectId
                ? { projectId: Number(projectId) }
                : {}),
              isDeleted: false,
            },
            ...buildDateFilter(filters, "executedAt"),
          },
          select: { executedAt: true },
          distinct: ["executedAt"],
          orderBy: { executedAt: "asc" },
        });

        const datesByDay = dates.reduce((acc: any, curr: any) => {
          const day = new Date(curr.executedAt);
          day.setUTCHours(0, 0, 0, 0);
          const dayStr = day.toISOString();
          if (!acc[dayStr]) {
            acc[dayStr] = day.toISOString();
          }
          return acc;
        }, {});

        return Object.values(datesByDay).map((d: any) => ({
          executedAt: d,
        }));
      },
      groupBy: "executedAt",
      join: {},
      display: (val: any) => {
        const date = new Date(val.executedAt);
        date.setUTCHours(0, 0, 0, 0);
        return { executedAt: date.toISOString() };
      },
    },
    testRun: {
      id: "testRun",
      label: "Test Run",
      getValues: async (db: DbClient, projectId?: number) => {
        const testRuns = await db.testRuns.findMany({
          where: {
            ...(isProjectSpecific && projectId
              ? { projectId: Number(projectId) }
              : {}),
            isDeleted: false,
          },
          select: { id: true, name: true },
          orderBy: { name: "asc" },
        });
        return testRuns;
      },
      groupBy: "testRunId",
      join: { testRun: true },
      display: (val: any) => ({ name: val.name, id: val.id }),
    },
    testCase: {
      id: "testCase",
      label: "Test Case",
      // Grouped by REPOSITORY case, not run-case instance: one row/series
      // per case across every run, and it covers JUnit results that were
      // matched to a case without ever being added to a run's case list
      // (those have no TestRunCases record at all).
      getValues: async (db: DbClient, projectId?: number) => {
        const runScope = {
          ...(isProjectSpecific && projectId
            ? { projectId: Number(projectId) }
            : {}),
          isDeleted: false,
        };
        const cases = await db.repositoryCases.findMany({
          where: {
            OR: [
              { testRunCases: { some: { testRun: runScope } } },
              {
                junitResults: {
                  some: { testSuite: { testRun: runScope } },
                },
              },
            ],
          },
          select: {
            id: true,
            name: true,
            isDeleted: true,
            source: true,
            automated: true,
            hasParameters: true,
          },
          orderBy: { id: "asc" },
        });
        return cases;
      },
      groupBy: "repositoryCaseId",
      // Dedicated picker lookup with DB-side search and pagination (the
      // full executed-case list is too large to ship per keystroke).
      filterValues: async (
        db: DbClient,
        projectId: number | undefined,
        opts: { search?: string; ids?: string[]; skip: number; take: number }
      ) => {
        const runScope = {
          ...(isProjectSpecific && projectId
            ? { projectId: Number(projectId) }
            : {}),
          isDeleted: false,
        };
        const where = {
          ...(opts.ids ? { id: { in: opts.ids.map(Number) } } : {}),
          ...(opts.search
            ? { name: { contains: opts.search, mode: "insensitive" as const } }
            : {}),
          OR: [
            { testRunCases: { some: { testRun: runScope } } },
            {
              junitResults: {
                some: { testSuite: { testRun: runScope } },
              },
            },
          ],
        };
        const [cases, total] = await Promise.all([
          db.repositoryCases.findMany({
            where,
            select: {
              id: true,
              name: true,
              source: true,
              automated: true,
              hasParameters: true,
              isDeleted: true,
            },
            orderBy: { name: "asc" },
            skip: opts.skip,
            take: opts.take,
          }),
          db.repositoryCases.count({ where }),
        ]);
        return { results: cases, total };
      },
      join: {
        testRunCase: {
          include: {
            repositoryCase: {
              select: {
                id: true,
                name: true,
                isDeleted: true,
                source: true,
                automated: true,
                hasParameters: true,
              },
            },
          },
        },
      },
      display: (val: any) => {
        // Check if val already has the name at root level (from getValues)
        if (val.name) {
          return {
            name: val.name,
            id: val.id,
            isDeleted: val.isDeleted || false,
            source: val.source || "MANUAL",
            automated: val.automated || false,
            hasParameters: val.hasParameters || false,
          };
        }

        // Otherwise try to get from repositoryCase
        return {
          name: val.repositoryCase?.name || `Case ${val.id}`,
          id: val.id,
          isDeleted: val.repositoryCase?.isDeleted || false,
          source: val.repositoryCase?.source || "MANUAL",
          automated: val.repositoryCase?.automated || false,
          hasParameters: val.repositoryCase?.hasParameters || false,
        };
      },
    },
    milestone: {
      id: "milestone",
      label: "Milestone",
      getValues: async (db: DbClient, projectId?: number) => {
        const milestones = await db.milestones.findMany({
          where: {
            testRuns: {
              some: {
                ...(isProjectSpecific && projectId
                  ? { projectId: Number(projectId) }
                  : {}),
                isDeleted: false,
              },
            },
          },
          select: {
            id: true,
            name: true,
            milestoneType: {
              select: {
                icon: {
                  select: {
                    name: true,
                  },
                },
              },
            },
          },
          orderBy: { name: "asc" },
        });
        return milestones;
      },
      groupBy: "milestoneId",
      join: {
        testRun: {
          select: {
            milestone: {
              select: {
                id: true,
                name: true,
                milestoneType: {
                  select: {
                    icon: {
                      select: {
                        name: true,
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      display: (val: any) => ({
        name: val.name,
        id: val.id,
        milestoneType: val.milestoneType,
      }),
    },
    folder: {
      id: "folder",
      label: "Folder",
      // All non-deleted folders in scope, so both direct and rolled-up
      // (descendants) folder rows resolve to a name in the display lookup.
      getValues: async (db: DbClient, projectId?: number) => {
        const folders = await db.repositoryFolders.findMany({
          where: {
            ...(isProjectSpecific && projectId
              ? { projectId: Number(projectId) }
              : {}),
            isDeleted: false,
          },
          select: { id: true, name: true },
          orderBy: { name: "asc" },
        });
        return folders;
      },
      groupBy: "folderId",
      join: {},
      display: (val: any) => ({ name: val.name, id: val.id }),
    },
    trigger: {
      id: "trigger",
      label: "Trigger",
      // Group keys are the trigger strings themselves, so each value carries
      // an `impactTrigger` property matching its id.
      getValues: async () => [
        { id: "manual", name: "Manual", impactTrigger: "manual" },
        {
          id: "pull_request",
          name: "Pull request",
          impactTrigger: "pull_request",
        },
        { id: "push", name: "Push", impactTrigger: "push" },
      ],
      groupBy: "impactTrigger",
      join: {},
      display: (val: any) => ({ name: val.name, id: val.id }),
    },
    rootCause: {
      id: "rootCause",
      label: "Root Cause",
      // Failure Patterns root causes: automated results group by their
      // failure signature's effective classification (a person's choice
      // when one was made, else the AI's). Manual results, passing results
      // and unclassified failures all land in "None".
      getValues: async (db: DbClient, projectId?: number) => {
        const classifications = await db.failureClassification.findMany({
          where: {
            isDeleted: false,
            signatures: {
              some: {
                ...(isProjectSpecific && projectId
                  ? { projectId: Number(projectId) }
                  : {}),
              },
            },
          },
          select: { id: true, name: true, color: { select: { value: true } } },
          orderBy: [{ order: "asc" }, { name: "asc" }],
        });
        return classifications;
      },
      groupBy: "rootCauseId",
      join: {},
      display: (val: any) => ({
        name: val.name,
        id: val.id,
        color: val.color?.value ?? null,
      }),
    },
    resultSource: {
      id: "resultSource",
      label: "Result Source",
      // Which table the execution came from: results entered in the app
      // (TestRunResults, "Manual") or imported automated results
      // (JUnitTestResult, "Automated"). Group keys are the source strings,
      // tagged onto the union rows at fetch time; rows that are not
      // executions (runs counted without results, impact analyses) carry no
      // source and land in "None".
      getValues: async () => [
        {
          id: RESULT_SOURCE_MANUAL,
          name: "Manual",
          resultSource: RESULT_SOURCE_MANUAL,
        },
        {
          id: RESULT_SOURCE_AUTOMATED,
          name: "Automated",
          resultSource: RESULT_SOURCE_AUTOMATED,
        },
      ],
      groupBy: "resultSource",
      join: {},
      display: (val: any) => ({ name: val.name, id: val.id }),
    },
    issue: createCaseIssueDimension(isProjectSpecific),
    codeRepository: {
      id: "codeRepository",
      label: "Code Repository",
      // Repository connections whose analyses composed a run in scope.
      getValues: async (db: DbClient, projectId?: number) => {
        const configs = await db.projectCodeRepositoryConfig.findMany({
          where: {
            ...(isProjectSpecific && projectId
              ? { projectId: Number(projectId) }
              : {}),
            purpose: "IMPACT",
          },
          select: {
            id: true,
            branch: true,
            repository: { select: { name: true, isDeleted: true } },
          },
          orderBy: { id: "asc" },
        });
        return configs
          .filter((c: any) => !c.repository.isDeleted)
          .map((c: any) => ({
            id: c.id,
            name: c.branch
              ? `${c.repository.name} (${c.branch})`
              : c.repository.name,
          }));
      },
      groupBy: "impactConfigId",
      join: {},
      display: (val: any) => ({ name: val.name, id: val.id }),
    },
    tag: {
      id: "tag",
      label: "Tag",
      // Tags carried by executed cases in scope. A case with no tags falls into
      // a null "None" group handled by the response formatter.
      getValues: async (db: DbClient, projectId?: number) => {
        const tags = await db.tags.findMany({
          where: {
            isDeleted: false,
            caseTags: {
              some: {
                case: {
                  ...(isProjectSpecific && projectId
                    ? { projectId: Number(projectId) }
                    : {}),
                  isDeleted: false,
                },
              },
            },
          },
          select: { id: true, name: true },
          orderBy: { name: "asc" },
        });
        return tags;
      },
      groupBy: "tagId",
      join: {},
      display: (val: any) => ({ name: val.name, id: val.id }),
    },
  };
}

// Shared metric registry factory
export function createTestExecutionMetricRegistry(
  isProjectSpecific: boolean = true
) {
  return {
    testResults: {
      id: "testResults",
      label: "Test Results Count",
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        if (!groupBy || !Array.isArray(groupBy)) {
          return [];
        }

        const where = manualResultWhere(projectId, isProjectSpecific, filters);

        if (groupBy.length === 0) {
          const [manualCount, junitCount] = await Promise.all([
            db.testRunResults.count({ where }),
            db.jUnitTestResult.count({
              where: junitResultWhere(projectId, isProjectSpecific, filters),
            }),
          ]);
          return [{ testResults: manualCount + junitCount }];
        }

        const [results, junitRows] = await Promise.all([
          db.testRunResults.findMany({
            where,
            select: {
              executedAt: true,
              executedById: true,
              statusId: true,
              testRunId: true,
              testRunCaseId: true,
              testRun: {
                select: {
                  projectId: true,
                  configId: true,
                  milestoneId: true,
                  ...runImpactSelectFor(groupBy),
                },
              },
              ...caseSelectFor(groupBy),
            },
          }),
          fetchJunitResultRows(
            db,
            projectId,
            isProjectSpecific,
            groupBy,
            filters
          ),
        ]);

        const options = await folderGroupingOptions(
          db,
          projectId,
          isProjectSpecific,
          groupBy,
          filters
        );

        return groupResults(
          [...tagManualResultRows(results), ...junitRows],
          groupBy,
          {
            create: () => ({ count: 0 }),
            add: (acc: { count: number }) => {
              acc.count++;
            },
            finalize: (acc: { count: number }) => ({ testResults: acc.count }),
          },
          options
        );
      },
    },
    passRate: {
      id: "passRate",
      label: "Pass Rate (%)",
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        if (!groupBy || !Array.isArray(groupBy)) {
          return [];
        }

        const where = manualResultWhere(projectId, isProjectSpecific, filters);
        const junitWhere = junitResultWhere(
          projectId,
          isProjectSpecific,
          filters
        );

        if (groupBy.length === 0) {
          const [total, passed, junitTotal, junitPassed] = await Promise.all([
            db.testRunResults.count({ where }),
            db.testRunResults.count({
              where: {
                ...where,
                status: { ...where.status, isSuccess: true },
              },
            }),
            db.jUnitTestResult.count({ where: junitWhere }),
            db.jUnitTestResult.count({
              where: {
                ...junitWhere,
                status: { ...junitWhere.status, isSuccess: true },
              },
            }),
          ]);
          const combinedTotal = total + junitTotal;
          const combinedPassed = passed + junitPassed;
          // An empty population has no pass rate — null renders as "—",
          // distinguishing "nothing ran" from "everything failed".
          return [
            {
              passRate:
                combinedTotal > 0
                  ? (combinedPassed / combinedTotal) * 100
                  : null,
            },
          ];
        }

        const [results, junitRows] = await Promise.all([
          db.testRunResults.findMany({
            where,
            select: {
              executedAt: true,
              executedById: true,
              statusId: true,
              testRunId: true,
              testRunCaseId: true,
              status: { select: { isSuccess: true } },
              testRun: {
                select: {
                  projectId: true,
                  configId: true,
                  milestoneId: true,
                  ...runImpactSelectFor(groupBy),
                },
              },
              ...caseSelectFor(groupBy),
            },
          }),
          fetchJunitResultRows(
            db,
            projectId,
            isProjectSpecific,
            groupBy,
            filters,
            { includeStatusFlags: true }
          ),
        ]);

        const options = await folderGroupingOptions(
          db,
          projectId,
          isProjectSpecific,
          groupBy,
          filters
        );

        return groupResults(
          [...tagManualResultRows(results), ...junitRows],
          groupBy,
          {
            create: () => ({ total: 0, passed: 0 }),
            add: (acc: { total: number; passed: number }, result: any) => {
              acc.total++;
              if (result.status?.isSuccess) acc.passed++;
            },
            finalize: (acc: { total: number; passed: number }) => ({
              passRate: acc.total > 0 ? (acc.passed / acc.total) * 100 : null,
            }),
          },
          options
        );
      },
    },
    avgElapsedTime: {
      id: "avgElapsedTime",
      label: "Avg. Elapsed Time",
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        if (!groupBy || !Array.isArray(groupBy)) {
          return [];
        }

        const where = manualResultWhere(projectId, isProjectSpecific, filters, {
          requireElapsed: true,
        });

        if (groupBy.length === 0) {
          const [manual, manualCount, junit, junitCount] = await Promise.all([
            db.testRunResults.aggregate({ where, _sum: { elapsed: true } }),
            db.testRunResults.count({ where }),
            db.jUnitTestResult.aggregate({
              where: junitResultWhere(projectId, isProjectSpecific, filters, {
                requireTime: true,
              }),
              _sum: { time: true },
            }),
            db.jUnitTestResult.count({
              where: junitResultWhere(projectId, isProjectSpecific, filters, {
                requireTime: true,
              }),
            }),
          ]);
          const total = (manual._sum.elapsed || 0) + (junit._sum.time || 0);
          const count = manualCount + junitCount;
          return [
            { avgElapsedTime: count > 0 ? Math.round(total / count) : 0 },
          ];
        }

        const [results, junitRows] = await Promise.all([
          db.testRunResults.findMany({
            where,
            select: {
              executedAt: true,
              executedById: true,
              statusId: true,
              elapsed: true,
              testRunId: true,
              testRunCaseId: true,
              testRun: {
                select: {
                  projectId: true,
                  configId: true,
                  milestoneId: true,
                  ...runImpactSelectFor(groupBy),
                },
              },
              ...caseSelectFor(groupBy),
            },
          }),
          fetchJunitResultRows(
            db,
            projectId,
            isProjectSpecific,
            groupBy,
            filters,
            {
              requireTime: true,
            }
          ),
        ]);

        const options = await folderGroupingOptions(
          db,
          projectId,
          isProjectSpecific,
          groupBy,
          filters
        );

        return groupResults(
          [...tagManualResultRows(results), ...junitRows],
          groupBy,
          {
            create: () => ({ total: 0, count: 0 }),
            add: (acc: { total: number; count: number }, result: any) => {
              if (result.elapsed !== null && result.elapsed !== undefined) {
                acc.total += result.elapsed;
                acc.count++;
              }
            },
            finalize: (acc: { total: number; count: number }) => ({
              avgElapsedTime:
                acc.count > 0 ? Math.round(acc.total / acc.count) : 0,
            }),
          },
          options
        );
      },
    },
    totalElapsedTime: {
      id: "totalElapsedTime",
      label: "Total Elapsed Time",
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        if (!groupBy || !Array.isArray(groupBy)) {
          return [];
        }

        const where = manualResultWhere(projectId, isProjectSpecific, filters, {
          requireElapsed: true,
        });

        if (groupBy.length === 0) {
          const [manual, junit] = await Promise.all([
            db.testRunResults.aggregate({ where, _sum: { elapsed: true } }),
            db.jUnitTestResult.aggregate({
              where: junitResultWhere(projectId, isProjectSpecific, filters, {
                requireTime: true,
              }),
              _sum: { time: true },
            }),
          ]);
          return [
            {
              totalElapsedTime:
                (manual._sum.elapsed || 0) + (junit._sum.time || 0),
            },
          ];
        }

        const [results, junitRows] = await Promise.all([
          db.testRunResults.findMany({
            where,
            select: {
              executedAt: true,
              executedById: true,
              statusId: true,
              elapsed: true,
              testRunId: true,
              testRunCaseId: true,
              testRun: {
                select: {
                  projectId: true,
                  configId: true,
                  milestoneId: true,
                  ...runImpactSelectFor(groupBy),
                },
              },
              ...caseSelectFor(groupBy),
            },
          }),
          fetchJunitResultRows(
            db,
            projectId,
            isProjectSpecific,
            groupBy,
            filters,
            {
              requireTime: true,
            }
          ),
        ]);

        const options = await folderGroupingOptions(
          db,
          projectId,
          isProjectSpecific,
          groupBy,
          filters
        );

        return groupResults(
          [...tagManualResultRows(results), ...junitRows],
          groupBy,
          {
            create: () => ({ total: 0 }),
            add: (acc: { total: number }, result: any) => {
              acc.total += result.elapsed || 0;
            },
            finalize: (acc: { total: number }) => ({
              totalElapsedTime: acc.total,
            }),
          },
          options
        );
      },
    },
    // Alias metrics for test compatibility
    testResultCount: {
      id: "testResultCount",
      label: "Test Result Count", // Slightly different label to avoid exact duplicate
      hidden: true, // Hide from UI but keep for backward compatibility
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        dims?: string[]
      ) => {
        // Reuse testResults logic but return testResultCount property
        const registry = createTestExecutionMetricRegistry(isProjectSpecific);
        const results = await registry.testResults.aggregate(
          db,
          projectId,
          groupBy,
          filters,
          dims
        );
        return results.map((result: any) => {
          const { testResults, ...rest } = result;
          const row = { ...rest, testResultCount: testResults };
          copyRowRecords(result, row, (total) => ({
            testResultCount: total.testResults,
          }));
          return row;
        });
      },
    },
    testRunCount: {
      id: "testRunCount",
      label: "Test Runs Count",
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        if (!groupBy || !Array.isArray(groupBy)) {
          return [];
        }

        // A "run" counts whether or not it has results (product ruling):
        // date ranges and the date dimension use the run's createdAt, and
        // "by user" means the run's creator. Only groupings that exist
        // through execution data (status, case, folder, tag, issue, result
        // source) derive run membership from the union of manual and
        // automated results.
        const needsResultLevel = groupBy.some((field) =>
          [
            "statusId",
            "folderId",
            "tagId",
            "issueId",
            "resultSource",
            "rootCauseId",
            "testRunCaseId",
            "repositoryCaseId",
          ].includes(field)
        );

        const runWhere = {
          ...(isProjectSpecific && projectId
            ? { projectId: Number(projectId) }
            : {}),
          isDeleted: false,
          ...buildDateFilter(filters, "createdAt"),
        };

        if (needsResultLevel) {
          const [results, junitRows] = await Promise.all([
            db.testRunResults.findMany({
              where: {
                ...manualResultWhere(projectId, isProjectSpecific),
                testRun: { ...runWhere },
              },
              select: {
                executedAt: true,
                executedById: true,
                statusId: true,
                testRunId: true,
                testRun: {
                  select: {
                    projectId: true,
                    configId: true,
                    milestoneId: true,
                    ...runImpactSelectFor(groupBy),
                  },
                },
                ...caseSelectFor(groupBy),
              },
            }),
            fetchJunitResultRows(
              db,
              projectId,
              isProjectSpecific,
              groupBy,
              undefined,
              { runFilter: runWhere }
            ),
          ]);

          const options = await folderGroupingOptions(
            db,
            projectId,
            isProjectSpecific,
            groupBy,
            filters
          );

          return groupResults(
            [...tagManualResultRows(results), ...junitRows],
            groupBy,
            {
              create: () => ({ runs: new Set<number>() }),
              add: (acc: { runs: Set<number> }, result: any) => {
                if (result.testRunId != null) acc.runs.add(result.testRunId);
              },
              finalize: (acc: { runs: Set<number> }) => ({
                testRunCount: acc.runs.size,
              }),
              distinct: true,
            },
            options
          );
        }

        if (groupBy.length === 0) {
          const count = await db.testRuns.count({ where: runWhere });
          return [{ testRunCount: count }];
        }

        const runs = await db.testRuns.findMany({
          where: runWhere,
          select: {
            id: true,
            createdAt: true,
            createdById: true,
            projectId: true,
            configId: true,
            milestoneId: true,
            ...runImpactSelectFor(groupBy),
          },
        });

        // Shape runs like result rows so groupResults handles the shared
        // dimension keys: the date key is the run's creation day and the
        // user key is the run's creator.
        const runRows = runs.map((run: any) => ({
          executedAt: run.createdAt,
          executedById: run.createdById,
          testRunId: run.id,
          testRun: {
            projectId: run.projectId,
            configId: run.configId,
            milestoneId: run.milestoneId,
            impactAnalyses: run.impactAnalyses,
          },
        }));

        return groupResults(runRows, groupBy, {
          create: () => ({ count: 0 }),
          add: (acc: { count: number }) => {
            acc.count++;
          },
          finalize: (acc: { count: number }) => ({ testRunCount: acc.count }),
        });
      },
    },
    impactAnalysisCount: {
      id: "impactAnalysisCount",
      label: "Impact Analysis Count",
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        if (!groupBy || !Array.isArray(groupBy)) return [];
        const rows = await fetchImpactAnalysisRows(
          db,
          projectId,
          isProjectSpecific,
          filters
        );
        if (groupBy.length === 0) {
          return [{ impactAnalysisCount: rows.length }];
        }
        return groupResults(rows, groupBy, {
          create: () => ({ count: 0 }),
          add: (acc: { count: number }) => {
            acc.count++;
          },
          finalize: (acc: { count: number }) => ({
            impactAnalysisCount: acc.count,
          }),
        });
      },
    },
    affectedCasesSelected: {
      id: "affectedCasesSelected",
      label: "Affected Cases Selected",
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        if (!groupBy || !Array.isArray(groupBy)) return [];
        const rows = await fetchImpactAnalysisRows(
          db,
          projectId,
          isProjectSpecific,
          filters
        );
        if (groupBy.length === 0) {
          return [
            {
              affectedCasesSelected: rows.reduce(
                (sum: number, r: any) => sum + r.selectedCount,
                0
              ),
            },
          ];
        }
        return groupResults(rows, groupBy, {
          create: () => ({ sum: 0 }),
          add: (acc: { sum: number }, row: any) => {
            acc.sum += row.selectedCount;
          },
          finalize: (acc: { sum: number }) => ({
            affectedCasesSelected: acc.sum,
          }),
        });
      },
    },
    selectionPrecision: {
      id: "selectionPrecision",
      label: "Selection Precision (%)",
      // Of the selected cases that were executed in the composed run, the
      // share that failed. Null (not 0) until something selected has run.
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        if (!groupBy || !Array.isArray(groupBy)) return [];
        const rows = await fetchImpactAnalysisRows(
          db,
          projectId,
          isProjectSpecific,
          filters,
          { withRunCases: true }
        );
        const precision = (executed: number, failed: number) =>
          executed > 0 ? Math.round((failed / executed) * 1000) / 10 : null;
        if (groupBy.length === 0) {
          const executed = rows.reduce(
            (sum: number, r: any) => sum + r.selectedExecuted,
            0
          );
          const failed = rows.reduce(
            (sum: number, r: any) => sum + r.selectedFailed,
            0
          );
          return [{ selectionPrecision: precision(executed, failed) }];
        }
        return groupResults(rows, groupBy, {
          create: () => ({ executed: 0, failed: 0 }),
          add: (acc: { executed: number; failed: number }, row: any) => {
            acc.executed += row.selectedExecuted;
            acc.failed += row.selectedFailed;
          },
          finalize: (acc: { executed: number; failed: number }) => ({
            selectionPrecision: precision(acc.executed, acc.failed),
          }),
        });
      },
    },
    testCaseCount: {
      id: "testCaseCount",
      label: "Test Cases Count",
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        if (!groupBy || !Array.isArray(groupBy)) {
          return [];
        }

        const where = {
          ...manualResultWhere(projectId, isProjectSpecific, filters),
          testRunCase: {
            repositoryCase: { isDeleted: false },
          },
        };
        const junitWhere = {
          ...junitResultWhere(projectId, isProjectSpecific, filters),
          repositoryCase: { isDeleted: false },
        };

        if (groupBy.length === 0) {
          const [results, junitResults] = await Promise.all([
            db.testRunResults.findMany({
              where,
              select: { testRunCase: { select: { repositoryCaseId: true } } },
            }),
            db.jUnitTestResult.findMany({
              where: junitWhere,
              select: { repositoryCaseId: true },
            }),
          ]);
          const uniqueCases = new Set([
            ...results
              .map((r: any) => r.testRunCase?.repositoryCaseId)
              .filter((id: number | undefined) => id !== undefined),
            ...junitResults.map((r: any) => r.repositoryCaseId),
          ]);
          return [{ testCaseCount: uniqueCases.size }];
        }

        const [results, junitRows] = await Promise.all([
          db.testRunResults.findMany({
            where,
            select: {
              executedAt: true,
              executedById: true,
              statusId: true,
              testRunId: true,
              testRun: {
                select: {
                  projectId: true,
                  configId: true,
                  milestoneId: true,
                  ...runImpactSelectFor(groupBy),
                },
              },
              // Always carry the repository case id (to count unique cases) plus
              // whatever folder/tag selects the grouping requires.
              ...caseSelectFor([...groupBy, "repositoryCaseId"]),
            },
          }),
          fetchJunitResultRows(
            db,
            projectId,
            isProjectSpecific,
            groupBy,
            filters
          ),
        ]);

        const options = await folderGroupingOptions(
          db,
          projectId,
          isProjectSpecific,
          groupBy,
          filters
        );

        return groupResults(
          [...tagManualResultRows(results), ...junitRows],
          groupBy,
          {
            create: () => ({ cases: new Set<number>() }),
            add: (acc: { cases: Set<number> }, result: any) => {
              const id = result.testRunCase?.repositoryCaseId;
              if (id != null) acc.cases.add(id);
            },
            finalize: (acc: { cases: Set<number> }) => ({
              testCaseCount: acc.cases.size,
            }),
            distinct: true,
          },
          options
        );
      },
    },
  };
}

/** A report metric made from one figure of a number result field. */
export interface ResultFieldMetric {
  id: string;
  label: string;
  /** The field and figure, for the interface to build a translated label. */
  resultField: { id: number; name: string };
  figure: ResultFieldAggregate;
  /** A group with no value has no average; only its count is 0. */
  nullWhenAbsent: boolean;
  aggregate: (
    db: DbClient,
    projectId: number | undefined,
    groupBy: string[],
    filters?: any,
    dims?: string[]
  ) => Promise<Record<string, unknown>[]>;
}

/**
 * Metrics made from Number and Integer result fields, for the Test Execution
 * report. They are generated per field, so they sit beside the fixed
 * registry: `list` is what the metric picker offers, `resolve` turns the ids
 * of a run into metrics.
 *
 * Every hand-recorded result in range that has a value for the field counts,
 * as the report's other metrics count every result. Automated results carry
 * no result fields and are left out.
 *
 * Make one source per request: a field's figures share one read.
 */
export function createResultFieldMetricSource(isProjectSpecific: boolean) {
  type NumericField = {
    id: number;
    displayName: string;
    systemName: string;
    isEnabled: boolean;
    isDeleted: boolean;
  };

  let fieldsPromise: Promise<Map<number, NumericField & { name: string }>>;
  const numericFields = (db: DbClient) => {
    fieldsPromise ??= db.resultFields
      .findMany({
        where: { type: { type: { in: [...NUMERIC_RESULT_FIELD_TYPES] } } },
        select: {
          id: true,
          displayName: true,
          systemName: true,
          isEnabled: true,
          isDeleted: true,
        },
      })
      .then((fields: NumericField[]) => {
        // Display names are not unique. Two fields of one name would write
        // to the same column, so those carry their system name as well.
        const nameCounts = new Map<string, number>();
        for (const field of fields) {
          nameCounts.set(
            field.displayName,
            (nameCounts.get(field.displayName) ?? 0) + 1
          );
        }
        return new Map(
          fields.map((field) => [
            field.id,
            {
              ...field,
              name:
                (nameCounts.get(field.displayName) ?? 0) > 1
                  ? `${field.displayName} (${field.systemName})`
                  : field.displayName,
            },
          ])
        );
      });
    return fieldsPromise;
  };

  const groupedValues = new Map<string, Promise<Record<string, unknown>[]>>();
  const valuesByGroup = (
    db: DbClient,
    fieldId: number,
    projectId: number | undefined,
    groupBy: string[],
    filters?: any
  ) => {
    const key = JSON.stringify([fieldId, projectId ?? null, groupBy, filters]);
    let grouped = groupedValues.get(key);
    if (!grouped) {
      grouped = (async () => {
        const [results, options] = await Promise.all([
          db.testRunResults.findMany({
            where: {
              ...manualResultWhere(projectId, isProjectSpecific, filters),
              resultFieldValues: { some: { fieldId } },
            },
            select: {
              executedAt: true,
              executedById: true,
              statusId: true,
              testRunId: true,
              testRunCaseId: true,
              testRun: {
                select: {
                  projectId: true,
                  configId: true,
                  milestoneId: true,
                  ...runImpactSelectFor(groupBy),
                },
              },
              ...caseSelectFor(groupBy),
              resultFieldValues: {
                where: { fieldId },
                select: { value: true },
              },
            },
          }),
          folderGroupingOptions(
            db,
            projectId,
            isProjectSpecific,
            groupBy,
            filters
          ),
        ]);
        return groupResults(
          tagManualResultRows(results),
          groupBy,
          {
            create: () => ({ values: [] as number[] }),
            add: (acc: { values: number[] }, result: any) => {
              for (const stored of result.resultFieldValues ?? []) {
                const value = parseResultFieldNumber(stored.value);
                if (value !== null) acc.values.push(value);
              }
            },
            finalize: (acc: { values: number[] }) => ({
              resultFieldValues: acc.values,
            }),
          },
          options
        );
      })();
      groupedValues.set(key, grouped);
    }
    return grouped;
  };

  const metric = (
    field: { id: number; name: string },
    figure: ResultFieldAggregate
  ): ResultFieldMetric => {
    const id = resultFieldMetricId(field.id, figure);
    return {
      id,
      label: resultFieldMetricLabel(field.name, figure),
      resultField: { id: field.id, name: field.name },
      figure,
      nullWhenAbsent: figure !== "count",
      aggregate: async (db, projectId, groupBy, filters) => {
        if (!groupBy || !Array.isArray(groupBy)) return [];
        const groups = await valuesByGroup(
          db,
          field.id,
          projectId,
          groupBy,
          filters
        );
        return (
          groups
            .map((group) => {
              const { resultFieldValues, ...dims } = group;
              const figureOf = (values: unknown) => ({
                [id]: summarizeResultFieldValues(values as number[], figure),
              });
              const row: Record<string, unknown> = {
                ...dims,
                ...figureOf(resultFieldValues),
              };
              copyRowRecords(group, row, (total) =>
                figureOf(total.resultFieldValues)
              );
              return row;
            })
            // Results whose value is not a number form no figure.
            .filter((row) =>
              figure === "count" ? row[id] !== 0 : row[id] !== null
            )
        );
      },
    };
  };

  return {
    /**
     * Every figure of the number fields a result can be recorded with: the
     * live fields of the project's templates, or of any template for a
     * cross-project report.
     */
    list: async (
      db: DbClient,
      projectId: number | undefined
    ): Promise<ResultFieldMetric[]> => {
      const [fields, assigned] = await Promise.all([
        numericFields(db),
        db.templateResultAssignment.findMany({
          where: {
            resultField: {
              isEnabled: true,
              isDeleted: false,
              type: { type: { in: [...NUMERIC_RESULT_FIELD_TYPES] } },
            },
            template: {
              isDeleted: false,
              ...(isProjectSpecific && projectId
                ? { projects: { some: { projectId: Number(projectId) } } }
                : {}),
            },
          },
          select: { resultFieldId: true },
          distinct: ["resultFieldId"],
        }),
      ]);
      return assigned
        .map((row: { resultFieldId: number }) => fields.get(row.resultFieldId))
        .filter((field): field is NumericField & { name: string } => !!field)
        .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id)
        .flatMap((field) =>
          RESULT_FIELD_AGGREGATES.map((figure) => metric(field, figure))
        );
    },

    /**
     * The metrics behind a run's ids, keyed by id. A field that was disabled
     * or deleted since still resolves, so a saved report keeps its history;
     * an id that names no number field is left out.
     */
    resolve: async (
      db: DbClient,
      metricIds: string[]
    ): Promise<Record<string, ResultFieldMetric>> => {
      const wanted = metricIds
        .map((metricId) => parseResultFieldMetricId(metricId))
        .filter((parsed) => parsed !== null);
      if (wanted.length === 0) return {};
      const fields = await numericFields(db);
      const resolved: Record<string, ResultFieldMetric> = {};
      for (const { fieldId, aggregate } of wanted) {
        const field = fields.get(fieldId);
        if (!field) continue;
        const config = metric(field, aggregate);
        resolved[config.id] = config;
      }
      return resolved;
    },
  };
}

// Shared dimension registry factory for repository stats
export function createRepositoryStatsDimensionRegistry(
  isProjectSpecific: boolean = true
) {
  return {
    project: !isProjectSpecific
      ? {
          id: "project",
          label: "Project",
          getValues: async (db: DbClient, _projectId?: number) => {
            const projects = await db.projects.findMany({
              where: {
                isDeleted: false,
                repositoryCases: {
                  some: {
                    isDeleted: false,
                  },
                },
              },
              select: { id: true, name: true },
              orderBy: { name: "asc" },
            });
            return projects;
          },
          groupBy: "projectId",
          join: { project: true },
          display: (val: any) => ({ name: val.name, id: val.id }),
        }
      : undefined,
    template: {
      id: "template",
      label: "Template",
      getValues: async (db: DbClient, projectId?: number) => {
        const templates = await db.repositoryCases.findMany({
          where: {
            ...(isProjectSpecific && projectId
              ? { projectId: Number(projectId) }
              : {}),
            isDeleted: false,
          },
          select: {
            template: {
              select: { id: true, templateName: true },
            },
          },
          distinct: ["templateId"],
        });
        return templates
          .map((t: any) => ({
            id: t.template?.id,
            name: t.template?.templateName,
          }))
          .filter((t: any) => t.name);
      },
      groupBy: "templateId",
      join: { template: true },
      display: (val: any) => ({
        name: val.templateName || val.name,
        id: val.id,
      }),
    },
    creator: {
      id: "creator",
      label: "Creator",
      getValues: async (db: DbClient, projectId?: number) => {
        const creators = await db.repositoryCases.findMany({
          where: {
            ...(isProjectSpecific && projectId
              ? { projectId: Number(projectId) }
              : {}),
            isDeleted: false,
          },
          select: {
            creator: {
              select: { id: true, name: true },
            },
          },
          distinct: ["creatorId"],
        });
        return creators.map((c: any) => c.creator).filter((c: any) => c);
      },
      groupBy: "creatorId",
      join: { creator: true },
      display: (val: any) => ({ name: val.name, id: val.id }),
    },
    state: {
      id: "state",
      label: "State",
      getValues: async (db: DbClient, projectId?: number) => {
        const states = await db.repositoryCases.findMany({
          where: {
            ...(isProjectSpecific && projectId
              ? { projectId: Number(projectId) }
              : {}),
            isDeleted: false,
          },
          select: {
            state: {
              select: {
                id: true,
                name: true,
                icon: {
                  select: { name: true },
                },
                color: {
                  select: { value: true },
                },
              },
            },
          },
          distinct: ["stateId"],
        });
        return states.map((s: any) => s.state).filter((s: any) => s);
      },
      groupBy: "stateId",
      join: {
        state: {
          include: {
            icon: true,
            color: true,
          },
        },
      },
      display: (val: any) => ({
        name: val.name,
        id: val.id,
        icon: val.icon?.name,
        color: val.color?.value,
      }),
    },
    source: {
      id: "source",
      label: "Source",
      getValues: async (db: DbClient, projectId?: number) => {
        const sources = await db.repositoryCases.groupBy({
          where: {
            ...(isProjectSpecific && projectId
              ? { projectId: Number(projectId) }
              : {}),
            isDeleted: false,
          },
          by: ["source"],
        });
        return sources.map((s: any) => ({
          id: s.source,
          name: s.source,
        }));
      },
      groupBy: "source",
      join: {},
      display: (val: any) => ({ name: val.name || val.id, id: val.id }),
    },
    folder: {
      id: "folder",
      label: "Folder",
      // All non-deleted folders so rolled-up (descendants) ancestor folders
      // still resolve to a name in the display lookup.
      getValues: async (db: DbClient, projectId?: number) => {
        const folders = await db.repositoryFolders.findMany({
          where: {
            ...(isProjectSpecific && projectId
              ? { projectId: Number(projectId) }
              : {}),
            isDeleted: false,
          },
          select: { id: true, name: true },
          orderBy: { name: "asc" },
        });
        return folders;
      },
      groupBy: "folderId",
      join: { folder: true },
      display: (val: any) => ({ name: val.name, id: val.id }),
    },
    tag: {
      id: "tag",
      label: "Tag",
      getValues: async (db: DbClient, projectId?: number) => {
        const tags = await db.tags.findMany({
          where: {
            isDeleted: false,
            caseTags: {
              some: {
                case: {
                  ...(isProjectSpecific && projectId
                    ? { projectId: Number(projectId) }
                    : {}),
                  isDeleted: false,
                },
              },
            },
          },
          select: { id: true, name: true },
          orderBy: { name: "asc" },
        });
        return tags;
      },
      groupBy: "tagId",
      join: {},
      display: (val: any) => ({ name: val.name, id: val.id }),
    },
    issue: createCaseIssueDimension(isProjectSpecific),
    date: {
      id: "date",
      label: "Creation Date",
      getValues: async (db: DbClient, projectId?: number) => {
        const dates = await db.repositoryCases.findMany({
          where: {
            ...(isProjectSpecific && projectId
              ? { projectId: Number(projectId) }
              : {}),
            isDeleted: false,
          },
          select: { createdAt: true },
          distinct: ["createdAt"],
          orderBy: { createdAt: "asc" },
        });

        const datesByDay = dates.reduce((acc: any, curr: any) => {
          const day = new Date(curr.createdAt);
          day.setUTCHours(0, 0, 0, 0);
          const dayStr = day.toISOString();
          if (!acc[dayStr]) {
            acc[dayStr] = day.toISOString();
          }
          return acc;
        }, {});

        return Object.values(datesByDay).map((d: any) => ({
          createdAt: d,
        }));
      },
      groupBy: "createdAt",
      join: {},
      display: (val: any) => {
        if (!val || !val.createdAt) {
          return { createdAt: null };
        }
        const date = new Date(val.createdAt);
        date.setUTCHours(0, 0, 0, 0);
        return { createdAt: date.toISOString() };
      },
    },
    testCase: {
      id: "testCase",
      label: "Test Case",
      getValues: async (db: DbClient, projectId?: number) => {
        const cases = await db.repositoryCases.findMany({
          where: {
            ...(isProjectSpecific && projectId
              ? { projectId: Number(projectId) }
              : {}),
            isDeleted: false,
          },
          select: { id: true, name: true },
          orderBy: { name: "asc" },
        });
        return cases;
      },
      groupBy: "id",
      join: {},
      display: (val: any) => ({ name: val.name, id: val.id }),
    },
  };
}

// Shared metric registry factory for repository stats
export function createRepositoryStatsMetricRegistry(
  isProjectSpecific: boolean = true
) {
  return {
    testCaseCount: {
      id: "testCaseCount",
      label: "Test Case Count",
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        if (!groupBy || !Array.isArray(groupBy)) {
          return [];
        }

        const where = {
          ...(isProjectSpecific && projectId
            ? { projectId: Number(projectId) }
            : {}),
          isDeleted: false,
          ...buildDateFilter(filters, "createdAt"),
        };

        if (groupBy.length === 0) {
          const count = await db.repositoryCases.count({ where });
          return [{ testCaseCount: count }];
        }

        const cases = await db.repositoryCases.findMany({
          where,
          select: repositoryCaseSelect(groupBy),
        });

        const options = await folderGroupingOptions(
          db,
          projectId,
          isProjectSpecific,
          groupBy,
          filters
        );

        return groupResults(
          cases,
          groupBy,
          {
            create: () => ({ count: 0 }),
            add: (acc: { count: number }) => {
              acc.count++;
            },
            finalize: (acc: { count: number }) => ({
              testCaseCount: acc.count,
            }),
          },
          options
        );
      },
    },
    automationRate: {
      id: "automationRate",
      label: "Automation Rate (%)",
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        if (!groupBy || !Array.isArray(groupBy)) {
          return [];
        }

        const where = {
          ...(isProjectSpecific && projectId
            ? { projectId: Number(projectId) }
            : {}),
          isDeleted: false,
          ...buildDateFilter(filters, "createdAt"),
        };

        if (groupBy.length === 0) {
          const total = await db.repositoryCases.count({ where });
          const automated = await db.repositoryCases.count({
            where: { ...where, automated: true },
          });
          return [
            { automationRate: total > 0 ? (automated / total) * 100 : 0 },
          ];
        }

        const cases = await db.repositoryCases.findMany({
          where,
          select: repositoryCaseSelect(groupBy, { automated: true }),
        });

        const options = await folderGroupingOptions(
          db,
          projectId,
          isProjectSpecific,
          groupBy,
          filters
        );

        return groupResults(
          cases,
          groupBy,
          {
            create: () => ({ total: 0, automated: 0 }),
            add: (acc: { total: number; automated: number }, result: any) => {
              acc.total++;
              if (result.automated) acc.automated++;
            },
            finalize: (acc: { total: number; automated: number }) => ({
              automationRate:
                acc.total > 0 ? (acc.automated / acc.total) * 100 : 0,
            }),
          },
          options
        );
      },
    },
    automatedCount: {
      id: "automatedCount",
      label: "Automated Cases",
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        if (!groupBy || !Array.isArray(groupBy)) {
          return [];
        }

        const where = {
          ...(isProjectSpecific && projectId
            ? { projectId: Number(projectId) }
            : {}),
          isDeleted: false,
          automated: true,
          ...buildDateFilter(filters, "createdAt"),
        };

        if (groupBy.length === 0) {
          const count = await db.repositoryCases.count({ where });
          return [{ automatedCount: count }];
        }

        const cases = await db.repositoryCases.findMany({
          where,
          select: repositoryCaseSelect(groupBy),
        });

        const options = await folderGroupingOptions(
          db,
          projectId,
          isProjectSpecific,
          groupBy,
          filters
        );

        return groupResults(
          cases,
          groupBy,
          {
            create: () => ({ count: 0 }),
            add: (acc: { count: number }) => {
              acc.count++;
            },
            finalize: (acc: { count: number }) => ({
              automatedCount: acc.count,
            }),
          },
          options
        );
      },
    },
    manualCount: {
      id: "manualCount",
      label: "Manual Cases",
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        if (!groupBy || !Array.isArray(groupBy)) {
          return [];
        }

        const where = {
          ...(isProjectSpecific && projectId
            ? { projectId: Number(projectId) }
            : {}),
          isDeleted: false,
          automated: false,
          ...buildDateFilter(filters, "createdAt"),
        };

        if (groupBy.length === 0) {
          const count = await db.repositoryCases.count({ where });
          return [{ manualCount: count }];
        }

        const cases = await db.repositoryCases.findMany({
          where,
          select: repositoryCaseSelect(groupBy),
        });

        const options = await folderGroupingOptions(
          db,
          projectId,
          isProjectSpecific,
          groupBy,
          filters
        );

        return groupResults(
          cases,
          groupBy,
          {
            create: () => ({ count: 0 }),
            add: (acc: { count: number }) => {
              acc.count++;
            },
            finalize: (acc: { count: number }) => ({ manualCount: acc.count }),
          },
          options
        );
      },
    },
    averageSteps: {
      id: "averageSteps",
      label: "Average Steps per Case",
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        if (!groupBy || !Array.isArray(groupBy)) {
          return [];
        }

        const where = {
          ...(isProjectSpecific && projectId
            ? { projectId: Number(projectId) }
            : {}),
          isDeleted: false,
          ...buildDateFilter(filters, "createdAt"),
        };
        const stepsSelect = {
          steps: { where: { isDeleted: false }, select: { id: true } },
        };

        if (groupBy.length === 0) {
          const repositoryCases = await db.repositoryCases.findMany({
            where,
            select: { id: true, ...stepsSelect },
          });
          const totalCases = repositoryCases.length;
          const totalSteps = repositoryCases.reduce(
            (sum: number, testCase: any) => sum + testCase.steps.length,
            0
          );
          return [
            { averageSteps: totalCases > 0 ? totalSteps / totalCases : 0 },
          ];
        }

        const cases = await db.repositoryCases.findMany({
          where,
          select: repositoryCaseSelect(groupBy, stepsSelect),
        });

        const options = await folderGroupingOptions(
          db,
          projectId,
          isProjectSpecific,
          groupBy,
          filters
        );

        return groupResults(
          cases,
          groupBy,
          {
            create: () => ({ cases: 0, steps: 0 }),
            add: (acc: { cases: number; steps: number }, result: any) => {
              acc.cases++;
              acc.steps += result.steps?.length ?? 0;
            },
            finalize: (acc: { cases: number; steps: number }) => ({
              averageSteps: acc.cases > 0 ? acc.steps / acc.cases : 0,
            }),
          },
          options
        );
      },
    },
    totalSteps: {
      id: "totalSteps",
      label: "Total Steps",
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        if (!groupBy || !Array.isArray(groupBy)) {
          return [];
        }

        const where = {
          ...(isProjectSpecific && projectId
            ? { projectId: Number(projectId) }
            : {}),
          isDeleted: false,
          ...buildDateFilter(filters, "createdAt"),
        };
        const stepsSelect = {
          steps: { where: { isDeleted: false }, select: { id: true } },
        };

        if (groupBy.length === 0) {
          const repositoryCases = await db.repositoryCases.findMany({
            where,
            select: stepsSelect,
          });
          const totalSteps = repositoryCases.reduce(
            (sum: number, testCase: any) => sum + testCase.steps.length,
            0
          );
          return [{ totalSteps }];
        }

        const cases = await db.repositoryCases.findMany({
          where,
          select: repositoryCaseSelect(groupBy, stepsSelect),
        });

        const options = await folderGroupingOptions(
          db,
          projectId,
          isProjectSpecific,
          groupBy,
          filters
        );

        return groupResults(
          cases,
          groupBy,
          {
            create: () => ({ steps: 0 }),
            add: (acc: { steps: number }, result: any) => {
              acc.steps += result.steps?.length ?? 0;
            },
            finalize: (acc: { steps: number }) => ({ totalSteps: acc.steps }),
          },
          options
        );
      },
    },
    firstCaseCreated: {
      id: "firstCaseCreated",
      label: "First Case Created",
      aggregate: createCaseCreationWindowAggregate(
        isProjectSpecific,
        (window) => ({ firstCaseCreated: window.min?.toISOString() ?? null })
      ),
    },
    lastCaseCreated: {
      id: "lastCaseCreated",
      label: "Last Case Created",
      aggregate: createCaseCreationWindowAggregate(
        isProjectSpecific,
        (window) => ({ lastCaseCreated: window.max?.toISOString() ?? null })
      ),
    },
    caseCreationSpan: {
      id: "caseCreationSpan",
      label: "Case Creation Span (days)",
      aggregate: createCaseCreationWindowAggregate(
        isProjectSpecific,
        (window) => ({ caseCreationSpan: creationSpanDays(window) })
      ),
    },
  };
}

/** Days between a group's earliest and latest case, to one decimal. */
function creationSpanDays(window: {
  min: Date | null;
  max: Date | null;
}): number | null {
  if (!window.min || !window.max) return null;
  const days = (window.max.getTime() - window.min.getTime()) / 86_400_000;
  return Math.round(days * 10) / 10;
}

/**
 * Shared aggregate for the case-creation-window metrics (first created, last
 * created, span): one scan of the cases in scope, reduced to each group's
 * earliest and latest creation timestamp. `finalize` picks the metric's view
 * of that window.
 */
function createCaseCreationWindowAggregate(
  isProjectSpecific: boolean,
  finalize: (window: {
    min: Date | null;
    max: Date | null;
  }) => Record<string, unknown>
) {
  return async (
    db: DbClient,
    projectId: number | undefined,
    groupBy: string[],
    filters?: any,
    _dims?: string[]
  ) => {
    if (!groupBy || !Array.isArray(groupBy)) {
      return [];
    }

    const where = {
      ...(isProjectSpecific && projectId
        ? { projectId: Number(projectId) }
        : {}),
      isDeleted: false,
      ...buildDateFilter(filters, "createdAt"),
    };

    if (groupBy.length === 0) {
      const bounds = await db.repositoryCases.aggregate({
        where,
        _min: { createdAt: true },
        _max: { createdAt: true },
      });
      return [
        finalize({
          min: bounds._min.createdAt ? new Date(bounds._min.createdAt) : null,
          max: bounds._max.createdAt ? new Date(bounds._max.createdAt) : null,
        }),
      ];
    }

    const cases = await db.repositoryCases.findMany({
      where,
      select: repositoryCaseSelect(groupBy),
    });

    const options = await folderGroupingOptions(
      db,
      projectId,
      isProjectSpecific,
      groupBy,
      filters
    );

    return groupResults(
      cases,
      groupBy,
      {
        create: () => ({ min: null as Date | null, max: null as Date | null }),
        add: (acc: { min: Date | null; max: Date | null }, result: any) => {
          if (!result.createdAt) return;
          const created = new Date(result.createdAt);
          if (!acc.min || created < acc.min) acc.min = created;
          if (!acc.max || created > acc.max) acc.max = created;
        },
        finalize,
        distinct: true,
      },
      options
    );
  };
}

// Shared dimension registry factory for user engagement

export function createUserEngagementDimensionRegistry(
  isProjectSpecific: boolean = true
) {
  const scopedProjectId = (projectId?: number) =>
    isProjectSpecific && projectId ? Number(projectId) : undefined;

  const engagedUserIds = (db: DbClient, projectId?: number) =>
    queryEngagementUserIds(db, scopedProjectId(projectId));

  // The User dimension also lists project members with no activity yet.
  const userDimensionIds = async (
    db: DbClient,
    projectId?: number
  ): Promise<string[]> => {
    const scoped = scopedProjectId(projectId);
    if (scoped === undefined) return engagedUserIds(db, projectId);
    const [engaged, assigned, permitted] = await Promise.all([
      engagedUserIds(db, projectId),
      db.projectAssignment.findMany({
        where: { projectId: scoped },
        select: { userId: true },
      }),
      db.userProjectPermission.findMany({
        where: { projectId: scoped },
        select: { userId: true },
      }),
    ]);
    return [
      ...new Set<string>([
        ...engaged,
        ...assigned.map((a: { userId: string }) => a.userId),
        ...permitted.map((p: { userId: string }) => p.userId),
      ]),
    ];
  };

  return {
    project: !isProjectSpecific
      ? {
          id: "project",
          label: "Project",
          getValues: async (db: DbClient, _projectId?: number) => {
            const projects = await db.projects.findMany({
              where: {
                isDeleted: false,
                OR: [
                  {
                    testRuns: {
                      some: {
                        isDeleted: false,
                        results: {
                          some: {},
                        },
                      },
                    },
                  },
                  {
                    sessions: {
                      some: {
                        isDeleted: false,
                        sessionResults: {
                          some: {},
                        },
                      },
                    },
                  },
                  {
                    repositoryCases: {
                      some: {
                        isDeleted: false,
                      },
                    },
                  },
                ],
              },
              select: { id: true, name: true },
              orderBy: { name: "asc" },
            });
            return projects;
          },
          groupBy: "projectId",
          join: { project: true },
          display: (val: any) => ({ name: val.name, id: val.id }),
        }
      : undefined,
    user: {
      id: "user",
      label: "User",
      getValues: async (db: DbClient, projectId?: number) => {
        const users = await db.user.findMany({
          where: {
            isDeleted: false,
            id: { in: await userDimensionIds(db, projectId) },
          },
          select: { id: true, name: true, email: true },
          orderBy: { name: "asc" },
        });
        return users;
      },
      filterValues: async (
        db: DbClient,
        projectId: number | undefined,
        opts: { search?: string; ids?: string[]; skip: number; take: number }
      ) => {
        const userIds = await userDimensionIds(db, projectId);
        const requested = opts.ids ? new Set(opts.ids) : null;
        const where = {
          isDeleted: false,
          id: {
            in: requested ? userIds.filter((id) => requested.has(id)) : userIds,
          },
          ...(opts.search
            ? {
                OR: [
                  {
                    name: {
                      contains: opts.search,
                      mode: "insensitive" as const,
                    },
                  },
                  {
                    email: {
                      contains: opts.search,
                      mode: "insensitive" as const,
                    },
                  },
                ],
              }
            : {}),
        };
        const [users, total] = await Promise.all([
          db.user.findMany({
            where,
            select: { id: true, name: true, email: true },
            orderBy: { name: "asc" },
            skip: opts.skip,
            take: opts.take,
          }),
          db.user.count({ where }),
        ]);
        return { results: users, total };
      },
      groupBy: "userId",
      join: { user: true },
      display: (val: any) => ({ name: val.name, id: val.id, email: val.email }),
    },
    role: {
      id: "role",
      label: "Role",
      getValues: async (db: DbClient, projectId?: number) => {
        // Get roles of users who have any user engagement activity for the project
        const roles = await db.roles.findMany({
          where: {
            isDeleted: false,
            users: {
              some: {
                isDeleted: false,
                id: { in: await engagedUserIds(db, projectId) },
              },
            },
          },
          select: { id: true, name: true },
          orderBy: { name: "asc" },
        });
        return roles;
      },
      groupBy: "roleId",
      join: { role: true },
      display: (val: any) => ({ name: val.name, id: val.id, icon: "drama" }),
    },
    group: {
      id: "group",
      label: "Group",
      getValues: async (db: DbClient, projectId?: number) => {
        // Get groups that contain users who have any user engagement activity for the project
        const groups = await db.groups.findMany({
          where: {
            isDeleted: false,
            assignedUsers: {
              some: {
                user: {
                  isDeleted: false,
                  id: { in: await engagedUserIds(db, projectId) },
                },
              },
            },
          },
          select: { id: true, name: true },
          orderBy: { name: "asc" },
        });
        return groups;
      },
      groupBy: "groupId",
      join: { group: true },
      display: (val: any) => ({ name: val.name, id: val.id, icon: "group" }),
    },
    date: {
      id: "date",
      label: "Activity Date",
      getValues: async (db: DbClient, projectId?: number) => {
        // Get unique activity dates from various user activities
        const testExecutions = await db.testRunResults.findMany({
          where: {
            isDeleted: false,
            testRun: {
              ...(isProjectSpecific && projectId
                ? { projectId: Number(projectId) }
                : {}),
              isDeleted: false,
            },
          },
          select: { executedAt: true },
          distinct: ["executedAt"],
          orderBy: { executedAt: "asc" },
        });

        const junitExecutions = await db.jUnitTestResult.findMany({
          where: junitResultWhere(projectId, isProjectSpecific, undefined, {
            requireExecutedAt: true,
          }),
          select: { executedAt: true },
          distinct: ["executedAt"],
          orderBy: { executedAt: "asc" },
        });

        const sessionResults = await db.sessionResults.findMany({
          where: {
            isDeleted: false,
            session: {
              ...(isProjectSpecific && projectId
                ? { projectId: Number(projectId) }
                : {}),
              isDeleted: false,
            },
          },
          select: { createdAt: true },
          distinct: ["createdAt"],
          orderBy: { createdAt: "asc" },
        });

        const caseCreations = await db.repositoryCases.findMany({
          where: {
            ...(isProjectSpecific && projectId
              ? { projectId: Number(projectId) }
              : {}),
            isDeleted: false,
          },
          select: { createdAt: true },
          distinct: ["createdAt"],
          orderBy: { createdAt: "asc" },
        });

        // Combine all dates and group by day
        const allDates = [
          ...testExecutions.map((t: any) => t.executedAt),
          ...junitExecutions.map((t: any) => t.executedAt),
          ...sessionResults.map((s: any) => s.createdAt),
          ...caseCreations.map((c: any) => c.createdAt),
        ].filter(Boolean);

        const datesByDay = allDates.reduce((acc: any, date: any) => {
          const day = new Date(date);
          day.setUTCHours(0, 0, 0, 0);
          const dayStr = day.toISOString();
          if (!acc[dayStr]) {
            acc[dayStr] = day.toISOString();
          }
          return acc;
        }, {});

        const result = Object.values(datesByDay).map((d: any) => ({
          executedAt: d,
        }));
        return result;
      },
      groupBy: "executedAt",
      join: {},
      display: (val: any) => {
        if (!val || !val.executedAt) {
          return { executedAt: null };
        }
        const date = new Date(val.executedAt);
        date.setUTCHours(0, 0, 0, 0);
        return { executedAt: date.toISOString() };
      },
    },
  };
}

// Shared metric registry factory for user engagement
export function createUserEngagementMetricRegistry(
  isProjectSpecific: boolean = true
) {
  return {
    executionCount: {
      id: "executionCount",
      label: "Test Executions",
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        if (groupBy.length === 0) {
          const [manualCount, junitCount] = await Promise.all([
            db.testRunResults.count({
              where: manualResultWhere(projectId, isProjectSpecific, filters),
            }),
            db.jUnitTestResult.count({
              where: junitResultWhere(projectId, isProjectSpecific, filters),
            }),
          ]);
          return [{ executionCount: manualCount + junitCount }];
        }

        const rows = await fetchEngagementExecutionRows(
          db,
          projectId,
          isProjectSpecific,
          groupBy,
          filters
        );
        const grouped = groupEngagementRows(
          rows,
          groupBy,
          () => ({ executionCount: 0 }),
          (bucket) => {
            bucket.executionCount++;
          },
          filters?.dateGrouping
        );
        return Array.from(grouped.values());
      },
    },
    createdCaseCount: {
      id: "createdCaseCount",
      label: "Created Test Case Count",
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        // Check for both createdAt (Repository Stats) and executedAt (User Engagement)
        const hasDateDimension =
          groupBy.includes("createdAt") || groupBy.includes("executedAt");
        const _dateField = groupBy.includes("createdAt")
          ? "createdAt"
          : "executedAt";

        if (hasDateDimension) {
          const results = await db.repositoryCases.findMany({
            where: {
              ...(isProjectSpecific && projectId
                ? { projectId: Number(projectId) }
                : {}),
              isDeleted: false,
              ...buildDateFilter(filters, "createdAt"),
            },
            select: {
              createdAt: true,
              creatorId: true,
              projectId: true,
            },
          });

          const groupedResults = results.reduce((acc: any, result: any) => {
            const key = groupBy
              .map((field) => {
                if (field === "createdAt" || field === "executedAt") {
                  return bucketDateIso(result.createdAt, filters?.dateGrouping);
                } else if (field === "userId") {
                  return result.creatorId;
                }
                return result[field];
              })
              .join("|");

            if (!acc[key]) {
              acc[key] = {
                ...groupBy.reduce((obj: any, field) => {
                  if (field === "createdAt" || field === "executedAt") {
                    obj[field] = bucketDateIso(
                      result.createdAt,
                      filters?.dateGrouping
                    );
                  } else if (field === "userId") {
                    obj[field] = result.creatorId;
                  } else {
                    obj[field] = result[field];
                  }
                  return obj;
                }, {}),
                createdCaseCount: 0,
              };
            }
            acc[key].createdCaseCount++;
            return acc;
          }, {});

          return Object.values(groupedResults);
        }

        if (groupBy.length === 0) {
          const count = await db.repositoryCases.count({
            where: {
              ...(isProjectSpecific && projectId
                ? { projectId: Number(projectId) }
                : {}),
              isDeleted: false,
              ...buildDateFilter(filters, "createdAt"),
            },
          });
          return [{ createdCaseCount: count }];
        }

        // Manual grouping for other cases
        const results = await db.repositoryCases.findMany({
          where: {
            ...(isProjectSpecific && projectId
              ? { projectId: Number(projectId) }
              : {}),
            isDeleted: false,
            ...buildDateFilter(filters, "createdAt"),
          },
          select: {
            creatorId: true,
            projectId: true,
            creator: {
              select: {
                roleId: true,
                groups: {
                  select: {
                    groupId: true,
                  },
                },
              },
            },
          },
        });

        const grouped = new Map<string, any>();
        const recordsByGroup = new Map<string, any[]>();
        results.forEach((result: any) => {
          // Handle groupId specially - a user can be in multiple groups
          if (groupBy.includes("groupId")) {
            const userGroups = result.creator.groups || [];
            if (userGroups.length === 0) {
              // User is not in any group, skip this result for group dimension
              return;
            }

            // Create a separate entry for each group the user belongs to
            userGroups.forEach((groupAssignment: any) => {
              const key = groupBy
                .map((field) => {
                  if (field === "userId") return result.creatorId;
                  if (field === "projectId") return result.projectId;
                  if (field === "roleId") return result.creator.roleId;
                  if (field === "groupId") return groupAssignment.groupId;
                  return result[field];
                })
                .join("|");

              if (!grouped.has(key)) {
                const groupData: any = {};
                groupBy.forEach((field) => {
                  if (field === "userId") {
                    groupData.userId = result.creatorId;
                  } else if (field === "projectId") {
                    groupData.projectId = result.projectId;
                  } else if (field === "roleId") {
                    groupData.roleId = result.creator.roleId;
                  } else if (field === "groupId") {
                    groupData.groupId = groupAssignment.groupId;
                  } else {
                    groupData[field] = result[field];
                  }
                });
                groupData.createdCaseCount = 0;
                grouped.set(key, groupData);
                recordsByGroup.set(key, []);
                keepRowRecords(
                  groupData,
                  recordsByGroup.get(key)!,
                  (records) => ({ createdCaseCount: [...records].length })
                );
              }

              grouped.get(key).createdCaseCount++;
              recordsByGroup.get(key)!.push(result);
            });
          } else {
            // Normal grouping without groups
            const key = groupBy
              .map((field) => {
                if (field === "userId") return result.creatorId;
                if (field === "projectId") return result.projectId;
                if (field === "roleId") return result.creator.roleId;
                return result[field];
              })
              .join("|");

            if (!grouped.has(key)) {
              const groupData: any = {};
              groupBy.forEach((field) => {
                if (field === "userId") {
                  groupData.userId = result.creatorId;
                } else if (field === "projectId") {
                  groupData.projectId = result.projectId;
                } else if (field === "roleId") {
                  groupData.roleId = result.creator.roleId;
                } else {
                  groupData[field] = result[field];
                }
              });
              groupData.createdCaseCount = 0;
              grouped.set(key, groupData);
            }

            grouped.get(key).createdCaseCount++;
          }
        });

        return Array.from(grouped.values());
      },
    },
    sessionResultCount: {
      id: "sessionResultCount",
      label: "Session Result Count",
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        // Check for both createdAt and executedAt (User Engagement uses executedAt)
        const hasDateDimension =
          groupBy.includes("createdAt") || groupBy.includes("executedAt");

        if (hasDateDimension) {
          const results = await db.sessionResults.findMany({
            where: {
              isDeleted: false,
              session: {
                ...(isProjectSpecific && projectId
                  ? { projectId: Number(projectId) }
                  : {}),
                isDeleted: false,
              },
              ...buildDateFilter(filters, "createdAt"),
            },
            select: {
              createdAt: true,
              createdById: true,
              session: {
                select: {
                  projectId: true,
                },
              },
            },
          });

          const groupedResults = results.reduce((acc: any, result: any) => {
            const key = groupBy
              .map((field) => {
                if (field === "createdAt" || field === "executedAt") {
                  return bucketDateIso(result.createdAt, filters?.dateGrouping);
                } else if (field === "userId") {
                  return result.createdById;
                } else if (field === "projectId") {
                  return result.session.projectId;
                }
                return result[field];
              })
              .join("|");

            if (!acc[key]) {
              acc[key] = {
                ...groupBy.reduce((obj: any, field) => {
                  if (field === "createdAt" || field === "executedAt") {
                    obj[field] = bucketDateIso(
                      result.createdAt,
                      filters?.dateGrouping
                    );
                  } else if (field === "userId") {
                    obj[field] = result.createdById;
                  } else if (field === "projectId") {
                    obj[field] = result.session.projectId;
                  } else {
                    obj[field] = result[field];
                  }
                  return obj;
                }, {}),
                sessionResultCount: 0,
              };
            }
            acc[key].sessionResultCount++;
            return acc;
          }, {});

          return Object.values(groupedResults);
        }

        if (groupBy.length === 0) {
          const count = await db.sessionResults.count({
            where: {
              isDeleted: false,
              session: {
                ...(isProjectSpecific && projectId
                  ? { projectId: Number(projectId) }
                  : {}),
                isDeleted: false,
              },
              ...buildDateFilter(filters, "createdAt"),
            },
          });
          return [{ sessionResultCount: count }];
        }

        // Manual grouping for other cases
        const results = await db.sessionResults.findMany({
          where: {
            isDeleted: false,
            session: {
              ...(isProjectSpecific && projectId
                ? { projectId: Number(projectId) }
                : {}),
              isDeleted: false,
            },
            ...buildDateFilter(filters, "createdAt"),
          },
          select: {
            createdById: true,
            createdBy: {
              select: {
                roleId: true,
                groups: {
                  select: {
                    groupId: true,
                  },
                },
              },
            },
            session: {
              select: {
                projectId: true,
              },
            },
          },
        });

        const grouped = new Map<string, any>();
        const recordsByGroup = new Map<string, any[]>();
        results.forEach((result: any) => {
          // Handle groupId specially - a user can be in multiple groups
          if (groupBy.includes("groupId")) {
            const userGroups = result.createdBy.groups || [];
            if (userGroups.length === 0) {
              // User is not in any group, skip this result for group dimension
              return;
            }

            // Create a separate entry for each group the user belongs to
            userGroups.forEach((groupAssignment: any) => {
              const key = groupBy
                .map((field) => {
                  if (field === "userId") return result.createdById;
                  if (field === "projectId") return result.session.projectId;
                  if (field === "roleId") return result.createdBy.roleId;
                  if (field === "groupId") return groupAssignment.groupId;
                  return result[field];
                })
                .join("|");

              if (!grouped.has(key)) {
                const groupData: any = {};
                groupBy.forEach((field) => {
                  if (field === "userId") {
                    groupData.userId = result.createdById;
                  } else if (field === "projectId") {
                    groupData.projectId = result.session.projectId;
                  } else if (field === "roleId") {
                    groupData.roleId = result.createdBy.roleId;
                  } else if (field === "groupId") {
                    groupData.groupId = groupAssignment.groupId;
                  } else {
                    groupData[field] = result[field];
                  }
                });
                groupData.sessionResultCount = 0;
                grouped.set(key, groupData);
                recordsByGroup.set(key, []);
                keepRowRecords(
                  groupData,
                  recordsByGroup.get(key)!,
                  (records) => ({ sessionResultCount: [...records].length })
                );
              }

              grouped.get(key).sessionResultCount++;
              recordsByGroup.get(key)!.push(result);
            });
          } else {
            // Normal grouping without groups
            const key = groupBy
              .map((field) => {
                if (field === "userId") return result.createdById;
                if (field === "projectId") return result.session.projectId;
                if (field === "roleId") return result.createdBy.roleId;
                return result[field];
              })
              .join("|");

            if (!grouped.has(key)) {
              const groupData: any = {};
              groupBy.forEach((field) => {
                if (field === "userId") {
                  groupData.userId = result.createdById;
                } else if (field === "projectId") {
                  groupData.projectId = result.session.projectId;
                } else if (field === "roleId") {
                  groupData.roleId = result.createdBy.roleId;
                } else {
                  groupData[field] = result[field];
                }
              });
              groupData.sessionResultCount = 0;
              grouped.set(key, groupData);
            }

            grouped.get(key).sessionResultCount++;
          }
        });

        return Array.from(grouped.values());
      },
    },
    averageElapsed: {
      id: "averageElapsed",
      label: "Average Time per Execution",
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        if (groupBy.length === 0) {
          const [manualAgg, junitAgg] = await Promise.all([
            db.testRunResults.aggregate({
              where: manualResultWhere(projectId, isProjectSpecific, filters, {
                requireElapsed: true,
              }),
              _sum: { elapsed: true },
              _count: { elapsed: true },
            }),
            db.jUnitTestResult.aggregate({
              where: junitResultWhere(projectId, isProjectSpecific, filters, {
                requireTime: true,
              }),
              _sum: { time: true },
              _count: { time: true },
            }),
          ]);
          const count =
            (manualAgg._count.elapsed ?? 0) + (junitAgg._count.time ?? 0);
          const sum = (manualAgg._sum.elapsed ?? 0) + (junitAgg._sum.time ?? 0);
          return [{ averageElapsed: count > 0 ? sum / count : null }];
        }

        const rows = await fetchEngagementExecutionRows(
          db,
          projectId,
          isProjectSpecific,
          groupBy,
          filters,
          { requireElapsed: true }
        );
        const grouped = groupEngagementRows(
          rows,
          groupBy,
          () => ({ totalElapsed: 0, count: 0 }),
          (bucket, row) => {
            bucket.totalElapsed += row.elapsed || 0;
            bucket.count++;
          },
          filters?.dateGrouping
        );
        return Array.from(grouped.values()).map(
          ({ totalElapsed, count, ...dims }: any) => ({
            ...dims,
            averageElapsed: count > 0 ? totalElapsed / count : null,
          })
        );
      },
    },
    lastActiveDate: {
      id: "lastActiveDate",
      label: "Last Active Date",
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        // "Active" spans everything this report counts as engagement:
        // manual + automated executions, session results, and case creation.
        const projectScope =
          isProjectSpecific && projectId
            ? { projectId: Number(projectId) }
            : {};

        if (groupBy.length === 0) {
          const [manualAgg, junitAgg, sessionAgg, caseAgg] = await Promise.all([
            db.testRunResults.aggregate({
              where: manualResultWhere(projectId, isProjectSpecific, filters),
              _max: { executedAt: true },
            }),
            db.jUnitTestResult.aggregate({
              where: junitResultWhere(projectId, isProjectSpecific, filters),
              _max: { executedAt: true, createdAt: true },
            }),
            db.sessionResults.aggregate({
              where: {
                isDeleted: false,
                session: { ...projectScope, isDeleted: false },
                ...buildDateFilter(filters, "createdAt"),
              },
              _max: { createdAt: true },
            }),
            db.repositoryCases.aggregate({
              where: {
                ...projectScope,
                isDeleted: false,
                ...buildDateFilter(filters, "createdAt"),
              },
              _max: { createdAt: true },
            }),
          ]);
          const candidates = [
            manualAgg._max.executedAt,
            junitAgg._max.executedAt ?? junitAgg._max.createdAt,
            sessionAgg._max.createdAt,
            caseAgg._max.createdAt,
          ].filter(Boolean);
          const lastActiveDate = candidates.length
            ? new Date(
                Math.max(...candidates.map((d: any) => new Date(d).getTime()))
              )
            : null;
          return [{ lastActiveDate }];
        }

        const [executionRows, sessionRows, caseRows] = await Promise.all([
          fetchEngagementExecutionRows(
            db,
            projectId,
            isProjectSpecific,
            groupBy,
            filters
          ),
          db.sessionResults
            .findMany({
              where: {
                isDeleted: false,
                session: { ...projectScope, isDeleted: false },
                ...buildDateFilter(filters, "createdAt"),
              },
              select: {
                createdAt: true,
                createdById: true,
                createdBy: engagementUserSelect,
                session: { select: { projectId: true } },
              },
            })
            .then((rows: any[]) =>
              rows.map((r: any) => ({
                executedAt: r.createdAt,
                userId: r.createdById,
                roleId: r.createdBy?.roleId ?? null,
                groupIds: (r.createdBy?.groups ?? []).map(
                  (g: any) => g.groupId
                ),
                projectId: r.session.projectId,
              }))
            ),
          db.repositoryCases
            .findMany({
              where: {
                ...projectScope,
                isDeleted: false,
                ...buildDateFilter(filters, "createdAt"),
              },
              select: {
                createdAt: true,
                creatorId: true,
                creator: engagementUserSelect,
                projectId: true,
              },
            })
            .then((rows: any[]) =>
              rows.map((r: any) => ({
                executedAt: r.createdAt,
                userId: r.creatorId,
                roleId: r.creator?.roleId ?? null,
                groupIds: (r.creator?.groups ?? []).map((g: any) => g.groupId),
                projectId: r.projectId,
              }))
            ),
        ]);

        const grouped = groupEngagementRows(
          [...executionRows, ...sessionRows, ...caseRows],
          groupBy,
          () => ({ lastActiveDate: null }),
          (bucket, row) => {
            if (
              !bucket.lastActiveDate ||
              new Date(row.executedAt) > new Date(bucket.lastActiveDate)
            ) {
              bucket.lastActiveDate = row.executedAt;
            }
          },
          filters?.dateGrouping
        );
        return Array.from(grouped.values());
      },
    },
  };
}

// Shared issue tracking dimension registry factory
export function createIssueTrackingDimensionRegistry(
  isProjectSpecific: boolean = true
) {
  return {
    project: !isProjectSpecific
      ? {
          id: "project",
          label: "Project",
          getValues: async (db: DbClient, _projectId?: number) => {
            const projects = await db.projects.findMany({
              where: {
                isDeleted: false,
                // Only include projects that have issues
                OR: [
                  {
                    repositoryCases: {
                      some: {
                        caseIssues: {
                          some: {
                            issue: {
                              isDeleted: false,
                            },
                          },
                        },
                      },
                    },
                  },
                  {
                    sessions: {
                      some: {
                        issues: {
                          some: {
                            isDeleted: false,
                          },
                        },
                      },
                    },
                  },
                  {
                    testRuns: {
                      some: {
                        issues: {
                          some: {
                            isDeleted: false,
                          },
                        },
                      },
                    },
                  },
                ],
              },
              select: { id: true, name: true, iconUrl: true },
              orderBy: { name: "asc" },
            });
            return projects;
          },
          groupBy: "projectId",
          join: { project: true },
          display: (val: any) => ({
            name: val.name,
            id: val.id,
            iconUrl: val.iconUrl,
          }),
        }
      : undefined,
    creator: {
      id: "creator",
      label: "Creator",
      getValues: async (db: DbClient, projectId?: number) => {
        if (isProjectSpecific && projectId) {
          // Project-specific: creators across the project-relevant issues
          const issues = await findProjectIssues(db, Number(projectId), {
            include: {
              createdBy: {
                select: { id: true, name: true, email: true },
              },
            },
            distinct: ["createdById"],
          });

          return issues
            .map((issue: any) => issue.createdBy)
            .filter((creator: any) => creator);
        } else {
          // Cross-project: Get all users who have created issues
          const users = await db.user.findMany({
            where: {
              isDeleted: false,
              createdIssues: {
                some: {
                  isDeleted: false,
                },
              },
            },
            select: { id: true, name: true, email: true },
            orderBy: { name: "asc" },
          });
          return users;
        }
      },
      groupBy: "createdById",
      join: { createdBy: true },
      display: (val: any) => ({
        name: val.name,
        id: val.id,
        email: val.email,
      }),
    },
    issueType: {
      id: "issueType",
      label: "Issue Type",
      getValues: async (db: DbClient, projectId?: number) => {
        const results: Array<{
          id: string | null;
          name: string;
          iconUrl: string | null;
        }> = [];

        if (isProjectSpecific && projectId) {
          // Project-specific: distinct types across the project-relevant issues
          const issues = await findProjectIssues(db, Number(projectId), {
            select: {
              issueTypeName: true,
              issueTypeId: true,
              issueTypeIconUrl: true,
            },
            distinct: ["issueTypeName"],
          });

          // Check if there are issues without an issue type
          const hasUnknownType = issues.some(
            (issue: any) => issue.issueTypeName === null
          );
          if (hasUnknownType) {
            results.push({ id: null, name: "Unspecified", iconUrl: null });
          }

          // Add known issue types
          issues.forEach((issue: any) => {
            if (issue.issueTypeName) {
              results.push({
                id: issue.issueTypeId || issue.issueTypeName,
                name: issue.issueTypeName,
                iconUrl: issue.issueTypeIconUrl,
              });
            }
          });
        } else {
          // Cross-project: Check for issues without issue type
          const unknownTypeCount = await db.issue.count({
            where: {
              isDeleted: false,
              ...DEFECT_SCOPE_WHERE,
              issueTypeName: null,
            },
          });
          if (unknownTypeCount > 0) {
            results.push({ id: null, name: "Unspecified", iconUrl: null });
          }

          // Get all distinct issue types
          const issues = await db.issue.findMany({
            where: {
              isDeleted: false,
              ...DEFECT_SCOPE_WHERE,
              issueTypeName: { not: null },
            },
            select: {
              issueTypeName: true,
              issueTypeId: true,
              issueTypeIconUrl: true,
            },
            distinct: ["issueTypeName"],
            orderBy: { issueTypeName: "asc" },
          });

          issues.forEach((issue: any) => {
            results.push({
              id: issue.issueTypeId || issue.issueTypeName,
              name: issue.issueTypeName,
              iconUrl: issue.issueTypeIconUrl,
            });
          });
        }

        return results;
      },
      groupBy: "issueTypeName",
      join: {},
      display: (val: any) => ({
        name: val.name || "Unspecified",
        id: val.id,
        iconUrl: val.iconUrl,
      }),
    },
    issueTracker: {
      id: "issueTracker",
      label: "Issue Tracker",
      getValues: async (db: DbClient, projectId?: number) => {
        const results: Array<{
          id: number | null;
          name: string;
          provider: string | null;
        }> = [];

        if (isProjectSpecific && projectId) {
          // Project-specific: trackers across the project-relevant issues
          const issues = await findProjectIssues(db, Number(projectId), {
            include: {
              integration: {
                select: { id: true, name: true, provider: true },
              },
            },
            distinct: ["integrationId"],
          });

          // Check if there are issues without an integration (internal)
          const hasInternalIssues = issues.some(
            (issue: any) => issue.integrationId === null
          );
          if (hasInternalIssues) {
            results.push({ id: null, name: "Internal", provider: null });
          }

          // Add external integrations
          issues.forEach((issue: any) => {
            if (issue.integration) {
              results.push(issue.integration);
            }
          });
        } else {
          // Cross-project: Check for internal issues
          const internalIssueCount = await db.issue.count({
            where: {
              isDeleted: false,
              ...DEFECT_SCOPE_WHERE,
              integrationId: null,
            },
          });
          if (internalIssueCount > 0) {
            results.push({ id: null, name: "Internal", provider: null });
          }

          // Get all integrations that have issues
          const integrations = await db.integration.findMany({
            where: {
              isDeleted: false,
              issues: {
                some: {
                  isDeleted: false,
                },
              },
            },
            select: { id: true, name: true, provider: true },
            orderBy: { name: "asc" },
          });
          results.push(...integrations);
        }

        return results;
      },
      groupBy: "integrationId",
      join: { integration: true },
      display: (val: any) => ({
        name: val.name || "Internal",
        id: val.id,
        provider: val.provider,
      }),
    },
    issueStatus: {
      id: "issueStatus",
      label: "Issue Status",
      getValues: async (db: DbClient, projectId?: number) => {
        if (isProjectSpecific && projectId) {
          // Project-specific: distinct statuses across the project-relevant
          // issues
          const issues = await findProjectIssues(db, Number(projectId), {
            where: { status: { not: null } },
            select: { status: true },
            distinct: ["status"],
          });

          return issues.map((issue: any) => ({
            id: issue.status,
            name: issue.status,
          }));
        } else {
          // Cross-project: Get all distinct statuses
          const issues = await db.issue.findMany({
            where: {
              isDeleted: false,
              ...DEFECT_SCOPE_WHERE,
              status: { not: null },
            },
            select: { status: true },
            distinct: ["status"],
            orderBy: { status: "asc" },
          });

          return issues.map((issue: any) => ({
            id: issue.status,
            name: issue.status,
          }));
        }
      },
      groupBy: "status",
      join: {},
      display: (val: any) => ({
        name: val.name || "Unknown",
        id: val.id || "unknown",
      }),
    },
    priority: {
      id: "priority",
      label: "Priority",
      getValues: async (db: DbClient, projectId?: number) => {
        // Helper to normalize priority for case-insensitive grouping
        const normalizePriority = (priority: string) => {
          const lower = priority.toLowerCase().trim();
          // Capitalize first letter for display
          return lower.charAt(0).toUpperCase() + lower.slice(1);
        };

        if (isProjectSpecific && projectId) {
          // Project-specific: distinct priorities across the
          // project-relevant issues
          const issues = await findProjectIssues(db, Number(projectId), {
            where: { priority: { not: null } },
            select: { priority: true },
            distinct: ["priority"],
          });

          // Normalize priorities for case-insensitive grouping
          const uniquePriorities = new Map<string, string>();
          issues.forEach((issue: any) => {
            const normalized = normalizePriority(issue.priority);
            const key = normalized.toLowerCase();
            if (!uniquePriorities.has(key)) {
              uniquePriorities.set(key, normalized);
            }
          });

          return Array.from(uniquePriorities.values()).map((name) => ({
            id: name.toLowerCase(),
            name: name,
          }));
        } else {
          // Cross-project: Get all distinct priorities
          const issues = await db.issue.findMany({
            where: {
              isDeleted: false,
              ...DEFECT_SCOPE_WHERE,
              priority: { not: null },
            },
            select: { priority: true },
            distinct: ["priority"],
            orderBy: { priority: "asc" },
          });

          // Normalize priorities for case-insensitive grouping
          const uniquePriorities = new Map<string, string>();
          issues.forEach((issue: any) => {
            const normalized = normalizePriority(issue.priority);
            const key = normalized.toLowerCase();
            if (!uniquePriorities.has(key)) {
              uniquePriorities.set(key, normalized);
            }
          });

          return Array.from(uniquePriorities.values()).map((name) => ({
            id: name.toLowerCase(),
            name: name,
          }));
        }
      },
      groupBy: "priority",
      join: {},
      display: (val: any) => ({
        name: val.name || "Unknown",
        id: val.id || "unknown",
      }),
    },
    date: {
      id: "date",
      label: "Creation Date",
      getValues: async (db: DbClient, projectId?: number) => {
        if (isProjectSpecific && projectId) {
          // Project-specific: creation days across the project-relevant
          // issues
          const issues = await findProjectIssues(db, Number(projectId), {
            select: { createdAt: true },
            distinct: ["createdAt"],
            orderBy: { createdAt: "asc" },
          });

          // Group dates by day
          const datesByDay = issues.reduce((acc: any, curr: any) => {
            const day = new Date(curr.createdAt);
            day.setUTCHours(0, 0, 0, 0);
            const dayStr = day.toISOString();
            if (!acc[dayStr]) {
              acc[dayStr] = day.toISOString();
            }
            return acc;
          }, {});
          return Object.values(datesByDay).map((d: any) => ({ createdAt: d }));
        } else {
          // Cross-project: Get all issue creation dates
          const dates = await db.issue.findMany({
            where: { isDeleted: false, ...DEFECT_SCOPE_WHERE },
            select: { createdAt: true },
            distinct: ["createdAt"],
            orderBy: { createdAt: "asc" },
          });

          const datesByDay = dates.reduce((acc: any, curr: any) => {
            const day = new Date(curr.createdAt);
            day.setUTCHours(0, 0, 0, 0);
            const dayStr = day.toISOString();
            if (!acc[dayStr]) {
              acc[dayStr] = day.toISOString();
            }
            return acc;
          }, {});

          return Object.values(datesByDay).map((d: any) => ({
            createdAt: d,
          }));
        }
      },
      groupBy: "createdAt",
      join: {},
      display: (val: any) => {
        const date = new Date(val.createdAt);
        date.setUTCHours(0, 0, 0, 0);
        return { createdAt: date.toISOString() };
      },
    },
  };
}

// Helper to normalize priority for case-insensitive grouping
function normalizePriority(priority: string | null | undefined): string {
  if (!priority) return "unknown";
  const lower = priority.toLowerCase().trim();
  // Capitalize first letter for display
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

// Shared issue tracking metric registry factory
export function createIssueTrackingMetricRegistry(
  isProjectSpecific: boolean = true
) {
  return {
    issueCount: {
      id: "issueCount",
      label: "Issue Count",
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        if (isProjectSpecific && projectId) {
          // Project-specific implementation: direct-FK issues plus issues
          // linked through the project's cases, runs, and sessions.
          const issues = await findProjectIssues(db, Number(projectId), {
            where: buildDateFilter(filters, "createdAt"),
            include: {
              ...(groupBy.includes("createdById") ? { createdBy: true } : {}),
              ...(groupBy.includes("integrationId")
                ? { integration: true }
                : {}),
            },
          });

          // Handle no grouping (total count)
          if (groupBy.length === 0) {
            return [{ issueCount: issues.length }];
          }

          // Handle date grouping specially
          if (groupBy.includes("createdAt")) {
            // Group manually by date and other dimensions
            const grouped = new Map<string, any>();
            issues.forEach((issue: any) => {
              const key = groupBy
                .map((field) => {
                  if (field === "createdAt") {
                    return bucketDateIso(
                      issue.createdAt,
                      filters?.dateGrouping
                    );
                  } else if (field === "priority") {
                    // Normalize priority for case-insensitive grouping
                    return normalizePriority(issue[field]);
                  }
                  return issue[field] || "unknown";
                })
                .join("|");

              if (!grouped.has(key)) {
                const groupData: any = {};
                groupBy.forEach((field) => {
                  if (field === "createdAt") {
                    groupData.createdAt = bucketDateIso(
                      issue.createdAt,
                      filters?.dateGrouping
                    );
                  } else if (field === "createdById") {
                    groupData.createdById = issue.createdById;
                  } else if (field === "integrationId") {
                    groupData.integrationId = issue.integrationId;
                  } else if (field === "priority") {
                    // Normalize priority for case-insensitive grouping
                    groupData.priority = normalizePriority(issue.priority);
                  }
                });

                groupData.issueCount = 0;
                grouped.set(key, groupData);
              }

              grouped.get(key).issueCount++;
            });

            return Array.from(grouped.values());
          } else {
            // Use manual grouping for non-date fields
            const grouped = new Map<string, any>();
            issues.forEach((issue: any) => {
              const key = groupBy
                .map((field) => {
                  // Normalize priority for case-insensitive grouping
                  if (field === "priority") {
                    return normalizePriority(issue[field]);
                  }
                  return issue[field] || "unknown";
                })
                .join("|");

              if (!grouped.has(key)) {
                const groupData: any = {};
                groupBy.forEach((field) => {
                  // Normalize priority for case-insensitive grouping
                  if (field === "priority") {
                    groupData[field] = normalizePriority(issue[field]);
                  } else {
                    groupData[field] = issue[field];
                  }
                });
                groupData.issueCount = 0;
                grouped.set(key, groupData);
              }

              grouped.get(key).issueCount++;
            });

            return Array.from(grouped.values());
          }
        } else {
          // Cross-project implementation
          const dateWhere = buildDateFilter(filters, "createdAt");
          if (groupBy.includes("createdAt")) {
            const results = await db.issue.findMany({
              where: { isDeleted: false, ...DEFECT_SCOPE_WHERE, ...dateWhere },
              select: {
                createdAt: true,
                createdById: true,
                integrationId: true,
                issueTypeName: true,
                issueTypeId: true,
                issueTypeIconUrl: true,
                status: true,
                priority: true,
                projectId: true,
                // Get project ID through related entities as fallback
                caseIssues: {
                  select: { case: { select: { projectId: true } } },
                  take: 1,
                },
                sessions: {
                  select: { projectId: true },
                  take: 1,
                },
                testRuns: {
                  select: { projectId: true },
                  take: 1,
                },
              },
            });

            const groupedResults = results.reduce((acc: any, result: any) => {
              // Determine project ID from direct field or related entities
              const projectId =
                result.projectId ||
                result.caseIssues[0]?.case?.projectId ||
                result.sessions[0]?.projectId ||
                result.testRuns[0]?.projectId ||
                null;

              const key = groupBy
                .map((field) => {
                  if (field === "createdAt") {
                    return bucketDateIso(
                      result.createdAt,
                      filters?.dateGrouping
                    );
                  } else if (field === "projectId") {
                    return projectId;
                  } else if (field === "priority") {
                    // Normalize priority for case-insensitive grouping
                    return normalizePriority(result[field]);
                  }
                  return result[field] ?? "unknown";
                })
                .join("|");

              if (!acc[key]) {
                acc[key] = {
                  ...groupBy.reduce((obj: any, field) => {
                    if (field === "createdAt") {
                      obj[field] = bucketDateIso(
                        result.createdAt,
                        filters?.dateGrouping
                      );
                    } else if (field === "projectId") {
                      obj[field] = projectId;
                    } else if (field === "priority") {
                      // Normalize priority for case-insensitive grouping
                      obj[field] = normalizePriority(result[field]);
                    } else {
                      obj[field] = result[field];
                    }
                    return obj;
                  }, {}),
                  issueCount: 0,
                };
              }
              acc[key].issueCount++;
              return acc;
            }, {});

            return Object.values(groupedResults);
          }

          if (groupBy.length === 0) {
            const count = await db.issue.count({
              where: { isDeleted: false, ...DEFECT_SCOPE_WHERE, ...dateWhere },
            });
            return [{ issueCount: count }];
          }

          // For simple groupBy without project
          if (!groupBy.includes("projectId")) {
            const rawResults = await db.issue.groupBy({
              by: groupBy as Parameters<typeof db.issue.groupBy>[0]["by"],
              where: { isDeleted: false, ...DEFECT_SCOPE_WHERE, ...dateWhere },
              _count: { _all: true },
            });

            // If grouping by priority, we need to merge case-insensitive values
            if (groupBy.includes("priority")) {
              const merged = new Map<string, any>();
              rawResults.forEach((r: any) => {
                const normalizedPriority = normalizePriority(r.priority);
                const key = groupBy
                  .map((field) =>
                    field === "priority" ? normalizedPriority : r[field]
                  )
                  .join("|");

                if (!merged.has(key)) {
                  merged.set(key, {
                    ...groupBy.reduce((obj: any, field) => {
                      obj[field] =
                        field === "priority" ? normalizedPriority : r[field];
                      return obj;
                    }, {}),
                    issueCount: 0,
                  });
                }
                merged.get(key).issueCount += r._count._all;
              });
              return Array.from(merged.values());
            }

            return rawResults.map((r: any) => ({
              ...r,
              issueCount: r._count._all,
            }));
          }

          // For groupBy with project, we need a more complex query
          const results = await db.issue.findMany({
            where: { isDeleted: false, ...DEFECT_SCOPE_WHERE, ...dateWhere },
            select: {
              createdById: true,
              integrationId: true,
              issueTypeName: true,
              issueTypeId: true,
              issueTypeIconUrl: true,
              status: true,
              priority: true,
              projectId: true,
              caseIssues: {
                select: { case: { select: { projectId: true } } },
                take: 1,
              },
              sessions: {
                select: { projectId: true },
                take: 1,
              },
              testRuns: {
                select: { projectId: true },
                take: 1,
              },
            },
          });

          const groupedResults = results.reduce((acc: any, result: any) => {
            const projectId =
              result.projectId ||
              result.caseIssues[0]?.case?.projectId ||
              result.sessions[0]?.projectId ||
              result.testRuns[0]?.projectId ||
              null;

            const key = groupBy
              .map((field) => {
                if (field === "projectId") {
                  return projectId;
                } else if (field === "priority") {
                  // Normalize priority for case-insensitive grouping
                  return normalizePriority(result[field]);
                }
                return result[field] ?? "unknown";
              })
              .join("|");

            if (!acc[key]) {
              acc[key] = {
                ...groupBy.reduce((obj: any, field) => {
                  if (field === "projectId") {
                    obj[field] = projectId;
                  } else if (field === "priority") {
                    // Normalize priority for case-insensitive grouping
                    obj[field] = normalizePriority(result[field]);
                  } else {
                    obj[field] = result[field];
                  }
                  return obj;
                }, {}),
                issueCount: 0,
              };
            }
            acc[key].issueCount++;
            return acc;
          }, {});

          return Object.values(groupedResults);
        }
      },
    },
    linkedCaseCount: {
      id: "linkedCaseCount",
      label: "Linked Cases",
      // Distinct live cases linked to the group's issues. A case linked to
      // two issues in the same group counts once; the same report row can
      // therefore show 3 issues and 2 linked cases.
      aggregate: async (
        db: DbClient,
        projectId: number | undefined,
        groupBy: string[],
        filters?: any,
        _dims?: string[]
      ) => {
        const caseIssuesSelect = {
          caseIssues: {
            where: { case: { isDeleted: false } },
            select: {
              caseId: true,
              ...(groupBy.includes("projectId")
                ? { case: { select: { projectId: true } } }
                : {}),
            },
          },
        };

        let issues: any[];
        if (isProjectSpecific && projectId) {
          issues = await findProjectIssues(db, Number(projectId), {
            where: buildDateFilter(filters, "createdAt"),
            select: {
              id: true,
              createdAt: true,
              createdById: true,
              integrationId: true,
              issueTypeName: true,
              status: true,
              priority: true,
              ...caseIssuesSelect,
            },
          });
        } else {
          issues = await db.issue.findMany({
            where: {
              isDeleted: false,
              ...DEFECT_SCOPE_WHERE,
              ...buildDateFilter(filters, "createdAt"),
            },
            select: {
              id: true,
              createdAt: true,
              createdById: true,
              integrationId: true,
              issueTypeName: true,
              status: true,
              priority: true,
              projectId: true,
              ...caseIssuesSelect,
              ...(groupBy.includes("projectId")
                ? {
                    sessions: { select: { projectId: true }, take: 1 },
                    testRuns: { select: { projectId: true }, take: 1 },
                  }
                : {}),
            },
          });
        }

        if (groupBy.length === 0) {
          const uniqueCases = new Set<number>();
          issues.forEach((issue: any) =>
            issue.caseIssues.forEach((ci: any) => uniqueCases.add(ci.caseId))
          );
          return [{ linkedCaseCount: uniqueCases.size }];
        }

        // Same group keys as issueCount: bucketed creation date, normalized
        // priority, and the project resolved through linked entities when
        // the issue has no home project.
        const keyValue = (issue: any, field: string) => {
          if (field === "createdAt") {
            return bucketDateIso(issue.createdAt, filters?.dateGrouping);
          }
          if (field === "priority") {
            return normalizePriority(issue.priority);
          }
          if (field === "projectId") {
            return (
              issue.projectId ??
              issue.caseIssues[0]?.case?.projectId ??
              issue.sessions?.[0]?.projectId ??
              issue.testRuns?.[0]?.projectId ??
              null
            );
          }
          return issue[field];
        };

        const grouped = new Map<
          string,
          Record<string, unknown> & { cases: Set<number> }
        >();
        issues.forEach((issue: any) => {
          const key = groupBy
            .map((field) => keyValue(issue, field) ?? "unknown")
            .join("|");
          let group = grouped.get(key);
          if (!group) {
            group = { cases: new Set<number>() } as Record<string, unknown> & {
              cases: Set<number>;
            };
            groupBy.forEach((field) => {
              (group as any)[field] = keyValue(issue, field);
            });
            grouped.set(key, group);
          }
          issue.caseIssues.forEach((ci: any) => group!.cases.add(ci.caseId));
        });

        return Array.from(grouped.values()).map(({ cases, ...dims }) => {
          const row = { ...dims, linkedCaseCount: cases.size };
          // A case linked to issues in two rows is in both.
          if (groupBy.length > 1) {
            keepRowRecords(row, cases, (caseIds) => ({
              linkedCaseCount: new Set(caseIds).size,
            }));
          }
          return row;
        });
      },
    },
  };
}

// ==================== AUTOMATION TRENDS REPORT ====================

// Helper function to get week ending date (Sunday)
function getWeekEndDate(date: Date): Date {
  const weekEnd = new Date(date);
  const day = weekEnd.getUTCDay();
  // If Sunday (0), use current date; otherwise add days until Sunday
  const daysUntilSunday = day === 0 ? 0 : 7 - day;
  weekEnd.setUTCDate(weekEnd.getUTCDate() + daysUntilSunday);
  weekEnd.setUTCHours(23, 59, 59, 999);
  return weekEnd;
}

// Helper function to get week start date (Monday)
function _getWeekStartDate(weekEndDate: Date): Date {
  const weekStart = new Date(weekEndDate);
  weekStart.setUTCDate(weekStart.getUTCDate() - 6); // Go back 6 days (Sunday to Monday)
  weekStart.setUTCHours(0, 0, 0, 0);
  return weekStart;
}

// Automation Trends Dimension Registry
export function createAutomationTrendsDimensionRegistry(
  isProjectSpecific: boolean = true
) {
  return {
    project: !isProjectSpecific
      ? {
          id: "project",
          label: "Project",
          getValues: async (
            db: DbClient,
            projectId?: number,
            filters?: any
          ) => {
            const projects = await db.projects.findMany({
              where: {
                isDeleted: false,
                repositoryCases: {
                  some: {
                    isDeleted: false,
                    ...buildDateFilter(filters, "createdAt"),
                  },
                },
              },
              select: { id: true, name: true },
              orderBy: { name: "asc" },
            });
            return projects;
          },
          groupBy: "projectId",
          join: {
            project: {
              select: { id: true, name: true },
            },
          },
          display: (val: any) => ({ name: val.name, id: val.id }),
        }
      : undefined,
    weekEnding: {
      id: "weekEnding",
      label: "Week Ending",
      getValues: async (db: DbClient, projectId?: number, filters?: any) => {
        // Get all repository cases within the date range
        const cases = await db.repositoryCases.findMany({
          where: {
            ...(isProjectSpecific && projectId
              ? { projectId: Number(projectId) }
              : {}),
            isDeleted: false,
            ...buildDateFilter(filters, "createdAt"),
          },
          select: { createdAt: true },
        });

        // Group by week ending date
        const weeksByEnd = new Map<string, { weekEnding: string }>();
        cases.forEach((c: any) => {
          const weekEnd = getWeekEndDate(new Date(c.createdAt));
          const key = weekEnd.toISOString();
          if (!weeksByEnd.has(key)) {
            weeksByEnd.set(key, { weekEnding: key });
          }
        });

        // Sort by date
        return Array.from(weeksByEnd.values()).sort(
          (a, b) =>
            new Date(a.weekEnding).getTime() - new Date(b.weekEnding).getTime()
        );
      },
      groupBy: "weekEnding",
      join: {},
      display: (val: any) => {
        const date = new Date(val.weekEnding);
        return {
          weekEnding: date.toLocaleDateString("en-US", {
            year: "numeric",
            month: "long",
            day: "numeric",
            timeZone: "UTC",
          }),
        };
      },
    },
    priority: {
      id: "priority",
      label: "Priority",
      getValues: async (db: DbClient, projectId?: number, filters?: any) => {
        // Get the priority field
        const priorityField = await db.caseFields.findUnique({
          where: { systemName: "priority" },
          select: { id: true },
        });

        if (!priorityField) return [];

        // Get distinct priority values from case field values
        const values = await db.caseFieldValues.findMany({
          where: {
            fieldId: priorityField.id,
            testCase: {
              ...(isProjectSpecific && projectId
                ? { projectId: Number(projectId) }
                : {}),
              isDeleted: false,
              ...buildDateFilter(filters, "createdAt"),
            },
          },
          select: { value: true },
          distinct: ["value"],
        });

        // Return unique priority values
        const uniqueValues = new Map();
        values.forEach((v: any) => {
          if (v.value && typeof v.value === "string") {
            uniqueValues.set(v.value, { id: v.value, name: v.value });
          }
        });

        return Array.from(uniqueValues.values()).sort((a: any, b: any) =>
          a.name.localeCompare(b.name)
        );
      },
      groupBy: "priority",
      join: {},
      display: (val: any) => ({ name: val.name, id: val.id }),
    },
    automationStatus: {
      id: "automationStatus",
      label: "Automation Status",
      getValues: async () => {
        return [
          { id: "automated", name: "Automated" },
          { id: "manual", name: "Manual" },
        ];
      },
      groupBy: "automated",
      join: {},
      display: (val: any) => ({
        name: val.automated ? "Automated" : "Manual",
        id: val.automated ? "automated" : "manual",
      }),
    },
  };
}

// Automation Trends Metric Registry
export function createAutomationTrendsMetricRegistry(
  _isProjectSpecific: boolean = true
) {
  // Listing-only registry: the automation-trends POST is served by
  // handleAutomationTrendsPOST (utils/automationTrendsUtils.ts), so these
  // entries exist purely for the GET dimension/metric picker.
  return {
    automatedCount: {
      id: "automatedCount",
      label: "Automated Count",
    },
    manualCount: {
      id: "manualCount",
      label: "Manual Count",
    },
    totalCount: {
      id: "totalCount",
      label: "Total Count",
    },
    automationRate: {
      id: "automationRate",
      label: "Automation Rate %",
    },
  };
}
