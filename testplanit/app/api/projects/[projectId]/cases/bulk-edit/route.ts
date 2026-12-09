import { ApplicationArea, ProjectAccessType } from "~/zenstack/models";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { auditedTransaction } from "~/lib/audit/auditedTransaction";
import { baseDb } from "~/lib/db";
import { auditBulkUpdate } from "~/lib/services/auditLog";
import { ISSUES_NOT_PERMITTED_MESSAGE } from "~/lib/issues/issuePermission";
import { userMayLinkIssues } from "~/lib/services/issueAccess";
import {
  applyBulkCaseEdit,
  BulkEditCasesNotFoundError,
} from "~/lib/services/bulkCaseEdit";
import { userCanAddEditArea } from "~/lib/services/projectPermissions";
import { isAlreadyPendingError, isReviewGateError } from "~/lib/utils/errors";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { getCurrentTenantId } from "~/lib/multiTenantDb";
import { syncIssueToElasticsearch } from "~/services/issueSearch";
import { syncRepositoryCasesInChunks } from "~/services/repositoryCaseSync";

/** The most cases one request may edit. */
const MAX_CASES = 50000;

// Schema for bulk edit request
const bulkEditSchema = z.object({
  caseIds: z.array(z.number().int()).max(MAX_CASES),
  updates: z.object({
    // Standard fields
    name: z.string().min(1).optional(),
    state: z.number().optional(),
    automated: z.boolean().optional(),
    estimate: z.number().optional(),
    tags: z
      .object({
        connect: z.array(z.object({ id: z.number() })).optional(),
        disconnect: z.array(z.object({ id: z.number() })).optional(),
      })
      .optional(),
    issues: z
      .object({
        connect: z.array(z.object({ id: z.number() })).optional(),
        disconnect: z.array(z.object({ id: z.number() })).optional(),
      })
      .optional(),
  }),
  customFieldUpdates: z
    .array(
      z.object({
        fieldId: z.number(),
        // `.optional()` is load-bearing on z.any(): JSON.stringify drops
        // undefined-valued keys, and zod 4.4+ rejects a MISSING key on a
        // bare z.any() property.
        value: z.any().optional(),
        operation: z.enum(["create", "update", "delete"]),
      })
    )
    .optional(),
  stepsUpdates: z
    .object({
      operation: z.enum(["replace", "search-replace"]),
      searchPattern: z.string().optional(),
      replacePattern: z.string().optional(),
      searchOptions: z
        .object({
          useRegex: z.boolean().optional(),
          caseSensitive: z.boolean().optional(),
        })
        .optional(),
      newSteps: z
        .array(
          z.object({
            step: z.any().optional(),
            expectedResult: z.any().optional(),
            order: z.number(),
          })
        )
        .optional(),
    })
    .optional(),
  createVersions: z.boolean().default(true),
});

type BulkEditRequest = z.infer<typeof bulkEditSchema>;

