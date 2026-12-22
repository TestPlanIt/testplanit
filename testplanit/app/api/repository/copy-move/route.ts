import { getCurrentTenantId } from "@/lib/multiTenantDb";
import { enhanceWithAudit } from "~/lib/audit/enhanceWithAudit";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { enqueueWithAuditContext } from "~/lib/auditContextEnqueue";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { baseDb } from "~/lib/db";
import { findProjectDefaultTemplateId } from "~/lib/defaultTemplate";
import { getCopyMoveQueue } from "~/lib/queues";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { authOptions } from "~/server/auth";
import { ApplicationArea } from "~/zenstack/models";
import {
  findActiveRepository,
  getCasesWorkflowAssignments,
} from "~/lib/services/workflowStateMapping";
import { submitSchema } from "./schemas";
import { withRequestRouting } from "~/lib/db/requestRouting";

// Wrapped with withAuditContext so
// enqueueWithAuditContext below has an ALS frame. copyMoveWorker emits
// audit events at L778 / L796; this wrapper propagates the user's
// actorContext onto the job so the worker's ALS re-population attributes
// those audits to the originating user.
const handlePOST = withAuditContext(async (request: NextRequest) => {
  // 1. Auth
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // 2. Validate request body
  let body: ReturnType<typeof submitSchema.parse>;
  try {
    const raw = await request.json();
    const parsed = submitSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid request", details: parsed.error.flatten() },
        { status: 400 }
      );
    }
    body = parsed.data;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  // 3. Queue check
  const queue = getCopyMoveQueue();
  if (!queue) {
    return NextResponse.json(
      { error: "Background job queue is not available" },
      { status: 503 }
    );
  }

  try {
    // 4. User fetch + enhance
    const user = await baseDb.user.findUnique({
      where: { id: session.user.id },
      include: { role: { include: { rolePermissions: true } } },
    });

    const enhancedDb = await enhanceWithAudit(user ?? undefined);

    // 5. Source access check
    const sourceProject = await enhancedDb.projects.findFirst({
      where: { id: body.sourceProjectId },
    });
    if (!sourceProject) {
      return NextResponse.json(
        { error: "No access to source project" },
        { status: 403 }
      );
    }

    // 6. Target access check
    const targetProject = await enhancedDb.projects.findFirst({
      where: { id: body.targetProjectId },
    });
    if (
      !targetProject ||
      !(await userHasAreaPermission(
        session.user.id,
        body.targetProjectId,
        ApplicationArea.TestCaseRepository,
        "canAddEdit"
      ))
    ) {
      return NextResponse.json(
        { error: "No write access to target project" },
        { status: 403 }
      );
    }

    const targetFolder = await baseDb.repositoryFolders.findFirst({
      where: {
        id: body.targetFolderId,
        projectId: body.targetProjectId,
        isDeleted: false,
      },
      select: { id: true },
    });
    if (!targetFolder) {
      return NextResponse.json(
        { error: "Target folder not found in target project" },
        { status: 400 }
      );
    }
    if (body.targetRepositoryId) {
      const targetRepository = await baseDb.repositories.findFirst({
        where: {
          id: body.targetRepositoryId,
          projectId: body.targetProjectId,
          isDeleted: false,
        },
        select: { id: true },
      });
      if (!targetRepository) {
        return NextResponse.json(
          { error: "Target repository not found in target project" },
          { status: 400 }
        );
      }
    }

    // 7. Move check on the source. A move to another project deletes the
    // cases from the source, which takes Delete there; a move inside one
    // project only relocates them, which is an edit.
    if (body.operation === "move") {
      const leavesSourceProject = body.sourceProjectId !== body.targetProjectId;
      const hasSourceUpdateAccess = await userHasAreaPermission(
        session.user.id,
        body.sourceProjectId,
        ApplicationArea.TestCaseRepository,
        leavesSourceProject ? "canDelete" : "canAddEdit"
      );
      if (!hasSourceUpdateAccess) {
        return NextResponse.json(
          {
            error: leavesSourceProject
              ? "No delete access on source project for move operation (moving cases to another project deletes them from the source)"
              : "No update access on source project for move operation",
          },
          { status: 403 }
        );
      }
    }

    // 8. Admin/project-admin auto-assign templates
    if (body.autoAssignTemplates) {
      const canAutoAssign =
        user?.access === "ADMIN" || user?.access === "PROJECTADMIN";

      if (canAutoAssign) {
        // Fetch current target template assignments
        const targetTemplateAssignments =
          await enhancedDb.templateProjectAssignment.findMany({
            where: { projectId: body.targetProjectId },
          });

        const targetTemplateIdSet = new Set(
          targetTemplateAssignments.map(
            (a: { templateId: number }) => a.templateId
          )
        );

        // Fetch unique templateIds from source cases
        const sourceCases = await enhancedDb.repositoryCases.findMany({
          where: {
            id: { in: body.caseIds },
            projectId: body.sourceProjectId,
          },
          select: { templateId: true },
        });

        const uniqueSourceTemplateIds = [
          ...new Set(
            sourceCases.map((c: { templateId: number }) => c.templateId)
          ),
        ];

        const missingTemplateIds = uniqueSourceTemplateIds.filter(
          (id) => !targetTemplateIdSet.has(id)
        );

        // Create missing assignments (wrap each in try/catch — ZenStack may reject project admins without project access)
        for (const templateId of missingTemplateIds) {
          try {
            await enhancedDb.templateProjectAssignment.create({
              data: { templateId, projectId: body.targetProjectId },
            });
          } catch (err) {
            console.warn(
              "[copy-move/submit] auto-assign templateProjectAssignment failed, continuing:",
              err
            );
          }
        }
      }
      // If user has neither ADMIN nor PROJECTADMIN access, skip silently
    }

    // 9-11. Resolve target repository / default state / template. A move
    // within one project is a pure relocation — the worker derives the
    // repository from the target folder and reads neither a template nor a
    // workflow state — so these lookups (and their 400s) are skipped for it.
    const isSameProjectMove =
      body.operation === "move" &&
      body.sourceProjectId === body.targetProjectId;

    let resolvedTargetRepositoryId = body.targetRepositoryId;
    let resolvedTargetDefaultWorkflowStateId =
      body.targetDefaultWorkflowStateId;
    let resolvedTargetTemplateId = body.targetTemplateId;

    if (!isSameProjectMove) {
      if (!resolvedTargetRepositoryId) {
        const targetRepository = await findActiveRepository(
          enhancedDb as any,
          body.targetProjectId
        );
        if (!targetRepository) {
          return NextResponse.json(
            { error: "No active repository found in target project" },
            { status: 400 }
          );
        }
        resolvedTargetRepositoryId = targetRepository.id;
      }

      if (!resolvedTargetDefaultWorkflowStateId) {
        const targetStates = await getCasesWorkflowAssignments(
          enhancedDb as any,
          body.targetProjectId
        );
        const defaultState =
          targetStates.find((s) => s.isDefault) ?? targetStates[0];
        if (!defaultState) {
          return NextResponse.json(
            { error: "No default workflow state found in target project" },
            { status: 400 }
          );
        }
        resolvedTargetDefaultWorkflowStateId = defaultState.id;
      }

      if (!resolvedTargetTemplateId) {
        const targetTemplateAssignments =
          await enhancedDb.templateProjectAssignment.findMany({
            where: { projectId: body.targetProjectId },
          });

        if (!targetTemplateAssignments[0]) {
          return NextResponse.json(
            { error: "No template assignment found in target project" },
            { status: 400 }
          );
        }
        resolvedTargetTemplateId =
          (await findProjectDefaultTemplateId(
            enhancedDb as any,
            body.targetProjectId
          )) ?? targetTemplateAssignments[0].templateId;
      }
    }

    // 12. Enqueue job
    const jobData = {
      operation: body.operation,
      caseIds: body.caseIds,
      sourceProjectId: body.sourceProjectId,
      targetProjectId: body.targetProjectId,
      targetRepositoryId: resolvedTargetRepositoryId,
      targetFolderId: body.targetFolderId,
      conflictResolution: body.conflictResolution,
      sharedStepGroupResolution: body.sharedStepGroupResolution,
      userId: session.user.id,
      targetTemplateId: resolvedTargetTemplateId,
      targetDefaultWorkflowStateId: resolvedTargetDefaultWorkflowStateId,
      tenantId: getCurrentTenantId(),
      folderTree: body.folderTree,
    };

    const job = await enqueueWithAuditContext(queue, "copy-move", jobData);

    // 13. Return jobId
    return NextResponse.json({ jobId: job.id });
  } catch (error) {
    console.error("[copy-move/submit] error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
});

export const POST = withRequestRouting(handlePOST);
