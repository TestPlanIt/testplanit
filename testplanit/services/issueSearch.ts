import type { Issue } from "~/zenstack/models";
import {
  collectIssueProjectIds,
  ISSUE_PROJECT_IDS_SELECT,
} from "~/lib/issues/projectMembershipWhere";
import type { DbClient } from "~/lib/zenstack";
import { SearchableEntityType } from "~/types/search";
import { extractTextFromNode } from "~/utils/extractTextFromJson";
import { resolveSearchDb } from "./searchTenant";
import {
  getElasticsearchClient,
  getEntityIndexName,
} from "./unifiedElasticsearchService";

/**
 * Type for issue with all required relations for indexing
 */
type IssueForIndexing = Issue & {
  createdBy: { name: string; image?: string | null };
  integration?: { name: string } | null;
  // Direct project relationship (preferred)
  project?: { id: number; name: string; iconUrl?: string | null } | null;
  // Fallback: Try to get project from any relationship
  projectMemberships?: Array<{
    project: { id: number; name: string; iconUrl?: string | null };
  }>;
  milestoneIssues?: Array<{
    milestone: {
      project: { id: number; name: string; iconUrl?: string | null };
    };
  }>;
  caseIssues?: Array<{
    case: { project: { id: number; name: string; iconUrl?: string | null } };
  }>;
  sessions?: Array<{
    project: { id: number; name: string; iconUrl?: string | null };
  }>;
  testRuns?: Array<{
    project: { id: number; name: string; iconUrl?: string | null };
  }>;
  sessionResults?: Array<{
    session: {
      project: { id: number; name: string; iconUrl?: string | null };
    };
  }>;
  testRunResults?: Array<{
    testRun: {
      project: { id: number; name: string; iconUrl?: string | null };
    };
  }>;
  testRunStepResults?: Array<{
    testRunResult: {
      testRun: {
        project: { id: number; name: string; iconUrl?: string | null };
      };
    };
  }>;
};

/**
 * Helper function to find project info from any issue relationship
 * Checks direct project relationship first, then falls back to relationship tables
 */
function getProjectFromIssue(issue: IssueForIndexing): {
  id: number;
  name: string;
  iconUrl?: string | null;
} | null {
  // Check direct project relationship first (most common and efficient)
  if (issue.project) {
    return issue.project;
  }

  // Fallback: a project that imported the issue
  if (issue.projectMemberships?.[0]?.project) {
    return issue.projectMemberships[0].project;
  }

  // Try repository cases
  if (issue.caseIssues?.[0]?.case?.project) {
    return issue.caseIssues[0].case.project;
  }

  // Try milestones
  if (issue.milestoneIssues?.[0]?.milestone?.project) {
    return issue.milestoneIssues[0].milestone.project;
  }

  // Try sessions
  if (issue.sessions?.[0]?.project) {
    return issue.sessions[0].project;
  }

  // Try test runs
  if (issue.testRuns?.[0]?.project) {
    return issue.testRuns[0].project;
  }

  // Try session results
  if (issue.sessionResults?.[0]?.session?.project) {
    return issue.sessionResults[0].session.project;
  }

  // Try test run results
  if (issue.testRunResults?.[0]?.testRun?.project) {
    return issue.testRunResults[0].testRun.project;
  }

  // Try test run step results
  if (issue.testRunStepResults?.[0]?.testRunResult?.testRun?.project) {
    return issue.testRunStepResults[0].testRunResult.testRun.project;
  }

  return null;
}

/**
 * Every project each issue is visible in, by issue id — the one predicate
 * `issueInProjectWhere` spells, read back through its select. Issues missing
 * from the result (or a client without the relations) are left to the
 * caller's fallback.
 */