const handlePOST = withAuditContext(
  async (
    request: NextRequest,
    { params }: { params: Promise<{ projectId: string }> }
  ) => {
    try {
      const session = await getServerSession(authOptions);
      if (!session?.user?.id) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }

      const { projectId: projectIdParam } = await params;
      const projectId = parseInt(projectIdParam);
      if (isNaN(projectId)) {
        return NextResponse.json(
          { error: "Invalid project ID" },
          { status: 400 }
        );
      }

      // Verify user has access to the project
      const isAdmin = session.user.access === "ADMIN";
      const isProjectAdmin = session.user.access === "PROJECTADMIN";

      // Build the where clause for project access
      // This needs to account for all access paths: userPermissions, groupPermissions,
      // assignedUsers, and project defaultAccessType (GLOBAL_ROLE)
      const projectAccessWhere = isAdmin
        ? { id: projectId, isDeleted: false }
        : {
            id: projectId,
            isDeleted: false,
            OR: [
              // Direct user permissions
              {
                userPermissions: {
                  some: {
                    userId: session.user.id,
                    accessType: { not: ProjectAccessType.NO_ACCESS },
                  },
                },
              },
              // Group permissions
              {
                groupPermissions: {
                  some: {
                    group: {
                      assignedUsers: {
                        some: {
                          userId: session.user.id,
                        },
                      },
                    },
                    accessType: { not: ProjectAccessType.NO_ACCESS },
                  },
                },
              },
              // Project default GLOBAL_ROLE (any authenticated user with a role)
              {
                defaultAccessType: ProjectAccessType.GLOBAL_ROLE,
              },
              // Direct assignment to project with PROJECTADMIN access
              ...(isProjectAdmin
                ? [
                    {
                      assignedUsers: {
                        some: {
                          userId: session.user.id,
                        },
                      },
                    },
                  ]
                : []),
            ],
          };

      const project = await baseDb.projects.findFirst({
        where: projectAccessWhere,
      });

      if (!project) {
        return NextResponse.json(
          { error: "Project not found or access denied" },
          { status: 404 }
        );
      }

      // Parse and validate request body
      const body = await request.json();
      const validatedData: BulkEditRequest = bulkEditSchema.parse(body);

      // The writes below go through the base client, so the policies a
      // single edit meets — add/edit on the repository, and on restricted
      // fields for those — are checked here.
      const canEditCases = await userCanAddEditArea(
        session.user.id,
        projectId,
        ApplicationArea.TestCaseRepository,
        session.user.access
      );
      if (!canEditCases) {
        return NextResponse.json(
          {
            error:
              "You do not have permission to edit test cases in this project.",
          },
          { status: 403 }
        );
      }
      const editedFieldIds = [
        ...new Set(
          (validatedData.customFieldUpdates ?? []).map((u) => u.fieldId)
        ),
      ];
      if (editedFieldIds.length > 0) {
        const restricted = await baseDb.caseFields.findMany({
          where: { id: { in: editedFieldIds }, isRestricted: true },
          select: { displayName: true },
        });
        if (
          restricted.length > 0 &&
          !(await userCanAddEditArea(
            session.user.id,
            projectId,
            ApplicationArea.TestCaseRestrictedFields,
            session.user.access
          ))
        ) {
          return NextResponse.json(
            {
              error: `You do not have permission to change restricted field(s): ${restricted
                .map((f) => f.displayName)
                .join(", ")}.`,
            },
            { status: 403 }
          );
        }
      }

      // Attaching or detaching an issue takes Add/Edit on Issues as well.
      const linkedIssueIds = [
        ...(validatedData.updates.issues?.connect ?? []),
        ...(validatedData.updates.issues?.disconnect ?? []),
      ].map((issue) => issue.id);
      if (
        !(await userMayLinkIssues(session.user.id, projectId, linkedIssueIds))
      ) {
        return NextResponse.json(
          { error: ISSUES_NOT_PERMITTED_MESSAGE },
          { status: 403 }
        );
      }

      // One transaction for the whole selection: every case changes, or
      // none does. auditedTransaction sets app.audit_context once at the
      // transaction boundary so every row this writes — the case AND its
      // child/value tables (CaseFieldValues, Steps, versions) — is attributed
      // to the actor.
      const outcome = await auditedTransaction((tx) =>
        applyBulkCaseEdit(tx, {
          projectId,
          caseIds: validatedData.caseIds,
          updates: validatedData.updates,
          customFieldUpdates: validatedData.customFieldUpdates,
          stepsUpdates: validatedData.stepsUpdates,
          createVersions: validatedData.createVersions,
          userAccess: session.user.access,
        })
      );
      const result = outcome.result;

      // Not awaited: the index catches up after the answer, as it does for
      // a single edit.
      const tenantId = getCurrentTenantId();
      if (outcome.caseIds.length > 0) {
        void syncRepositoryCasesInChunks(outcome.caseIds, tenantId).catch(
          (error: unknown) => {
            console.error(
              "[cases/bulk-edit] search index update failed:",
              error
            );
          }
        );
      }
      for (const issueId of outcome.issueIds) {
        void syncIssueToElasticsearch(issueId, undefined, tenantId).catch(
          (error: unknown) => {
            console.error(
              `[cases/bulk-edit] search index update failed for issue ${issueId}:`,
              error
            );
          }
        );
      }

      // Audit the bulk update
      if (result.casesUpdated > 0) {
        await auditBulkUpdate(
          "RepositoryCases",
          result.casesUpdated,
          { caseIds: validatedData.caseIds },
          projectId
        );
      }

      return NextResponse.json({
        success: true,
        result,
      });
    } catch (error) {
      // Review & Approval (Plan 01-04): translate typed errors thrown from
      // assertReviewGatePasses into structured 403 / 409 responses BEFORE
      // the generic-error fallback. Detector order: ReviewGateError comes
      // from this route's preflight; AlreadyPendingError will surface from
      // ReviewRequest create paths landing in Phase 2.
      if (isReviewGateError(error)) {
        return NextResponse.json(
          {
            error: {
              code: error.code,
              entityType: error.entityType,
              entityId: error.entityId,
              toStateId: error.toStateId,
            },
          },
          { status: 403 }
        );
      }
      if (isAlreadyPendingError(error)) {
        return NextResponse.json(
          { error: { code: "PENDING_REVIEW_EXISTS" } },
          { status: 409 }
        );
      }

      if (error instanceof BulkEditCasesNotFoundError) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      if (error instanceof z.ZodError) {
        return NextResponse.json(
          { error: "Invalid request data", details: error.issues },
          { status: 400 }
        );
      }

      console.error("Error performing bulk edit:", error);
      return NextResponse.json(
        { error: "Failed to perform bulk edit" },
        { status: 500 }
      );
    }
  }
);

export const POST = withRequestRouting(handlePOST);
