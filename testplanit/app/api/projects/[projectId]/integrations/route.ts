import { ApplicationArea } from "~/zenstack/models";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { baseDb } from "~/lib/db";
import { syncService } from "~/lib/integrations/services/SyncService";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import {
  ensureIntegrationGrant,
  INTEGRATION_NOT_GRANTED_MESSAGE,
  integrationGrantScope,
} from "~/lib/services/connectionGrants";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

const createProjectIntegrationSchema = z.object({
  integrationId: z.number(),
  config: z.record(z.string(), z.any()).optional(),
});

async function handleGET(
  request: NextRequest,
  { params }: { params: Promise<{ projectId: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { projectId: projectIdParam } = await params;
    const projectId = parseInt(projectIdParam);

    if (
      Number.isNaN(projectId) ||
      !(await userHasProjectAccess(session.user, projectId))
    ) {
      return NextResponse.json({ error: "Project not found" }, { status: 404 });
    }

    // Get project integrations
    const projectIntegrations = await baseDb.projectIntegration.findMany({
      where: {
        projectId,
      },
      include: {
        integration: true,
      },
    });

    return NextResponse.json({ projectIntegrations });
  } catch (error) {
    console.error("Error fetching project integrations:", error);
    return NextResponse.json(
      { error: "Failed to fetch project integrations" },
      { status: 500 }
    );
  }
}

export const GET = withRequestRouting(handleGET);

const handlePOST = withAuditContext(
  async (
    request: NextRequest,
    { params }: { params: Promise<{ projectId: string }> }
  ) => {
    try {
      const session = await getServerSession(authOptions);
      if (!session?.user) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }

      const { projectId: projectIdParam } = await params;
      const projectId = parseInt(projectIdParam);

      const project = await baseDb.projects.findUnique({
        where: { id: projectId, isDeleted: false },
        select: { id: true },
      });

      if (
        !project ||
        !(await userHasAreaPermission(
          session.user.id,
          projectId,
          ApplicationArea.Settings,
          "canAddEdit"
        ))
      ) {
        return NextResponse.json(
          { error: "Insufficient permissions" },
          { status: 403 }
        );
      }

      const body = await request.json();
      const validatedData = createProjectIntegrationSchema.parse(body);

      // Check if integration exists and is active
      const integration = await baseDb.integration.findFirst({
        where: {
          id: validatedData.integrationId,
          status: "ACTIVE",
          isDeleted: false,
        },
      });

      if (!integration) {
        return NextResponse.json(
          { error: "Integration not found or inactive" },
          { status: 404 }
        );
      }

      // A system administrator's own link puts the project on a limited
      // integration's list; anyone else needs the project to be on it already.
      if (session.user.access === "ADMIN") {
        await baseDb.$transaction((tx) =>
          ensureIntegrationGrant(tx, integration.id, projectId)
        );
      } else if (
        !(await integrationGrantScope(baseDb, integration.id, projectId))
          .granted
      ) {
        return NextResponse.json(
          { error: INTEGRATION_NOT_GRANTED_MESSAGE },
          { status: 403 }
        );
      }

      // Capture the project's currently-active integration provider BEFORE
      // any deactivate/reactivate calls. If the provider changes, any
      // inbound webhook on the project is now orphaned (its adapterType is
      // locked to the old provider, so events would route into deadweight).
      // Hard-delete those rows post-switch — see cascade below.
      const priorActiveProjectIntegration =
        await baseDb.projectIntegration.findFirst({
          where: { projectId, isActive: true },
          include: { integration: { select: { provider: true } } },
        });
      const priorProvider =
        priorActiveProjectIntegration?.integration?.provider ?? null;

      // Check if this integration was previously assigned to the project
      const existingProjectIntegration =
        await baseDb.projectIntegration.findFirst({
          where: {
            projectId,
            integrationId: validatedData.integrationId,
          },
        });

      let projectIntegration;

      if (existingProjectIntegration) {
        // Deactivate other project integrations
        await baseDb.projectIntegration.updateMany({
          where: {
            projectId,
            isActive: true,
            NOT: {
              id: existingProjectIntegration.id,
            },
          },
          data: {
            isActive: false,
          },
        });

        // Reactivate the existing integration
        projectIntegration = await baseDb.projectIntegration.update({
          where: {
            id: existingProjectIntegration.id,
          },
          data: {
            isActive: true,
            config:
              validatedData.config || existingProjectIntegration.config || {},
          },
          include: {
            integration: true,
          },
        });
      } else {
        // Deactivate existing project integrations
        await baseDb.projectIntegration.updateMany({
          where: {
            projectId,
            isActive: true,
          },
          data: {
            isActive: false,
          },
        });

        // Create new project integration
        projectIntegration = await baseDb.projectIntegration.create({
          data: {
            projectId,
            integrationId: validatedData.integrationId,
            config: validatedData.config || {},
            isActive: true,
          },
          include: {
            integration: true,
          },
        });
      }

      // If the active integration's provider changed, any inbound webhook
      // configured for the project is locked to the OLD provider's adapter
      // and would silently drop or auto-create orphan rows after the
      // switch. Hard-delete to keep the inbound webhook 1:1 with the
      // project's assigned issue integration. WebhookConfig has no
      // soft-delete column; FK cascades clean up dedup + secrets rows
      // (deliveries SetNull-cascade, retained for audit history).
      if (priorProvider !== integration.provider) {
        await baseDb.webhookConfig.deleteMany({
          where: { projectId, direction: "INBOUND" },
        });
      }

      // The assignment stands whether or not the check can be queued.
      let unlinkedIssueCount = 0;
      try {
        ({ unlinkedIssueCount } = await syncService.queueUnlinkedIssueReconnect(
          session.user.id,
          validatedData.integrationId,
          projectId,
          { dbClient: baseDb }
        ));
      } catch (error) {
        console.error("Failed to queue the unlinked issue check:", error);
      }

      return NextResponse.json({ projectIntegration, unlinkedIssueCount });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return NextResponse.json(
          { error: "Invalid request data", details: error.issues },
          { status: 400 }
        );
      }

      console.error("Error creating project integration:", error);
      return NextResponse.json(
        { error: "Failed to create project integration" },
        { status: 500 }
      );
    }
  }
);

export const POST = withRequestRouting(handlePOST);
