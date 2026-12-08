import { getEnhancedDb } from "@/lib/auth/utils";
import { ISSUES_NOT_PERMITTED_MESSAGE } from "~/lib/issues/issuePermission";
import {
  projectOfIssueLinkEntity,
  userMayEditIssues,
} from "~/lib/services/issueAccess";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

async function handlePOST(
  req: NextRequest,
  { params }: { params: Promise<{ issueId: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { entityType, entityId } = await req.json();
    const { issueId: issueIdParam } = await params;
    const issueId = parseInt(issueIdParam);

    if (!entityType || !entityId) {
      return NextResponse.json(
        { error: "Entity type and ID are required" },
        { status: 400 }
      );
    }

    const db = await getEnhancedDb(session);

    // Verify the issue exists and user has access
    const issue = await db.issue.findFirst({
      where: {
        id: issueId,
      },
    });

    if (!issue) {
      return NextResponse.json(
        { error: "Issue not found or access denied" },
        { status: 404 }
      );
    }

    // Attaching or detaching an issue takes Add/Edit on Issues where the
    // record lives; a requirement's links follow the record's own permission,
    // which the writes below ask for.
    if (!issue.isRequirement) {
      const projectId = await projectOfIssueLinkEntity(
        entityType,
        parseInt(entityId)
      );
      if (
        projectId !== null &&
        !(await userMayEditIssues(session.user.id, projectId))
      ) {
        return NextResponse.json(
          { error: ISSUES_NOT_PERMITTED_MESSAGE },
          { status: 403 }
        );
      }
    }

    // Disconnect the entity link
    // Relation field names must match the Issue model in schema.zmodel:
    // caseIssues (explicit join to RepositoryCases), sessions, testRuns,
    // testRunResults, testRunStepResults
    const includeArg = {
      createdBy: {
        select: {
          id: true,
          name: true,
          email: true,
        },
      },
    };

    // The RepositoryCases <-> Issue relation is an explicit join model
    // (RepositoryCaseIssue), so unlinking a test case is a deleteMany on the
    // join rather than a disconnect on the Issue relation.
    if (entityType === "testCase") {
      await db.repositoryCaseIssue.deleteMany({
        where: { issueId, caseId: parseInt(entityId) },
      });

      const updatedIssue = await db.issue.findUnique({
        where: { id: issueId },
        include: includeArg,
      });

      return NextResponse.json(updatedIssue);
    }

    const updateData: any = {};
    switch (entityType) {
      case "session":
        updateData.sessions = { disconnect: { id: parseInt(entityId) } };
        break;
      case "testRun":
        updateData.testRuns = { disconnect: { id: parseInt(entityId) } };
        break;
      case "testRunResult":
        updateData.testRunResults = { disconnect: { id: parseInt(entityId) } };
        break;
      case "testRunStepResult":
        updateData.testRunStepResults = {
          disconnect: { id: parseInt(entityId) },
        };
        break;
      default:
        return NextResponse.json(
          { error: "Invalid entity type" },
          { status: 400 }
        );
    }

    const updatedIssue = await db.issue.update({
      where: { id: issueId },
      data: updateData,
      include: includeArg,
    });

    return NextResponse.json(updatedIssue);
  } catch (error: any) {
    console.error("Error unlinking issue:", error);
    return NextResponse.json(
      { error: error.message || "Failed to unlink issue" },
      { status: 500 }
    );
  }
}

export const POST = withRequestRouting(handlePOST);
