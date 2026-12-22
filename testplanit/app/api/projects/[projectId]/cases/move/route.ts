import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";

import { auditedTransaction } from "~/lib/audit/auditedTransaction";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { baseDb } from "~/lib/db";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { getCurrentTenantId } from "~/lib/multiTenantDb";
import { userCanAddEditArea } from "~/lib/services/projectPermissions";
import {
  emitCasesUpdated,
  type RepositoryCaseRow,
} from "~/lib/webhooks/event-emitters/caseEvents";
import { authOptions } from "~/server/auth";
import { syncMovedRepositoryCasesToElasticsearch } from "~/services/repositoryCaseSync";
import { ApplicationArea } from "~/zenstack/models";

/**
 * POST /api/projects/[projectId]/cases/move
 *
 * Moves cases to another folder of the same project, all of them or none.
 * Dropping a selection on a folder used to send one update request per
 * case, at once: past a few thousand the browser refused to queue them and
 * the selection ended up split between the two folders.
 *
 * The write goes through the base client, so what a single update meets is
 * done here:
 *   - Add/Edit on the repository, and a target folder in this project;
 *   - a `case.updated` event for each case that moved, written with the
 *     move;
 *   - the new folder in each case's search document, after the move
 *     commits.
 *
 * Cases outside the project, deleted, or already in the folder are left
 * alone and not counted.
 */

/** The most cases one request may move. */
const MAX_CASES = 50000;

const requestSchema = z.object({
  folderId: z.number().int().positive(),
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
      const { folderId } = parsed.data;
      const caseIds = Array.from(new Set(parsed.data.caseIds));

      const canEdit = await userCanAddEditArea(
        session.user.id,
        projectId,
        ApplicationArea.TestCaseRepository,
        session.user.access
      );
      if (!canEdit) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }

      const folder = await baseDb.repositoryFolders.findFirst({
        where: { id: folderId, projectId, isDeleted: false },
        select: { id: true },
      });
      if (!folder) {
        return NextResponse.json(
          { error: "Folder not found" },
          { status: 404 }
        );
      }

      const movedIds = await auditedTransaction(async (tx) => {
        // Locked, so the rows the events describe are the rows that move.
        const before = await tx.$queryRaw<RepositoryCaseRow[]>`
          SELECT *
          FROM "RepositoryCases"
          WHERE id = ANY(${caseIds}::int[])
            AND "projectId" = ${projectId}
            AND "isDeleted" = false
            AND "folderId" <> ${folderId}
          FOR UPDATE
        `;
        if (before.length === 0) return [];

        const ids = before.map((row) => row.id);
        await tx.$executeRaw`
          UPDATE "RepositoryCases"
          SET "folderId" = ${folderId}
          WHERE id = ANY(${ids}::int[])
        `;
        await emitCasesUpdated(
          before.map((row) => ({ before: row, after: { ...row, folderId } })),
          tx
        );
        return ids;
      });

      if (movedIds.length > 0) {
        // Not awaited: the index catches up after the answer, as it does
        // for a single update.
        void syncMovedRepositoryCasesToElasticsearch(
          movedIds,
          folderId,
          getCurrentTenantId()
        ).catch((error: unknown) => {
          console.error(
            "[cases/move] search index update failed for folder",
            folderId,
            error
          );
        });
      }

      return NextResponse.json({ moved: movedIds.length });
    } catch (err) {
      console.error("[cases/move] failed:", err);
      return NextResponse.json({ error: "Internal error" }, { status: 500 });
    }
  }
);

export const POST = withRequestRouting(handlePOST);