async function reachableProjectIds(
  db: DbClient,
  issueIds: number[]
): Promise<Map<number, number[]>> {
  const reach = new Map<number, number[]>();
  const CHUNK = 500;
  for (let i = 0; i < issueIds.length; i += CHUNK) {
    const rows = await db.issue.findMany({
      where: { id: { in: issueIds.slice(i, i + CHUNK) } },
      select: { id: true, ...ISSUE_PROJECT_IDS_SELECT },
    });
    for (const row of rows ?? []) {
      if (typeof row?.id !== "number") continue;
      reach.set(row.id, [...collectIssueProjectIds(row)]);
    }
  }
  return reach;
}

/**
 * The document both writers index for an issue. `projectId` is the list of
 * every project the issue is visible in, with the displayed project first:
 * an issue row is shared across the projects that imported or linked it, so
 * a project-scoped search (and the projects facet) has to match any of them.
 * The display fields describe the first entry.
 */
function buildIssueDocument(
  issue: IssueForIndexing,
  projectInfo: { id: number; name: string; iconUrl?: string | null },
  projectIds: number[] | undefined
) {
  const noteText = issue.note ? extractTextFromNode(issue.note) : "";

  const searchableContent = [
    issue.name,
    issue.title,
    issue.description || "",
    issue.externalId || "",
    noteText,
    issue.integration?.name || "",
  ].join(" ");

  return {
    id: issue.id,
    projectId: [
      projectInfo.id,
      ...(projectIds ?? []).filter((id) => id !== projectInfo.id),
    ],
    projectName: projectInfo.name,
    projectIconUrl: projectInfo.iconUrl,
    name: issue.name,
    title: issue.title,
    description: issue.description,
    externalId: issue.externalId,
    note: noteText,
    url: (issue.data as any)?.url,
    issueSystem: issue.integration?.name || "Unknown",
    isDeleted: issue.isDeleted,
    isRequirement: issue.isRequirement,
    createdAt: issue.createdAt,
    createdById: issue.createdById,
    createdByName: issue.createdBy.name,
    createdByImage: issue.createdBy.image,
    searchableContent,
  };
}

/**
 * Index a single issue to Elasticsearch
 * @param issue - The issue to index
 * @param tenantId - Optional tenant ID for multi-tenant mode
 * @param projectIds - Every project the issue is visible in; defaults to the
 *   displayed project alone
 */
export async function indexIssue(
  issue: IssueForIndexing,
  tenantId?: string,
  projectIds?: number[]
): Promise<void> {
  const client = getElasticsearchClient();
  if (!client) {
    throw new Error("Elasticsearch client not available");
  }

  const indexName = getEntityIndexName(SearchableEntityType.ISSUE, tenantId);

  // Try to get project info from any linked relationship
  const projectInfo = getProjectFromIssue(issue);

  // Skip indexing if no project is found (orphaned issue)
  if (!projectInfo) {
    console.warn(
      `Issue ${issue.id} (${issue.name}) has no linked project, skipping indexing`
    );
    return;
  }

  await client.index({
    index: indexName,
    id: issue.id.toString(),
    document: buildIssueDocument(issue, projectInfo, projectIds),
    refresh: true,
  });
}

/**
 * Delete an issue from Elasticsearch
 * @param issueId - The ID of the issue to delete
 * @param tenantId - Optional tenant ID for multi-tenant mode
 */
export async function deleteIssueFromIndex(
  issueId: number,
  tenantId?: string
): Promise<void> {
  const client = getElasticsearchClient();
  if (!client) {
    console.warn("Elasticsearch client not available");
    return;
  }

  const indexName = getEntityIndexName(SearchableEntityType.ISSUE, tenantId);

  try {
    await client.delete({
      index: indexName,
      id: issueId.toString(),
      refresh: true,
    });
  } catch (error: any) {
    if (error.meta?.statusCode !== 404) {
      console.error("Failed to delete issue from index:", error);
    }
  }
}

/**
 * Sync a single issue to Elasticsearch
 * @param issueId - The ID of the issue to sync
 * @param dbClient - Optional Prisma client for tenant-specific queries
 * @param tenantId - Optional tenant ID for multi-tenant mode
 */
