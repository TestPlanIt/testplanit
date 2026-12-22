import { IntegrationManager } from "@/lib/integrations/IntegrationManager";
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

/**
 * GET /api/integrations/[id]/sprints?projectKey=
 *
 * The open (active and future) sprints on the project's boards — the only
 * sprints Jira lets a new issue be created into.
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

    let projectKey = request.nextUrl.searchParams.get("projectKey");
    if (!projectKey) {
      return NextResponse.json(
        { error: "projectKey is required" },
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

    if (integration.authType === "OAUTH2") {
      authUrl = oauthReauthorizeUrl(provider, integrationId);
      const userAuth = await baseDb.userIntegrationAuth.findFirst({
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

    // On the integration's own credentials only a linked external project's
    // sprints are listed.
    if (integration.authType !== "OAUTH2") {
      const linkedProject = reachableExternalProject(scope, projectKey);
      if (linkedProject === null) {
        return NextResponse.json(
          { error: EXTERNAL_PROJECT_NOT_LINKED_MESSAGE },
          { status: 403 }
        );
      }
      projectKey = linkedProject;
    }

    const adapter = await IntegrationManager.getInstance().getAdapter(
      String(integrationId),
      undefined,
      integration.authType === "OAUTH2" ? session.user.id : undefined
    );
    if (!adapter) {
      return NextResponse.json(
        { error: "Failed to initialize integration adapter" },
        { status: 500 }
      );
    }
    if (!adapter.getExternalMilestones) {
      return NextResponse.json({ sprints: [] });
    }

    const { items } = await adapter.getExternalMilestones({
      projectKey,
      kind: "ITERATION",
      includeClosed: false,
    });

    const sprints = items
      .filter((item) => item.kind === "ITERATION" && item.state !== "CLOSED")
      .sort(
        (a, b) =>
          (a.state === "ACTIVE" ? 0 : 1) - (b.state === "ACTIVE" ? 0 : 1)
      )
      .map((item) => ({ id: item.id, name: item.name, state: item.state }));

    return NextResponse.json({ sprints });
  } catch (error) {
    console.error("Error fetching sprints:", error);
    const reauthorization = reauthorizationBody(error, provider, authUrl);
    if (reauthorization) {
      return NextResponse.json(reauthorization, { status: 401 });
    }
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to fetch sprints",
      },
      { status: 500 }
    );
  }
}

export const GET = withRequestRouting(handleGET);
