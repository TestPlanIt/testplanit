import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { baseDb } from "~/lib/db";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { ApplicationArea } from "~/zenstack/models";

const updateProjectIntegrationSchema = z.object({
  config: z.record(z.string(), z.any()),
});

const handlePATCH = withAuditContext(
  async (
    request: NextRequest,
    {
      params,
    }: { params: Promise<{ projectId: string; integrationProjectId: string }> }
  ) => {
    try {
      const session = await getServerSession(authOptions);
      if (!session?.user) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }

      const { projectId: projectIdParam, integrationProjectId } = await params;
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
      const validatedData = updateProjectIntegrationSchema.parse(body);

      // Update project integration settings
      const projectIntegration = await baseDb.projectIntegration.update({
        where: {
          id: integrationProjectId,
          projectId,
        },
        data: {
          config: validatedData.config,
          updatedAt: new Date(),
        },
        include: {
          integration: true,
        },
      });

      return NextResponse.json({ projectIntegration });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return NextResponse.json(
          { error: "Invalid request data", details: error.issues },
          { status: 400 }
        );
      }

      console.error("Error updating project integration:", error);
      return NextResponse.json(
        { error: "Failed to update project integration" },
        { status: 500 }
      );
    }
  }
);

export const PATCH = withRequestRouting(handlePATCH);

const handleDELETE = withAuditContext(
  async (
    request: NextRequest,
    {
      params,
    }: { params: Promise<{ projectId: string; integrationProjectId: string }> }
  ) => {
    try {
      const session = await getServerSession(authOptions);
      if (!session?.user) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }

      const { projectId: projectIdParam, integrationProjectId } = await params;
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
          "canDelete"
        ))
      ) {
        return NextResponse.json(
          { error: "Insufficient permissions" },
          { status: 403 }
        );
      }

      // Delete project integration
      await baseDb.projectIntegration.delete({
        where: {
          id: integrationProjectId,
          projectId,
        },
      });

      return NextResponse.json({ success: true });
    } catch (error) {
      console.error("Error deleting project integration:", error);
      return NextResponse.json(
        { error: "Failed to delete project integration" },
        { status: 500 }
      );
    }
  }
);

export const DELETE = withRequestRouting(handleDELETE);
