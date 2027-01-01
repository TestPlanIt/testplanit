import { syncService } from "@/lib/integrations/services/SyncService";
import { JiraLinkService } from "@/lib/services/jira-link-service";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import { baseDb } from "~/lib/db";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { ISSUES_NOT_PERMITTED_MESSAGE } from "~/lib/issues/issuePermission";
import {
  type IssueLinkEntityType,
  projectOfIssueLinkEntity,
  userMayEditIssues,
} from "~/lib/services/issueAccess";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { ApplicationArea } from "~/zenstack/models";

interface LinkTargetIds {
  testCaseId?: number;
  testRunId?: number;
  testRunResultId?: number;
  testRunStepResultId?: number;
  sessionId?: number;
  sessionResultId?: number;
}

interface LinkTarget {
  projectId: number;
  /** The area whose Add/Edit permission covers this record's issue links. */
  area: ApplicationArea;
  /** True when the record is, or belongs to, a completed test run. */
  runCompleted: boolean;
}

/**
 * Every record the request names, with the project it belongs to. Null when
 * one of them does not exist or is in the trash. The service below writes
 * through the unrestricted client, so the route is where access is decided.
 */
async function resolveLinkTargets(
  ids: LinkTargetIds
): Promise<LinkTarget[] | null> {
  const targets: LinkTarget[] = [];
  if (ids.testCaseId) {
    const row = await baseDb.repositoryCases.findFirst({
      where: { id: ids.testCaseId, isDeleted: false },
      select: { projectId: true },
    });
    if (!row) return null;
    targets.push({
      projectId: row.projectId,
      area: ApplicationArea.TestCaseRepository,
      runCompleted: false,
    });
  }
  if (ids.testRunId) {
    const row = await baseDb.testRuns.findFirst({
      where: { id: ids.testRunId, isDeleted: false },
      select: { projectId: true, isCompleted: true },
    });
    if (!row) return null;
    targets.push({
      projectId: row.projectId,
      area: ApplicationArea.TestRuns,
      runCompleted: row.isCompleted,
    });
  }
  if (ids.testRunResultId) {
    const row = await baseDb.testRunResults.findFirst({
      where: {
        id: ids.testRunResultId,
        isDeleted: false,
        testRun: { isDeleted: false },
      },
      select: { testRun: { select: { projectId: true, isCompleted: true } } },
    });
    if (!row) return null;
    targets.push({
      projectId: row.testRun.projectId,
      area: ApplicationArea.TestRunResults,
      runCompleted: row.testRun.isCompleted,
    });
  }
  if (ids.testRunStepResultId) {
    const row = await baseDb.testRunStepResults.findFirst({
      where: {
        id: ids.testRunStepResultId,
        isDeleted: false,
        testRunResult: { isDeleted: false, testRun: { isDeleted: false } },
      },
      select: {
        testRunResult: {
          select: {
            testRun: { select: { projectId: true, isCompleted: true } },
          },
        },
      },
    });
    if (!row) return null;
    targets.push({
      projectId: row.testRunResult.testRun.projectId,
      area: ApplicationArea.TestRunResults,
      runCompleted: row.testRunResult.testRun.isCompleted,
    });
  }
  if (ids.sessionId) {
    const row = await baseDb.sessions.findFirst({
      where: { id: ids.sessionId, isDeleted: false },
      select: { projectId: true },
    });
    if (!row) return null;
    targets.push({
      projectId: row.projectId,
      area: ApplicationArea.Sessions,
      runCompleted: false,
    });
  }
  if (ids.sessionResultId) {
    const row = await baseDb.sessionResults.findFirst({
      where: {
        id: ids.sessionResultId,
        isDeleted: false,
        session: { isDeleted: false },
      },
      select: { session: { select: { projectId: true } } },
    });
    if (!row) return null;
    targets.push({
      projectId: row.session.projectId,
      area: ApplicationArea.SessionResults,
      runCompleted: false,
    });
  }
  return targets;
}

/**
 * Whether the tracker issue the request names is kept here as a requirement.
 * A requirement's links follow the permission of the record alone.
 */
async function namesRequirement(where: {
  externalId: string;
  integrationId?: number;
}): Promise<boolean> {
  const issue = await baseDb.issue.findFirst({
    where,
    select: { isRequirement: true },
  });
  return issue?.isRequirement === true;
}

