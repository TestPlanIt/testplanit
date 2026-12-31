import { NextRequest, NextResponse } from "next/server";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { DELETED_USER_ID } from "~/lib/deletedUser";
import { getCurrentTenantId } from "~/lib/multiTenantDb";
import {
  planAttachmentFiles,
  type PurgedFileRow,
  removePlannedAttachmentFiles,
} from "~/lib/services/adminAttachmentActions";
import { captureAuditEvent } from "~/lib/services/auditLog";
import { enqueueRunCasesForecastUpdate } from "~/lib/services/forecastEnqueue";
import { updateHasParameters } from "~/lib/services/parameterMaintenance";
import { LEFT_OUT_OF_COPY } from "~/lib/runCaseRestoreReset";
import {
  ITERATION_OF_EARLIER_ROWS,
  RESULT_OF_EARLIER_ROWS,
  resultsOfEarlierRows,
} from "~/lib/services/resultRestore";
import { syncRunCaseStatusAfterResultRemoval } from "~/lib/services/runCaseStatusSync";
import { enqueueFailureTriageForRun } from "~/lib/services/triage/enqueue";
import {
  purgeUser,
  reassignPurgedUserInSearch,
  UserPurgeError,
} from "~/lib/services/userPurge";
import { isForeignKeyError, isNotFoundError } from "~/lib/utils/errors";
import { db } from "~/server/db";
import { checkAdminAuth, getTrashModel, TrashModel } from "../../shared";
import { withRequestRouting } from "~/lib/db/requestRouting";

// Coerces the URL segment to the model's primary-key type.
function parseItemId(
  entry: TrashModel,
  itemId: string
): { id: string | number } | { error: NextResponse } {
  if (entry.idType === "Int") {
    const parsedId = parseInt(itemId, 10);
    if (isNaN(parsedId)) {
      return {
        error: NextResponse.json(
          {
            error: `Invalid Item ID format for ${entry.modelName}. Expected integer.`,
          },
          { status: 400 }
        ),
      };
    }
    return { id: parsedId };
  }
  return { id: itemId };
}

function displayName(item: any): string | undefined {
  return item?.name || item?.title || item?.label || item?.email;
}

