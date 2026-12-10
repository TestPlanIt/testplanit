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
    const integrationId = id;

    // Get issueTypeId from query params
    const { searchParams } = new URL(request.url);
    const issueTypeId = searchParams.get("issueTypeId");

    if (!issueTypeId) {
      return NextResponse.json(
        { error: "Issue type ID is required" },
        { status: 400 }
      );
    }

    // Get the integration
    const integration = await baseDb.integration.findUnique({
      where: {
        id: parseInt(integrationId),
        status: "ACTIVE",
      },
    });

    if (!integration) {
      return NextResponse.json(
        { error: "Integration not found or inactive" },
        { status: 404 }
      );
    }

    // The lookup runs on the integration's connection, so the caller has to
    // be someone who can open a project that uses it.
    const scope = await externalProjectScope(
      session.user,
      parseInt(integrationId)
    );
    if (!scope) {
      return NextResponse.json(
        { error: "Integration not found or inactive" },
        { status: 404 }
      );
    }

    provider = integration.provider;

    // For OAuth2 integrations, check user auth
    if (integration.authType === "OAUTH2") {
      authUrl = oauthReauthorizeUrl(provider, integrationId);
      const userAuth = await baseDb.userIntegrationAuth.findFirst({
        where: {
          userId: session.user.id,
          integrationId: parseInt(integrationId),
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

    // The external project the request names, or the one an older project
    // configuration names.
    let projectKey = searchParams.get("projectKey") || scope.defaultRef;

    if (!projectKey) {
      return NextResponse.json(
        { error: "No external project configured" },
        { status: 400 }
      );
    }

    // On the integration's own credentials only a linked external project's
    // fields are read.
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

    // Initialize adapter through IntegrationManager
    const manager = IntegrationManager.getInstance();
    const adapter = await manager.getAdapter(
      integrationId,
      undefined,
      integration.authType === "OAUTH2" ? session.user.id : undefined
    );

    if (!adapter) {
      return NextResponse.json(
        { error: "Failed to initialize integration adapter" },
        { status: 500 }
      );
    }

    // Get issue type fields
    if (!adapter.getIssueTypeFields) {
      return NextResponse.json(
        {
          error: "This integration does not support fetching issue type fields",
        },
        { status: 400 }
      );
    }
    const fields = await adapter.getIssueTypeFields(projectKey, issueTypeId);

    return NextResponse.json({ fields });
  } catch (error) {
    console.error("Error fetching issue type fields:", error);
    const reauthorization = reauthorizationBody(error, provider, authUrl);
    if (reauthorization) {
      return NextResponse.json(reauthorization, { status: 401 });
    }
    return NextResponse.json(
      { error: "Failed to fetch issue type fields" },
      { status: 500 }
    );
  }
}

export const GET = withRequestRouting(handleGET);
