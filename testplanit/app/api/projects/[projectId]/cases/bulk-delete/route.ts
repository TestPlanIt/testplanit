import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";

import { auditedTransaction } from "~/lib/audit/auditedTransaction";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { getCurrentTenantId } from "~/lib/multiTenantDb";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { softDeleteCases } from "~/lib/services/bulkCaseDelete";
import { authOptions } from "~/server/auth";
import { syncRepositoryCasesInChunks } from "~/services/repositoryCaseSync";
import { ApplicationArea } from "~/zenstack/models";

/**
 * POST /api/projects/[projectId]/cases/bulk-delete
 *
 * Moves cases of the project to the trash, all of them or none. Deleting a
 * selection used to be one many-row update through the model API, which
 * handled the cases one at a time and sent no `case.updated` event for any
 * of them.
 *
 * The write goes through the base client, so the permission a single delete
 * meets is asked here: Delete on the Test Case Repository. Cases outside
 * the project, or already deleted, are left alone and not counted.
 */

/** The most cases one request may delete. */
const MAX_CASES = 50000;

const requestSchema = z.object({
  caseIds: z.array(z.number().int().positive()).min(1).max(MAX_CASES),
});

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
      const projectId = Number(projectIdParam);
      if (!Number.isInteger(projectId) || projectId <= 0) {
        return NextResponse.json(
          { error: "Invalid project ID" },
          { status: 400 }
        );
      }

      const parsed = requestSchema.safeParse(await request.json());
      if (!parsed.success) {
        return NextResponse.json(
          { error: "Invalid request body", issues: parsed.error.issues },
          { status: 400 }
        );
      }
      const caseIds = Array.from(new Set(parsed.data.caseIds));

      const canDelete = await userHasAreaPermission(
        session.user.id,
        projectId,
        ApplicationArea.TestCaseRepository,
        "canDelete"
      );
      if (!canDelete) {
        return NextResponse.json(
          { error: "You do not have permission to delete test cases" },
          { status: 403 }
        );
      }

      const deleted = await auditedTransaction((tx) =>
        softDeleteCases(tx, { projectId, caseIds })
      );

      deleted.announceCancelledReviews();
      if (deleted.caseIds.length > 0) {
        // Not awaited: the index catches up after the answer, as it does
        // for a single delete.
        void syncRepositoryCasesInChunks(
          deleted.caseIds,
          getCurrentTenantId()
        ).catch((error: unknown) => {
          console.error(
            "[cases/bulk-delete] search index update failed:",
            error
          );
        });
      }

      return NextResponse.json({ deleted: deleted.caseIds.length });
    } catch (err) {
      console.error("[cases/bulk-delete] failed:", err);
      return NextResponse.json({ error: "Internal error" }, { status: 500 });
    }
  }
);

export const POST = withRequestRouting(handlePOST);
