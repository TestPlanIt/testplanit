import { IntegrationManager } from "@/lib/integrations/IntegrationManager";
import { baseDb } from "@/lib/db";
import {
  oauthReauthorizeUrl,
  reauthorizationBody,
} from "~/lib/integrations/errors";
import { FIXED_TRACKER_STATUSES } from "@/lib/integrations/fixedTrackerStatuses";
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
 * The statuses an issue tracker uses, from its adapter: a project's workflow
 * statuses where the tracker defines them per project (`projectKey`), its
 * global list, or the fixed states of trackers that only open and close.
 * A tracker that can't list statuses returns an empty list.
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
    const integrationId = Number(id);
    if (!Number.isInteger(integrationId)) {
      return NextResponse.json(
        { error: "Integration not found or inactive" },
        { status: 404 }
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

    // Fixed states need no tracker call, so no credentials either.
    const fixed = FIXED_TRACKER_STATUSES[integration.provider];
    if (fixed) {
      return NextResponse.json({ statuses: fixed });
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
      });
      if (!userAuth) {
        return NextResponse.json(
          { error: "User authentication required" },
          { status: 401 }
        );
      }
    }

    // On the integration's own credentials only a linked external project's
    // statuses are read. Without a project the tracker's own list is.
    let projectKey =
      new URL(request.url).searchParams.get("projectKey") || undefined;
    if (projectKey && integration.authType !== "OAUTH2") {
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
    if (!adapter.getStatuses) {
      return NextResponse.json({ statuses: [] });
    }

    const statuses = await adapter.getStatuses(projectKey);
    return NextResponse.json({ statuses });
  } catch (error) {
    console.error("Error fetching statuses:", error);
    const reauthorization = reauthorizationBody(error, provider, authUrl);
    if (reauthorization) {
      return NextResponse.json(reauthorization, { status: 401 });
    }
    return NextResponse.json(
      { error: "Failed to fetch statuses" },
      { status: 500 }
    );
  }
}

export const GET = withRequestRouting(handleGET);