// Postgres: ... violates foreign key constraint "X_fkey" on table "X"
function referencingTable(error: any): string | undefined {
  const text = `${error?.message ?? ""} ${error?.dbErrorMessage ?? ""}`;
  return /violates foreign key constraint "[^"]+" on table "([^"]+)"/.exec(
    text
  )?.[1];
}

// PATCH handler for restoring an item (setting isDeleted = false)
const handlePATCH = withAuditContext(
  async (
    request: NextRequest,
    context: { params: Promise<{ itemType: string; itemId: string }> }
  ) => {
    const auth = await checkAdminAuth(request);
    if (auth.error) return auth.error;

    const params = await context.params;
    const { itemType, itemId } = params;
    const entry = getTrashModel(itemType);

    if (!entry) {
      return NextResponse.json({ error: "Invalid item type" }, { status: 404 });
    }

    if (!itemId) {
      return NextResponse.json(
        { error: "Item ID is required" },
        { status: 400 }
      );
    }

    const parsed = parseItemId(entry, itemId);
    if ("error" in parsed) return parsed.error;
    const idForQuery = parsed.id;

    if (entry.modelName === "User" && idForQuery === DELETED_USER_ID) {
      return NextResponse.json(
        {
          error:
            "This is a system user that holds the content of purged users. It cannot be restored.",
        },
        { status: 400 }
      );
    }

    if (
      entry.modelName === "TestRunResults" &&
      (await resultsOfEarlierRows(db as never, [{ id: idForQuery as number }]))
        .length > 0
    ) {
      return NextResponse.json(
        {
          error: RESULT_OF_EARLIER_ROWS.message,
          code: RESULT_OF_EARLIER_ROWS.code,
        },
        { status: 409 }
      );
    }

    if (
      entry.modelName === "TestRunCaseIteration" &&
      (await db.testRunCaseIteration.count({
        where: { id: idForQuery as number, ...LEFT_OUT_OF_COPY },
      })) > 0
    ) {
      return NextResponse.json(
        {
          error: ITERATION_OF_EARLIER_ROWS.message,
          code: ITERATION_OF_EARLIER_ROWS.code,
        },
        { status: 409 }
      );
    }

    try {
      const restoredItem = await entry.model.update({
        where: { id: idForQuery as any },
        data: { isDeleted: false },
      });

      // Restoring a result can make it the newest one for its run-case again,
      // so re-derive the case's denormalized status. Without this the run keeps
      // showing the outcome it fell back to when the result was deleted. Same
      // helper the delete path uses, so both directions agree.
      //
      // The purge (DELETE) handler needs no equivalent: it only ever removes
      // rows that are already soft-deleted, which the status was already
      // re-derived without.
      if (entry.modelName === "TestRunResults") {
        const restored = restoredItem as {
          testRunCaseId?: number;
          iterationId?: number | null;
        };
        if (restored.testRunCaseId != null) {
          await syncRunCaseStatusAfterResultRemoval(db as any, {
            testRunCaseId: restored.testRunCaseId,
            iterationId: restored.iterationId ?? null,
          });
        }
      }

      // This route writes through the client without side effects, so the jobs
      // that recount the run's failure patterns and recompute the forecasts of
      // its cases are queued here.
      if (entry.modelName === "TestRuns") {
        const run = restoredItem as unknown as {
          id: number;
          projectId: number;
        };
        await enqueueFailureTriageForRun({
          testRunId: run.id,
          projectId: run.projectId,
          tenantId: getCurrentTenantId(),
          recomputeStats: true,
        });
        await enqueueRunCasesForecastUpdate(
          db as any,
          run.id,
          getCurrentTenantId()
        );
      }

      if (entry.modelName === "TestCaseParameter") {
        await updateHasParameters(
          (restoredItem as unknown as { testCaseId: number }).testCaseId,
          db as any
        );
      }

      // Audit the restore operation
      await captureAuditEvent({
        action: "UPDATE",
        entityType: entry.modelName,
        entityId: String(idForQuery),
        entityName: displayName(restoredItem),
        metadata: {
          operation: "restore_from_trash",
        },
      });

      return NextResponse.json(restoredItem);
    } catch (error: any) {
      console.error(`Failed to restore ${itemType} with ID ${itemId}:`, error);
      if (isNotFoundError(error)) {
        return NextResponse.json(
          {
            error: `${entry.modelName} with ID ${itemId} not found or already not deleted.`,
          },
          { status: 404 }
        );
      }
      return NextResponse.json(
        {
          error: `Failed to restore ${entry.modelName}: ${error.message}`,
        },
        { status: 500 }
      );
    }
  }
);

export const PATCH = withRequestRouting(handlePATCH);

// DELETE handler for purging an item (hard delete)
const handleDELETE = withAuditContext(
  async (
    request: NextRequest,
    context: { params: Promise<{ itemType: string; itemId: string }> }
  ) => {
    const auth = await checkAdminAuth(request);
    if (auth.error) return auth.error;

    const params = await context.params;
    const { itemType, itemId } = params;
    const entry = getTrashModel(itemType);

    if (!entry) {
      return NextResponse.json({ error: "Invalid item type" }, { status: 404 });
    }

    if (!itemId) {
      return NextResponse.json(
        { error: "Item ID is required" },
        { status: 400 }
      );
    }

    const parsed = parseItemId(entry, itemId);
    if ("error" in parsed) return parsed.error;
    const idForQuery = parsed.id;

    try {
      if (entry.modelName === "User") {
        const { user, reassigned } = await purgeUser(db, String(idForQuery));

        await captureAuditEvent({
          action: "DELETE",
          entityType: entry.modelName,
          entityId: user.id,
          entityName: displayName(user),
          metadata: {
            operation: "permanent_delete",
            purgedFromTrash: true,
            contentReassignedTo: DELETED_USER_ID,
            reassigned,
          },
        });

        try {
          await reassignPurgedUserInSearch(user.id, getCurrentTenantId());
        } catch (searchError) {
          console.error(
            `[PURGE /api/admin/trash/${itemType}/${itemId}] Failed to update the search index for the purged user. Error:`,
            searchError
          );
          // The DB purge already succeeded; report success and log the miss.
        }

        return NextResponse.json(
          {
            message: `${entry.modelName} with ID ${itemId} purged successfully.`,
            reassigned,
          },
          { status: 200 }
        );
      }

      const itemToPurge = await entry.model.findUnique({
        where: { id: idForQuery as any },
      });

      if (!itemToPurge) {
        return NextResponse.json(
          { error: `${entry.modelName} with ID ${itemId} not found.` },
          { status: 404 }
        );
      }

      if (!(itemToPurge as any).isDeleted) {
        return NextResponse.json(
          {
            error: `${entry.modelName} with ID ${itemId} is not marked as deleted. Purge operation aborted.`,
          },
          { status: 400 }
        );
      }

      // An attachment's stored file goes with its row, by the rules of the
      // attachment purge. They are worked out while the row still exists.
      const filePlan =
        entry.modelName === "Attachments"
          ? await planAttachmentFiles([itemToPurge as PurgedFileRow], {
              countVersions: false,
            })
          : null;

      await entry.model.delete({ where: { id: idForQuery as any } });

      // Audit the permanent delete (purge) operation
      await captureAuditEvent({
        action: "DELETE",
        entityType: entry.modelName,
        entityId: String(idForQuery),
        entityName: displayName(itemToPurge),
        metadata: {
          operation: "permanent_delete",
          purgedFromTrash: true,
          ...(filePlan
            ? {
                storageKeys: filePlan.remove.map((file) => file.key),
                ...(filePlan.refused.length > 0
                  ? { keptStorageKeys: filePlan.refused }
                  : {}),
              }
            : {}),
        },
      });

      if (filePlan) {
        try {
          await removePlannedAttachmentFiles(filePlan);
        } catch (storageError) {
          console.error(
            `[PURGE /api/admin/trash/${itemType}/${itemId}] Failed to delete the attachment's file from storage. Error:`,
            storageError
          );
          // The DB purge already succeeded; report success and log the miss.
        }
      }

      return NextResponse.json(
        {
          message: `${entry.modelName} with ID ${itemId} purged successfully.`,
        },
        { status: 200 }
      );
    } catch (error: any) {
      if (error instanceof UserPurgeError) {
        return NextResponse.json(
          { error: error.message },
          { status: error.status }
        );
      }
      console.error(
        `Failed to purge ${entry.modelName} with ID ${itemId}:`,
        error
      );
      if (isNotFoundError(error)) {
        return NextResponse.json(
          { error: `${entry.modelName} with ID ${itemId} not found.` },
          { status: 404 }
        );
      }
      if (isForeignKeyError(error)) {
        const table = referencingTable(error);
        return NextResponse.json(
          {
            error: table
              ? `Failed to purge ${entry.modelName}: records in ${table} still reference it. Remove those records first.`
              : `Failed to purge ${entry.modelName} due to existing related data. Please ensure related items are also removed or handle cascading deletes appropriately.`,
          },
          { status: 409 }
        );
      }
      return NextResponse.json(
        {
          error: `Failed to purge ${entry.modelName}: ${error.message}`,
        },
        { status: 500 }
      );
    }
  }
);

export const DELETE = withRequestRouting(handleDELETE);
