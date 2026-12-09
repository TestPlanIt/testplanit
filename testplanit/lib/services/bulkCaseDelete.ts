import type { TxClient } from "~/lib/zenstack";
import { getAuditContext } from "~/lib/auditContext";
import {
  announceDeletionCancelledReviews,
  cancelReviewsForDeletedEntities,
} from "~/lib/services/reviewCancellation";
import {
  emitCasesUpdated,
  type RepositoryCaseRow,
} from "~/lib/webhooks/event-emitters/caseEvents";

/**
 * Many cases moved to the trash with one write.
 *
 * Deleting a selection through the model API, or a folder through the ORM,
 * handled each case on its own, so ten thousand cases took from half a
 * minute to over a minute. The rows are written here with plain SQL, and
 * what a single delete does around its row is done once for all of them:
 * the `case.updated` event of each case, and the cancellation of the
 * reviews the cases had in flight. The trigger on the table fills
 * `deletedAt` and `deletedById` from the audit context, as it does for a
 * single delete.
 *
 * After the transaction commits the caller brings the search documents of
 * `caseIds` up to date and calls `announceCancelledReviews`.
 */

/** Which cases to delete: listed ones, or all those in some folders. */
export type CasesToDelete =
  | { projectId: number; caseIds: readonly number[] }
  | { projectId: number; folderIds: readonly number[] };

export interface DeletedCases {
  /** The cases that were deleted. */
  caseIds: number[];
  /**
   * Tell the reviewers whose pending reviews the delete cancelled. Detached
   * and never throws; call it once the transaction has committed.
   */
  announceCancelledReviews: () => void;
}

/**
 * Soft-delete live cases of one project inside the caller's transaction.
 * Cases of another project, and cases already deleted, are left alone and
 * not counted.
 */
export async function softDeleteCases(
  tx: TxClient,
  target: CasesToDelete
): Promise<DeletedCases> {
  const { projectId } = target;
  // Locked, so the rows the events describe are the rows that are deleted.
  const before =
    "caseIds" in target
      ? await tx.$queryRaw<RepositoryCaseRow[]>`
          SELECT *
          FROM "RepositoryCases"
          WHERE id = ANY(${[...target.caseIds]}::int[])
            AND "projectId" = ${projectId}
            AND "isDeleted" = false
          ORDER BY id
          FOR UPDATE
        `
      : await tx.$queryRaw<RepositoryCaseRow[]>`
          SELECT *
          FROM "RepositoryCases"
          WHERE "folderId" = ANY(${[...target.folderIds]}::int[])
            AND "projectId" = ${projectId}
            AND "isDeleted" = false
          ORDER BY id
          FOR UPDATE
        `;
  if (before.length === 0) {
    return { caseIds: [], announceCancelledReviews: () => {} };
  }

  const ids = before.map((row) => row.id);
  const after = await tx.$queryRaw<RepositoryCaseRow[]>`
    UPDATE "RepositoryCases"
    SET "isDeleted" = true
    WHERE id = ANY(${ids}::int[])
    RETURNING *
  `;
  const afterById = new Map(after.map((row) => [row.id, row]));
  await emitCasesUpdated(
    before.flatMap((row) => {
      const deleted = afterById.get(row.id);
      return deleted ? [{ before: row, after: deleted }] : [];
    }),
    tx
  );

  const cancelled = await cancelReviewsForDeletedEntities(tx, "CASE", ids);
  const names = new Map(before.map((row) => [row.id, row.name ?? ""]));
  // Read now: the request's context may be gone when the announcement runs.
  const context = getAuditContext();
  const actor = {
    userId: context?.userId ?? null,
    userName: context?.userName ?? null,
  };

  return {
    caseIds: ids,
    announceCancelledReviews: () => {
      if (cancelled.length === 0) return;
      void announceDeletionCancelledReviews(cancelled, names, actor).catch(
        (error) =>
          console.error(
            "Failed to announce reviews cancelled by a case delete:",
            error
          )
      );
    },
  };
}
