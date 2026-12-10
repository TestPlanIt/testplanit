import { baseDb } from "@/lib/db";
import { IntegrationManager } from "@/lib/integrations/IntegrationManager";
import { toExternalIssueDetails } from "@/lib/integrations/issueDetails";
import { syncService } from "@/lib/integrations/services/SyncService";
import { getServerSession } from "next-auth/next";
import { NextRequest, NextResponse } from "next/server";
import { scopeReachesIssue } from "~/lib/integrations/externalProjectScope";
import { trackerIssueReadScope } from "~/lib/services/projectAccess";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

/**
 * Live details of one issue from its tracker, in the same shape whatever the
 * provider, for the hover popovers. `issueKey` is the key the issue is
 * stored under; a GitHub key without its repository is resolved from the
 * stored issue the same way a manual sync resolves it.
 */
async function handleGET(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const issueKey = searchParams.get("issueKey");
    const integrationIdParam = searchParams.get("integrationId");
    const integrationId = Number(integrationIdParam);

    if (!issueKey || !integrationIdParam || !Number.isInteger(integrationId)) {
      return NextResponse.json(
        { error: "Missing required parameters" },
        { status: 400 }
      );
    }

    // The issue is read with the integration's own credentials, so the
    // caller has to be someone who may see it.
    const scope = await trackerIssueReadScope(
      session.user,
      integrationId,
      issueKey
    );
    if (!scope) {
      return NextResponse.json({ error: "Issue not found" }, { status: 404 });
    }

    const integration = await baseDb.integration.findUnique({
      where: { id: integrationId, status: "ACTIVE" },
      select: { id: true, provider: true },
    });
    if (!integration) {
      return NextResponse.json(
        { error: "Integration not found or not active" },
        { status: 404 }
      );
    }

    const adapter = await IntegrationManager.getInstance().getAdapter(
      String(integrationId)
    );
    if (!adapter) {
      return NextResponse.json(
        { error: "Integration not found or not active" },
        { status: 404 }
      );
    }

    let issueRef = issueKey;
    if (integration.provider === "GITHUB") {
      try {
        issueRef = await syncService._resolveGitHubIssueIdForSync(
          baseDb,
          integrationId,
          issueKey
        );
      } catch {
        issueRef = issueKey;
      }
    }

    // An issue TestPlanIt does not hold yet is shown only when it belongs to
    // an external project the caller's projects link. A tracker error gets
    // the same answer there, so the two cannot be told apart.
    const issue = scope.unrestricted
      ? await adapter.getIssue(issueRef)
      : await adapter.getIssue(issueRef).catch(() => null);
    if (!issue || !scopeReachesIssue(scope, issue)) {
      return NextResponse.json({ error: "Issue not found" }, { status: 404 });
    }
    return NextResponse.json(
      toExternalIssueDetails(issue, integration.provider)
    );
  } catch (error: any) {
    console.error("Error fetching issue details:", error);

    if (
      error.message?.includes("401") ||
      error.message?.includes("Unauthorized")
    ) {
      return NextResponse.json(
        {
          error: "Authentication failed. Please check integration credentials.",
        },
        { status: 401 }
      );
    }

    return NextResponse.json(
      { error: error.message || "Failed to fetch issue details" },
      { status: 500 }
    );
  }
}

export const GET = withRequestRouting(handleGET);