/**
 * The response that refuses the request, or null when the signed-in user may
 * change the issue links of every record it names: Add/Edit where the record
 * lives and, unless the issue is a requirement, Add/Edit on Issues.
 */
async function refuseUnlessPermitted(
  userId: string,
  targets: LinkTarget[] | null,
  issueIsRequirement: boolean
): Promise<NextResponse | null> {
  if (!targets) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  for (const target of targets) {
    if (
      !(await userHasAreaPermission(
        userId,
        target.projectId,
        target.area,
        "canAddEdit"
      ))
    ) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    if (
      !issueIsRequirement &&
      !(await userMayEditIssues(userId, target.projectId))
    ) {
      return NextResponse.json(
        { error: ISSUES_NOT_PERMITTED_MESSAGE },
        { status: 403 }
      );
    }
  }
  return null;
}

/**
 * Fills in an issue that has just been linked for the first time. The link
 * stores its key, title and URL only; its type, status, priority and
 * description come with its first sync, and until then the issue shows the
 * default type icon and is missing from the type and status filters.
 *
 * An issue synced before is left alone. Not awaited: the link is saved
 * either way, and a later sync fills the row if this one fails.
 */
function syncNewlyLinkedIssue(
  userId: string,
  integrationId: number,
  externalId: string
): void {
  void (async () => {
    const integration = await baseDb.integration.findUnique({
      where: { id: integrationId },
      select: { provider: true },
    });
    // A Simple URL integration has no tracker to ask.
    if (!integration || integration.provider === "SIMPLE_URL") return;
    await syncService.performIssueRefresh(userId, integrationId, externalId, {
      // Any earlier sync is fresh enough.
      minFreshnessSeconds: Number.POSITIVE_INFINITY,
    });
  })().catch((error) =>
    console.error("Failed to sync a newly linked issue:", error)
  );
}

const linkIssueSchema = z
  .object({
    testCaseId: z.number().optional(),
    testRunId: z.number().optional(),
    testRunResultId: z.number().optional(),
    testRunStepResultId: z.number().optional(),
    sessionId: z.number().optional(),
    sessionResultId: z.number().optional(),
    jiraIssueKey: z.string(),
    jiraIssueId: z.string(),
    integrationId: z.number(),
    issueTitle: z.string().optional(),
    issueUrl: z.string().optional(),
  })
  .refine(
    (data) =>
      data.testCaseId ||
      data.testRunId ||
      data.testRunResultId ||
      data.testRunStepResultId ||
      data.sessionId ||
      data.sessionResultId,
    {
      error:
        "One of testCaseId, testRunId, testRunResultId, testRunStepResultId, sessionId, or sessionResultId must be provided",
    }
  );

