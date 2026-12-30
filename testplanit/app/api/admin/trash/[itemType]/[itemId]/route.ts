import { DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getS3Client } from "~/lib/s3Client";
import { isStorageKeyInFolder, storageKeyForSrc } from "~/lib/storageKeys";
import { NextRequest, NextResponse } from "next/server";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { DELETED_USER_ID } from "~/lib/deletedUser";
import { getCurrentTenantId } from "~/lib/multiTenantDb";
import { captureAuditEvent } from "~/lib/services/auditLog";
import { enqueueRunCasesForecastUpdate } from "~/lib/services/forecastEnqueue";
import { updateHasParameters } from "~/lib/services/parameterMaintenance";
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

// This used to build its own client with no `endpoint`, so purge deletes always
// went to real AWS S3 and silently missed the object on any S3-compatible
// backend (MinIO). It also read only AWS_BUCKET_REGION, which .env.example does
// not define. Going through the shared factory fixes both.
const s3Client = getS3Client();

// Helper function to delete an object from S3
async function deleteS3Object(bucketName: string, key: string) {
  const command = new DeleteObjectCommand({
    Bucket: bucketName,
    Key: key,
  });

  try {
    await s3Client.send(command);
  } catch (error) {
    console.error(
      `[S3 Delete] Error deleting object ${bucketName}/${key}:`,
      error
    );
    throw error;
  }
}

// Attachment uploads are stored here (lib/storageUploads.ts and the CLI
// upload routes). A purge only ever deletes objects in this folder.
const ATTACHMENT_FOLDER = "uploads/attachments";

/**
 * Whether any attachment row still points at `key`. Compared by storage key,
 * not by URL text: one object has many URL spellings (query strings, an
 * origin, percent-encoding, a path-style endpoint), and an attachment whose
 * URL spells another row's file differently must not take that file with it.
 */
async function attachmentStillUsesKey(key: string): Promise<boolean> {
  const fileName = key.slice(key.lastIndexOf("/") + 1);
  const candidates = await db.attachments.findMany({
    where: {
      OR: [
        { url: { contains: fileName } },
        { url: { contains: encodeURIComponent(fileName) } },
      ],
    },
    select: { url: true },
  });
  return candidates.some(
    (row: { url: string }) => storageKeyForSrc(row.url) === key
  );
}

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
        },
      });

      // The stored file goes with the row, unless the row is an external link
      // (no file was ever uploaded), the file is not an attachment upload, or
      // another attachment still points at the same file — copying a case
      // copies its attachment rows, not the objects.
      const purgedAttachment = itemToPurge as {
        url?: string;
        mimeType?: string;
      };
      if (
        entry.modelName === "Attachments" &&
        purgedAttachment.url &&
        purgedAttachment.mimeType !== "text/uri-list"
      ) {
        const attachmentUrl = purgedAttachment.url;
        try {
          const bucketName = process.env.AWS_BUCKET_NAME;
          const s3Key = storageKeyForSrc(attachmentUrl);

          if (!bucketName) {
            console.error(
              "[S3 Delete] AWS_BUCKET_NAME environment variable is not set. Cannot delete from S3."
            );
          } else if (!s3Key) {
            console.warn(
              `[S3 Delete] Could not determine S3 key from URL: ${attachmentUrl}`
            );
          } else if (!isStorageKeyInFolder(s3Key, ATTACHMENT_FOLDER)) {
            console.warn(
              `[S3 Delete] Not deleting ${s3Key}: it is not an attachment upload.`
            );
          } else if (!(await attachmentStillUsesKey(s3Key))) {
            await deleteS3Object(bucketName, s3Key);
          }
        } catch (s3Error) {
          console.error(
            `[PURGE /api/admin/trash/${itemType}/${itemId}] Failed to delete attachment from S3. URL: ${attachmentUrl}. Error:`,
            s3Error
          );
          // The DB purge already succeeded; report success and log the S3 miss.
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
