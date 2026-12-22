import { getEnhancedDb } from "@/lib/auth/utils";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { getIntegrationClient } from "~/lib/integrations";
import {
  integrationErrorBody,
  responseStatusForIntegrationError,
  toIntegrationError,
} from "~/lib/integrations/errors";
import { authorizeProjectAdminForProject } from "~/lib/integrations/importAuthorization";
import {
  externalProjectAllowed,
  integrationGrantScope,
  type ExternalProjectRef,
} from "~/lib/services/connectionGrants";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

/**
 * GET /api/integrations/[id]/projects?projectId=
 *
 * The external projects the integration's connection reaches, for choosing
 * which ones a TestPlanIt project links. For system admins, and for the
 * users who manage the integration settings of `projectId`, a project that
 * uses this integration. With `projectId`, the list holds only what the
 * administrator's grant lets that project link; a system admin who leaves
 * `projectId` out gets everything.
 */
async function handleGET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  // Captured for the catch block, which needs the provider to build a typed
  // error and the auth type to decide whether re-authorization is offerable.
  let provider = "";
  let authType = "";

  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const db = await getEnhancedDb(session);
    const { id } = await params;
    const integrationId = parseInt(id);

    const projectIdParam = request.nextUrl.searchParams.get("projectId");
    const scopedProjectId =
      projectIdParam && /^[1-9]\d*$/.test(projectIdParam)
        ? parseInt(projectIdParam, 10)
        : null;

    if (session.user.access !== "ADMIN") {
      if (scopedProjectId === null) {
        return NextResponse.json(
          { error: "projectId is required" },
          { status: 400 }
        );
      }
      const projectId = scopedProjectId;
      const auth = await authorizeProjectAdminForProject(session, projectId);
      const projectIntegration = auth.ok
        ? await db.projectIntegration.findFirst({
            where: { projectId, integrationId, isActive: true },
            select: { id: true },
          })
        : null;
      if (!projectIntegration) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    }

    // Get the integration
    const integration = await db.integration.findFirst({
      where: {
        id: integrationId,
        status: "ACTIVE",
        isDeleted: false,
      },
    });

    if (!integration) {
      return NextResponse.json(
        { error: "Integration not found" },
        { status: 404 }
      );
    }

    provider = integration.provider;
    authType = integration.authType;

    // For API key integrations, we don't need user-specific auth
    let userAuth = null;
    if (integration.authType === "OAUTH2") {
      // Check if user has authentication for OAuth integrations
      userAuth = await db.userIntegrationAuth.findFirst({
        where: {
          userId: session.user.id,
          integrationId,
          isActive: true,
        },
      });

      if (!userAuth) {
        return NextResponse.json(
          { error: "Authentication required" },
          { status: 401 }
        );
      }
    }

    // Get integration client
    const client = await getIntegrationClient(integration, userAuth);

    // Fetch projects from the integration
    const reachable = await client.getProjects();

    if (scopedProjectId === null) {
      return NextResponse.json({ projects: reachable });
    }
    const scope = await integrationGrantScope(
      db,
      integrationId,
      scopedProjectId
    );
    if (!scope.granted) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const projects = reachable.filter((project: ExternalProjectRef) =>
      externalProjectAllowed(scope.externalProjects, project)
    );

    return NextResponse.json({ projects });
  } catch (error) {
    console.error("Error fetching integration projects:", error);

    const integrationError = toIntegrationError(error, provider);

    // An OAuth integration whose token was rejected is recoverable by
    // re-authorizing, and the settings UI branches on 401 to offer that. Every
    // other failure — including API-key credentials the provider rejected —
    // is not fixable by re-authorizing, so it returns the actionable message
    // instead of a re-auth prompt that would lead nowhere.
    if (integrationError.kind === "auth" && authType === "OAUTH2") {
      return NextResponse.json(
        { ...integrationErrorBody(integrationError), requiresAuth: true },
        { status: 401 }
      );
    }

    return NextResponse.json(integrationErrorBody(integrationError), {
      status: responseStatusForIntegrationError(integrationError),
    });
  }
}

export const GET = withRequestRouting(handleGET);