export async function syncIssueToElasticsearch(
  issueId: number,
  dbClient?: DbClient,
  tenantId?: string
): Promise<boolean> {
  const rawDb = resolveSearchDb(dbClient);
  const client = getElasticsearchClient();
  if (!client) {
    console.warn("Elasticsearch client not available");
    return false;
  }

  try {
    const issue = await rawDb.issue.findUnique({
      where: { id: issueId },
      include: {
        createdBy: true,
        integration: true,
        // Include direct project relationship (preferred)
        project: true,
        // Fallback: Check all possible relationships to find project
        projectMemberships: {
          take: 1,
          include: { project: true },
        },
        milestoneIssues: {
          take: 1,
          include: { milestone: { include: { project: true } } },
        },
        caseIssues: {
          take: 1,
          include: {
            case: {
              include: {
                project: true,
              },
            },
          },
        },
        sessions: {
          take: 1,
          include: {
            project: true,
          },
        },
        testRuns: {
          take: 1,
          include: {
            project: true,
          },
        },
        sessionResults: {
          take: 1,
          include: {
            session: {
              include: {
                project: true,
              },
            },
          },
        },
        testRunResults: {
          take: 1,
          include: {
            testRun: {
              include: {
                project: true,
              },
            },
          },
        },
        testRunStepResults: {
          take: 1,
          include: {
            testRunResult: {
              include: {
                testRun: {
                  include: {
                    project: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!issue) {
      console.warn(`Issue ${issueId} not found`);
      return false;
    }

    const reach = await reachableProjectIds(rawDb, [issueId]);

    // Index issue including deleted ones (filtering happens at search time based on admin permissions)
    // Note: indexIssue will skip issues without a valid project link
    await indexIssue(issue as IssueForIndexing, tenantId, reach.get(issueId));
    return true;
  } catch (error) {
    console.error(`Failed to sync issue ${issueId}:`, error);
    return false;
  }
}

/**
 * Bulk index issues for a project
 * @param projectId - The project ID to sync issues for
 * @param db - Prisma client instance
 * @param tenantId - Optional tenant ID for multi-tenant mode
 */
export async function syncProjectIssuesToElasticsearch(
  projectId: number,
  db: DbClient,
  tenantId?: string
): Promise<void> {
  const client = getElasticsearchClient();
  if (!client) {
    console.warn("Elasticsearch client not available");
    return;
  }

  const indexName = getEntityIndexName(SearchableEntityType.ISSUE, tenantId);

  console.log(
    `Starting issue sync for project ${projectId}${tenantId ? ` (tenant: ${tenantId})` : ""}`
  );

  // Find issues either by direct projectId or through any relationship
  const issues = await db.issue.findMany({
    where: {
      // Include deleted items (filtering happens at search time based on admin permissions)
      OR: [
        // Direct project relationship (preferred)
        { projectId, project: { isDeleted: false } },
        // Fallback: Find through relationships
        {
          projectMemberships: {
            some: { projectId, project: { isDeleted: false } },
          },
        },
        {
          milestoneIssues: {
            some: {
              milestone: {
                projectId,
                isDeleted: false,
                project: { isDeleted: false },
              },
            },
          },
        },
        {
          caseIssues: {
            some: { case: { projectId, project: { isDeleted: false } } },
          },
        },
        {
          sessions: {
            some: {
              projectId,
              isDeleted: false,
              project: { isDeleted: false },
            },
          },
        },
        {
          testRuns: {
            some: {
              projectId,
              isDeleted: false,
              project: { isDeleted: false },
            },
          },
        },
        {
          sessionResults: {
            some: {
              session: {
                projectId,
                isDeleted: false,
                project: { isDeleted: false },
              },
            },
          },
        },
        {
          testRunResults: {
            some: {
              testRun: {
                projectId,
                isDeleted: false,
                project: { isDeleted: false },
              },
            },
          },
        },
        {
          testRunStepResults: {
            some: {
              testRunResult: {
                testRun: {
                  projectId,
                  isDeleted: false,
                  project: { isDeleted: false },
                },
              },
            },
          },
        },
      ],
    },
    include: {
      createdBy: true,
      integration: true,
      // Include direct project relationship (preferred)
      project: true,
      // Fallback relationships
      projectMemberships: {
        where: { projectId, project: { isDeleted: false } },
        take: 1,
        include: { project: true },
      },
      milestoneIssues: {
        where: {
          milestone: {
            projectId,
            isDeleted: false,
            project: { isDeleted: false },
          },
        },
        take: 1,
        include: { milestone: { include: { project: true } } },
      },
      caseIssues: {
        where: { case: { projectId, project: { isDeleted: false } } },
        take: 1,
        include: { case: { include: { project: true } } },
      },
      sessions: {
        where: { projectId, isDeleted: false, project: { isDeleted: false } },
        take: 1,
        include: { project: true },
      },
      testRuns: {
        where: { projectId, isDeleted: false, project: { isDeleted: false } },
        take: 1,
        include: { project: true },
      },
      sessionResults: {
        where: {
          session: {
            projectId,
            isDeleted: false,
            project: { isDeleted: false },
          },
        },
        take: 1,
        include: {
          session: {
            include: { project: true },
          },
        },
      },
      testRunResults: {
        where: {
          testRun: {
            projectId,
            isDeleted: false,
            project: { isDeleted: false },
          },
        },
        take: 1,
        include: {
          testRun: {
            include: { project: true },
          },
        },
      },
      testRunStepResults: {
        where: {
          testRunResult: {
            testRun: {
              projectId,
              isDeleted: false,
              project: { isDeleted: false },
            },
          },
        },
        take: 1,
        include: {
          testRunResult: {
            include: {
              testRun: {
                include: { project: true },
              },
            },
          },
        },
      },
    },
  });

  if (issues.length === 0) {
    console.log("No issues to index");
    return;
  }

  const reach = await reachableProjectIds(
    db,
    issues.map((issue) => issue.id)
  );

  const bulkBody = [];
  let skippedCount = 0;

  for (const issue of issues) {
    // Try to get project info from any linked relationship
    const projectInfo = getProjectFromIssue(issue as IssueForIndexing);

    // Skip issues without a valid project link
    if (!projectInfo) {
      console.warn(`Issue ${issue.id} has no linked project, skipping`);
      skippedCount++;
      continue;
    }

    bulkBody.push({
      index: {
        _index: indexName,
        _id: issue.id.toString(),
      },
    });

    bulkBody.push(
      buildIssueDocument(
        issue as IssueForIndexing,
        projectInfo,
        reach.get(issue.id)
      )
    );
  }

  if (bulkBody.length === 0) {
    console.log(
      `No valid issues to index (${skippedCount} orphaned issues skipped)`
    );
    return;
  }

  try {
    const bulkResponse = await client.bulk({
      operations: bulkBody,
      refresh: true,
    });
    if (bulkResponse.errors) {
      const errorItems = bulkResponse.items.filter(
        (item: any) => item.index?.error
      );
      console.error(
        `Bulk indexing errors: ${errorItems.length} failed documents`
      );
      // Log detailed error information
      errorItems.slice(0, 10).forEach((item: any) => {
        if (item.index?.error) {
          console.error(`  Failed to index document ${item.index._id}:`);
          console.error(`    Error type: ${item.index.error.type}`);
          console.error(`    Error reason: ${item.index.error.reason}`);
          if (item.index.error.caused_by) {
            console.error(
              `    Caused by: ${JSON.stringify(item.index.error.caused_by)}`
            );
          }
        }
      });
      if (errorItems.length > 10) {
        console.error(`  ... and ${errorItems.length - 10} more errors`);
      }
    } else {
      console.log(
        `Successfully indexed ${bulkBody.length / 2} issues (${skippedCount} orphaned issues skipped)`
      );
    }
  } catch (error) {
    console.error("Failed to index issues:", error);
  }
}