async function handlePOST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const linkData = linkIssueSchema.parse(body);

    // An issue may still be linked to a completed run or one of its results:
    // the links are add-only there.
    const refusal = await refuseUnlessPermitted(
      session.user.id,
      await resolveLinkTargets(linkData),
      await namesRequirement({
        externalId: linkData.jiraIssueId,
        integrationId: linkData.integrationId,
      })
    );
    if (refusal) return refusal;

    if (linkData.testCaseId) {
      await JiraLinkService.linkTestCaseToJiraIssue(
        linkData.testCaseId,
        linkData.jiraIssueKey,
        linkData.jiraIssueId,
        linkData.integrationId,
        linkData.issueTitle,
        linkData.issueUrl
      );
    }

    if (linkData.testRunId) {
      await JiraLinkService.linkTestRunToJiraIssue(
        linkData.testRunId,
        linkData.jiraIssueKey,
        linkData.jiraIssueId,
        linkData.integrationId,
        linkData.issueTitle,
        linkData.issueUrl
      );
    }

    if (linkData.testRunResultId) {
      await JiraLinkService.linkTestRunResultToJiraIssue(
        linkData.testRunResultId,
        linkData.jiraIssueKey,
        linkData.jiraIssueId,
        linkData.integrationId,
        linkData.issueTitle,
        linkData.issueUrl
      );
    }

    if (linkData.sessionId) {
      await JiraLinkService.linkSessionToJiraIssue(
        linkData.sessionId,
        linkData.jiraIssueKey,
        linkData.jiraIssueId,
        linkData.integrationId,
        linkData.issueTitle,
        linkData.issueUrl
      );
    }

    if (linkData.sessionResultId) {
      await JiraLinkService.linkSessionResultToJiraIssue(
        linkData.sessionResultId,
        linkData.jiraIssueKey,
        linkData.jiraIssueId,
        linkData.integrationId,
        linkData.issueTitle,
        linkData.issueUrl
      );
    }

    if (linkData.testRunStepResultId) {
      await JiraLinkService.linkTestRunStepResultToJiraIssue(
        linkData.testRunStepResultId,
        linkData.jiraIssueKey,
        linkData.jiraIssueId,
        linkData.integrationId,
        linkData.issueTitle,
        linkData.issueUrl
      );
    }

    syncNewlyLinkedIssue(
      session.user.id,
      linkData.integrationId,
      linkData.jiraIssueId
    );

    // Fetch the linked issues to return the created issue with its database ID
    let linkedIssues = [];
    if (linkData.testCaseId) {
      linkedIssues = await JiraLinkService.getLinkedJiraIssues(
        linkData.testCaseId
      );
    } else if (linkData.testRunId) {
      linkedIssues = await JiraLinkService.getLinkedJiraIssuesForTestRun(
        linkData.testRunId
      );
    } else if (linkData.testRunResultId) {
      linkedIssues = await JiraLinkService.getLinkedJiraIssuesForTestRunResult(
        linkData.testRunResultId
      );
    } else if (linkData.testRunStepResultId) {
      linkedIssues =
        await JiraLinkService.getLinkedJiraIssuesForTestRunStepResult(
          linkData.testRunStepResultId
        );
    } else if (linkData.sessionId) {
      linkedIssues = await JiraLinkService.getLinkedJiraIssuesForSession(
        linkData.sessionId
      );
    } else if (linkData.sessionResultId) {
      linkedIssues = await JiraLinkService.getLinkedJiraIssuesForSessionResult(
        linkData.sessionResultId
      );
    }

    return NextResponse.json({
      success: true,
      message: "Successfully linked to Jira issue",
      linkedIssues,
    });
  } catch (error) {
    console.error("Error linking to Jira issue:", error);
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Failed to link issue",
      },
      { status: 500 }
    );
  }
}

export const POST = withRequestRouting(handlePOST);

const unlinkIssueSchema = z
  .object({
    testCaseId: z.number().optional(),
    testRunId: z.number().optional(),
    testRunResultId: z.number().optional(),
    testRunStepResultId: z.number().optional(),
    sessionId: z.number().optional(),
    sessionResultId: z.number().optional(),
    jiraIssueId: z.string(),
  })
  .refine(
    (data) =>
      data.testCaseId ||
      data.testRunId ||
      data.testRunResultId ||
      data.testRunStepResultId ||
      data.sessionId ||
      data.sessionResultId,
    {
      error:
        "One of testCaseId, testRunId, testRunResultId, testRunStepResultId, sessionId, or sessionResultId must be provided",
    }
  );

async function handleDELETE(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const unlinkData = unlinkIssueSchema.parse(body);

    const targets = await resolveLinkTargets(unlinkData);
    const refusal = await refuseUnlessPermitted(
      session.user.id,
      targets,
      await namesRequirement({ externalId: unlinkData.jiraIssueId })
    );
    if (refusal) return refusal;
    // The issue links of a completed run, and of its results, are add-only.
    if (targets?.some((target) => target.runCompleted)) {
      return NextResponse.json(
        {
          error:
            "This test run is completed. Issues can still be linked to it, but a linked issue can no longer be removed.",
          code: "RUN_COMPLETED",
        },
        { status: 409 }
      );
    }

    if (unlinkData.testCaseId) {
      await JiraLinkService.unlinkTestCaseFromJiraIssue(
        unlinkData.testCaseId,
        unlinkData.jiraIssueId
      );
    } else if (unlinkData.testRunId) {
      await JiraLinkService.unlinkTestRunFromJiraIssue(
        unlinkData.testRunId,
        unlinkData.jiraIssueId
      );
    } else if (unlinkData.testRunResultId) {
      await JiraLinkService.unlinkTestRunResultFromJiraIssue(
        unlinkData.testRunResultId,
        unlinkData.jiraIssueId
      );
    } else if (unlinkData.sessionId) {
      await JiraLinkService.unlinkSessionFromJiraIssue(
        unlinkData.sessionId,
        unlinkData.jiraIssueId
      );
    } else if (unlinkData.sessionResultId) {
      await JiraLinkService.unlinkSessionResultFromJiraIssue(
        unlinkData.sessionResultId,
        unlinkData.jiraIssueId
      );
    } else if (unlinkData.testRunStepResultId) {
      await JiraLinkService.unlinkTestRunStepResultFromJiraIssue(
        unlinkData.testRunStepResultId,
        unlinkData.jiraIssueId
      );
    }

    return NextResponse.json({
      success: true,
      message: "Successfully unlinked from Jira issue",
    });
  } catch (error) {
    console.error("Error unlinking from Jira issue:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to unlink issue",
      },
      { status: 500 }
    );
  }
}

