import { IntegrationManager } from "@/lib/integrations/IntegrationManager";
import type { CreateIssueMetadata } from "@/lib/integrations/adapters/IssueAdapter";
import { baseDb } from "@/lib/db";
import {
  oauthReauthorizeUrl,
  reauthorizationBody,
} from "~/lib/integrations/errors";
import { getServerSession } from "next-auth/next";
import { NextRequest, NextResponse } from "next/server";
import {
  EXTERNAL_PROJECT_NOT_LINKED_MESSAGE,
  reachableExternalProject,
} from "~/lib/integrations/externalProjectScope";
import { externalProjectScope } from "~/lib/services/projectAccess";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

const EMPTY_METADATA: CreateIssueMetadata = {
  labels: [],
  milestones: [],
  assignees: [],
  issueTypes: [],
};

/**
 * GET /api/integrations/[id]/create-metadata?projectKey=
 *
 * The labels, milestones, assignable users and issue types the create
 * form can offer for one tracker project. Trackers that take none of
 * these answer with empty lists.
 */
async function handleGET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  let provider = "";
  let authUrl: string | undefined;
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await params;
    const integrationId = parseInt(id);
    if (Number.isNaN(integrationId)) {
      return NextResponse.json(
        { error: "Invalid integration id" },
        { status: 400 }
      );
    }

    const integration = await baseDb.integration.findUnique({
      where: { id: integrationId, status: "ACTIVE" },
    });
    if (!integration) {
      return NextResponse.json(
        { error: "Integration not found or inactive" },
        { status: 404 }
      );
    }

    // The lookup runs on the integration's connection, so the caller has to
    // be someone who can open a project that uses it.
    const scope = await externalProjectScope(session.user, integrationId);
    if (!scope) {
      return NextResponse.json(
        { error: "Integration not found or inactive" },
        { status: 404 }
      );
    }

    provider = integration.provider;

    let userAuth: { id: string } | null = null;
    if (integration.authType === "OAUTH2") {
      authUrl = oauthReauthorizeUrl(provider, integrationId);
      userAuth = await baseDb.userIntegrationAuth.findFirst({
        where: {
          userId: session.user.id,
          integrationId,
          isActive: true,
        },
        select: { id: true },
      });
      if (!userAuth) {
        return NextResponse.json(
          { error: "User authentication required" },
          { status: 401 }
        );
      }
    }

    // The external project the request names, or the one an older project
    // configuration names.
    let projectKey =
      request.nextUrl.searchParams.get("projectKey") || scope.defaultRef;
    if (!projectKey) {
      return NextResponse.json(
        { error: "projectKey is required" },
        { status: 400 }
      );
    }

    // On the integration's own credentials only a linked external project's
    // create options are read.
    if (!userAuth) {
      const linkedProject = reachableExternalProject(scope, projectKey);
      if (linkedProject === null) {
        return NextResponse.json(
          { error: EXTERNAL_PROJECT_NOT_LINKED_MESSAGE },
          { status: 403 }
        );
      }
      projectKey = linkedProject;
    }

    const manager = IntegrationManager.getInstance();
    const adapter = await manager.getAdapter(
      String(integrationId),
      undefined,
      userAuth ? session.user.id : undefined
    );
    if (!adapter) {
      return NextResponse.json(
        { error: "Failed to initialize integration adapter" },
        { status: 500 }
      );
    }

    if (!adapter.getCreateIssueMetadata) {
      return NextResponse.json(EMPTY_METADATA);
    }

    const metadata = await adapter.getCreateIssueMetadata(projectKey);
    return NextResponse.json(metadata);
  } catch (error) {
    console.error("Error fetching create-issue metadata:", error);
    const reauthorization = reauthorizationBody(error, provider, authUrl);
    if (reauthorization) {
      return NextResponse.json(reauthorization, { status: 401 });
    }
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to fetch create-issue metadata",
      },
      { status: 500 }
    );
  }
}

export const GET = withRequestRouting(handleGET);