export const DELETE = withRequestRouting(handleDELETE);

const getLinkedIssuesSchema = z
  .object({
    testCaseId: z.string().transform(Number).optional(),
    testRunId: z.string().transform(Number).optional(),
    testRunResultId: z.string().transform(Number).optional(),
    testRunStepResultId: z.string().transform(Number).optional(),
    sessionId: z.string().transform(Number).optional(),
    sessionResultId: z.string().transform(Number).optional(),
  })
  .refine(
    (data) =>
      data.testCaseId ||
      data.testRunId ||
      data.testRunResultId ||
      data.testRunStepResultId ||
      data.sessionId ||
      data.sessionResultId,
    {
      error:
        "One of testCaseId, testRunId, testRunResultId, testRunStepResultId, sessionId, or sessionResultId must be provided",
    }
  );

async function handleGET(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const params = getLinkedIssuesSchema.parse({
      testCaseId: searchParams.get("testCaseId") || undefined,
      testRunId: searchParams.get("testRunId") || undefined,
      testRunResultId: searchParams.get("testRunResultId") || undefined,
      testRunStepResultId: searchParams.get("testRunStepResultId") || undefined,
      sessionId: searchParams.get("sessionId") || undefined,
      sessionResultId: searchParams.get("sessionResultId") || undefined,
    });

    // The record decides who may read its links: a record in a project the
    // caller cannot open answers like a missing one.
    const named: Array<[IssueLinkEntityType, number | undefined]> = [
      ["testCase", params.testCaseId],
      ["testRun", params.testRunId],
      ["testRunResult", params.testRunResultId],
      ["testRunStepResult", params.testRunStepResultId],
      ["session", params.sessionId],
      ["sessionResult", params.sessionResultId],
    ];
    const [entityType, entityId] = named.find(([, id]) => id) ?? [];
    const projectId =
      entityType && entityId
        ? await projectOfIssueLinkEntity(entityType, entityId)
        : null;
    if (
      projectId === null ||
      !(await userHasProjectAccess(session.user, projectId))
    ) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    let linkedIssues = [];
    if (params.testCaseId) {
      linkedIssues = await JiraLinkService.getLinkedJiraIssues(
        params.testCaseId
      );
    } else if (params.testRunId) {
      linkedIssues = await JiraLinkService.getLinkedJiraIssuesForTestRun(
        params.testRunId
      );
    } else if (params.testRunResultId) {
      linkedIssues = await JiraLinkService.getLinkedJiraIssuesForTestRunResult(
        params.testRunResultId
      );
    } else if (params.testRunStepResultId) {
      linkedIssues =
        await JiraLinkService.getLinkedJiraIssuesForTestRunStepResult(
          params.testRunStepResultId
        );
    } else if (params.sessionId) {
      linkedIssues = await JiraLinkService.getLinkedJiraIssuesForSession(
        params.sessionId
      );
    } else if (params.sessionResultId) {
      linkedIssues = await JiraLinkService.getLinkedJiraIssuesForSessionResult(
        params.sessionResultId
      );
    }

    return NextResponse.json({
      success: true,
      linkedIssues,
    });
  } catch (error) {
    console.error("Error getting linked Jira issues:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to get linked issues",
      },
      { status: 500 }
    );
  }
}

export const GET = withRequestRouting(handleGET);
