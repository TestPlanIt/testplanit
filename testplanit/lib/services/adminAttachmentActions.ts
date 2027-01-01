import { DeleteObjectCommand, DeleteObjectsCommand } from "@aws-sdk/client-s3";
import { sql } from "kysely";
import { z } from "zod";
import { getS3Client } from "~/lib/s3Client";
import { captureAuditEvent } from "~/lib/services/auditLog";
import {
  addressMayNameKey,
  isOnAnotherHost,
  isStorageKeyInFolder,
  storageKeyForSrc,
} from "~/lib/storageKeys";
import { UPLOAD_CONFIGS } from "~/lib/storageUploads";
import { db } from "~/server/db";

import {
  ATTACHMENT_ACTIONS,
  LINK_MIME_TYPE,
  MAX_ACTION_ATTACHMENTS,
  type AttachmentAction,
} from "./adminAttachmentRules";

export const attachmentActionSchema = z.object({
  action: z.enum(ATTACHMENT_ACTIONS),
  ids: z.array(z.number().int().positive()).min(1).max(MAX_ACTION_ATTACHMENTS),
  /** Report what would happen without changing anything. */
  dryRun: z.boolean().default(false),
});
export type AttachmentActionRequest = z.infer<typeof attachmentActionSchema>;

/** Why an action left an attachment alone. */
export type AttachmentSkipReason =
  "notFound" | "notAttached" | "alreadyDeleted" | "notDeleted";

export interface AttachmentActionResult {
  action: AttachmentAction;
  dryRun: boolean;
  /** The attachments the action applied to (or would, on a dry run). */
  applied: number[];
  skipped: { id: number; reason: AttachmentSkipReason }[];
  /** What a purge does to the stored files behind the purged attachments. */
  files?: {
    /** Stored files removed, and their total size. */
    deleted: number;
    bytes: number;
    /** Files kept because an attachment outside this purge still uses them. */
    shared: number;
    /** Files to remove that a saved case or session version still shows. */
    inVersions: number;
    /** Files storage refused to remove; the rows are gone regardless. */
    failed: number;
  };
}

/** The foreign keys an attachment can hang off; exactly one is ever set. */
const PARENT_COLUMNS = [
  "testCaseId",
  "sessionId",
  "sessionResultsId",
  "testRunsId",
  "testRunResultsId",
  "testRunStepResultId",
  "junitTestResultId",
  "issueId",
] as const;
type ParentColumn = (typeof PARENT_COLUMNS)[number];

const ROW_SELECT = {
  id: true,
  name: true,
  url: true,
  mimeType: true,
  size: true,
  isDeleted: true,
  ...(Object.fromEntries(
    PARENT_COLUMNS.map((column) => [column, true])
  ) as Record<ParentColumn, true>),
} as const;

type ActionRow = {
  id: number;
  name: string;
  url: string;
  mimeType: string;
  size: bigint;
  isDeleted: boolean;
} & Record<ParentColumn, number | null>;

function parentOf(row: ActionRow): { column: ParentColumn; id: number } | null {
  for (const column of PARENT_COLUMNS) {
    const id = row[column];
    if (id != null) return { column, id };
  }
  return null;
}

/** Why `action` does not apply to `row`, or null when it does. */
function skipReason(
  action: AttachmentAction,
  row: ActionRow
): AttachmentSkipReason | null {
  switch (action) {
    case "detach":
      return parentOf(row) ? null : "notAttached";
    case "softDelete":
      return row.isDeleted ? "alreadyDeleted" : null;
    case "restore":
    // Permanent removal is the second step: only what is already deleted.
    case "purge":
      return row.isDeleted ? null : "notDeleted";
  }
}

export interface FilePlan {
  /**
   * Storage key and size of each file the purge removes, with every address
   * the purged attachments give it.
   */
  remove: { key: string; urls: string[]; bytes: number }[];
  /**
   * Keys of purged attachments that a purge never deletes: outside the
   * attachments folder, or not a regular file name.
   */
  refused: string[];
  shared: number;
  inVersions: number;
}

/** Rows per statement, well inside Postgres's bound-parameter limit. */
const DB_BATCH = 5_000;
/** File names per lookup statement, which binds each name three times. */
const NAME_BATCH = 15_000;
/** Above this many keys under one reduced name, any address outside the purge with that name keeps them all. */
const KEYS_COMPARED_PER_NAME = 20;
/** Above this many addresses for one statement's names, every key it asked about is kept. */
const ADDRESS_ROW_CAP = 20_000;
/** A longer address keeps every key under its names without being compared. */
const COMPARED_ADDRESS_LENGTH = 4_096;
/** The most keys storage deletes in one request. */
const STORAGE_BATCH = 1_000;

function batches<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    out.push(items.slice(start, start + size));
  }
  return out;
}

/** The URLs among `urls` that a saved case or session version still shows. */
async function urlsInVersions(urls: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  // A version keeps its attachments as a JSON array, or as that array encoded
  // in a JSON string; anything else holds no attachments.
  const snapshot = (table: string, batch: string[]) => sql`
    SELECT DISTINCT item->>'url' AS "url"
    FROM ${sql.table(table)} v
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE jsonb_typeof(v."attachments"::jsonb)
        WHEN 'array' THEN v."attachments"::jsonb
        WHEN 'string' THEN
          CASE WHEN (v."attachments"::jsonb #>> '{}') LIKE '[%'
            THEN (v."attachments"::jsonb #>> '{}')::jsonb
            ELSE '[]'::jsonb
          END
        ELSE '[]'::jsonb
      END
    ) item
    WHERE item->>'url' IN (${sql.join(batch)})
  `;
  for (const batch of batches(urls, DB_BATCH)) {
    const { rows } = await sql<{ url: string }>`
      ${snapshot("RepositoryCaseVersions", batch)}
      UNION
      ${snapshot("SessionVersions", batch)}
    `.execute(db.$qb);
    for (const row of rows) found.add(row.url);
  }
  return found;
}

/** A key's file name reduced to its ASCII letters and digits, in lower case. */
function nameFingerprint(key: string): string {
  return key
    .slice(key.lastIndexOf("/") + 1)
    .replace(/[^A-Za-z0-9]/g, "")
    .toLowerCase();
}

const ASCII_LETTERS_AND_DIGITS =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** SQL that turns the escapes of ASCII letters and digits in `text` into the characters. */
function decodedLetterAndDigitEscapes(text: string): string {
  let decoded = text;
  for (const char of ASCII_LETTERS_AND_DIGITS) {
    const hex = char.charCodeAt(0).toString(16);
    for (const code of new Set([hex.toUpperCase(), hex.toLowerCase()])) {
      decoded = `replace(${decoded}, '%${code}', '${char}')`;
    }
  }
  return decoded;
}

// The same reduction of a stored address, in SQL and in three readings: with
// the query string cut and escapes resolved or dropped; with escapes left as
// text; and with the query string left as text. The last two are for an
// address stored unencoded, where "%", "?" and "#" belong to the file name.
// A backslash counts as a slash, as it does to a URL parser.
const CUT_ADDRESS = `replace(split_part(split_part(a."url", '?', 1), '#', 1), chr(92), '/')`;
const CUT_ADDRESS_PATH = `replace(replace(${CUT_ADDRESS}, '%2F', '/'), '%2f', '/')`;
const ADDRESS_NAME = sql.raw(
  `lower(regexp_replace(CASE WHEN strpos(${CUT_ADDRESS}, '%') > 0 THEN ${decodedLetterAndDigitEscapes(CUT_ADDRESS_PATH)} ELSE ${CUT_ADDRESS_PATH} END, '^.*/|%[0-9A-Fa-f]{2}|[^A-Za-z0-9]', '', 'g') COLLATE "C")`
);
const ESCAPED_ADDRESS_NAME = sql.raw(
  `CASE WHEN strpos(${CUT_ADDRESS}, '%') > 0 THEN lower(regexp_replace(${CUT_ADDRESS}, '^.*/|[^A-Za-z0-9]', '', 'g') COLLATE "C") END`
);
const UNCUT_ADDRESS_NAME = sql.raw(
  `CASE WHEN strpos(a."url", '?') + strpos(a."url", '#') > 0 THEN lower(regexp_replace(replace(a."url", chr(92), '/'), '^.*/|[^A-Za-z0-9]', '', 'g') COLLATE "C") END`
);

function hasControlCharacter(key: string): boolean {
  for (let index = 0; index < key.length; index += 1) {
    const code = key.charCodeAt(index);
    if (code < 0x20 || code === 0x7f || code === 0xfffe || code === 0xffff) {
      return true;
    }
  }
  return false;
}

/** Whether the purge may ask storage to delete `key`. */
function isPurgeableKey(key: string): boolean {
  return (
    isStorageKeyInFolder(key, UPLOAD_CONFIGS.attachment.folder) &&
    !hasControlCharacter(key) &&
    nameFingerprint(key) !== ""
  );
}

interface PlannedFile {
  urls: Set<string>;
  bytes: number;
}

/** The rows whose stored files a purge decides about. */
export type PurgedFileRow = Pick<ActionRow, "url" | "mimeType" | "size">;

/**
 * The keys among `files` that an attachment outside the purge points at.
 * `purgedPerUrl` counts the purged rows by address. One key has many
 * addresses (a query string, an encoded character, another origin), so
 * besides rows with a purged address, rows are found by file name, and a key
 * is kept whenever such a row's address could name it.
 */
async function keysUsedOutsidePurge(
  files: Map<string, PlannedFile>,
  purgedPerUrl: Map<string, number>
): Promise<Set<string>> {
  const used = new Set<string>();
  const isOutsidePurge = (url: string, uses: unknown) =>
    Number(uses) > (purgedPerUrl.get(url) ?? 0);

  const keyByUrl = new Map<string, string>();
  for (const [key, file] of files) {
    for (const url of file.urls) keyByUrl.set(url, key);
  }
  for (const batch of batches([...keyByUrl.keys()], DB_BATCH)) {
    const { rows } = await sql<{ url: string; uses: bigint }>`
      SELECT a."url", COUNT(*) AS "uses"
      FROM "Attachments" a
      WHERE a."url" IN (${sql.join(batch)})
      GROUP BY a."url"
    `.execute(db.$qb);
    for (const row of rows) {
      const key = keyByUrl.get(row.url);
      if (key && isOutsidePurge(row.url, row.uses)) used.add(key);
    }
  }

  const keysByName = new Map<string, string[]>();
  for (const key of files.keys()) {
    if (used.has(key)) continue;
    const name = nameFingerprint(key);
    const sameName = keysByName.get(name);
    if (sameName) sameName.push(key);
    else keysByName.set(name, [key]);
  }
  const keepAll = (names: Iterable<string | null>) => {
    for (const name of names) {
      if (name === null) continue;
      for (const key of keysByName.get(name) ?? []) used.add(key);
      keysByName.delete(name);
    }
  };
  for (const batch of batches([...keysByName.keys()], NAME_BATCH)) {
    const { rows } = await sql<{
      name: string;
      escapedName: string | null;
      uncutName: string | null;
      url: string | null;
      uses: bigint;
    }>`
      SELECT s."name", s."escapedName", s."uncutName", s."url",
        COUNT(*) AS "uses"
      FROM (
        SELECT
          ${ADDRESS_NAME} AS "name",
          ${ESCAPED_ADDRESS_NAME} AS "escapedName",
          ${UNCUT_ADDRESS_NAME} AS "uncutName",
          CASE
            WHEN length(a."url") <= ${COMPARED_ADDRESS_LENGTH} THEN a."url"
          END AS "url"
        FROM "Attachments" a
      ) s
      WHERE s."name" IN (${sql.join(batch)})
        OR s."escapedName" IN (${sql.join(batch)})
        OR s."uncutName" IN (${sql.join(batch)})
      GROUP BY s."name", s."escapedName", s."uncutName", s."url"
      LIMIT ${ADDRESS_ROW_CAP + 1}
    `.execute(db.$qb);
    if (rows.length > ADDRESS_ROW_CAP) {
      keepAll(batch);
      continue;
    }
    for (const row of rows) {
      const names = new Set([row.name, row.escapedName, row.uncutName]);
      if (row.url === null) {
        keepAll(names);
        continue;
      }
      if (!isOutsidePurge(row.url, row.uses)) continue;
      for (const name of names) {
        const keys = name === null ? undefined : keysByName.get(name);
        if (!keys) continue;
        if (keys.length > KEYS_COMPARED_PER_NAME) {
          keepAll([name]);
          continue;
        }
        for (const key of keys) {
          if (!used.has(key) && addressMayNameKey(row.url, key)) used.add(key);
        }
      }
    }
  }
  return used;
}

/**
 * What purging `rows` does to the files behind them. Call it while the rows
 * still exist. `countVersions` adds how many of the files to remove a saved
 * version still shows.
 */
export async function planAttachmentFiles(
  rows: PurgedFileRow[],
  { countVersions = true }: { countVersions?: boolean } = {}
): Promise<FilePlan> {
  // Each stored file once, with the addresses the purged attachments give it.
  const files = new Map<string, PlannedFile>();
  const refused = new Set<string>();
  const purgedPerUrl = new Map<string, number>();
  for (const row of rows) {
    purgedPerUrl.set(row.url, (purgedPerUrl.get(row.url) ?? 0) + 1);
    if (row.mimeType === LINK_MIME_TYPE) continue;
    // A file another host serves is not this bucket's to delete, even when
    // its address names a key here; nor is a key the purge may not name.
    const key = isOnAnotherHost(row.url) ? null : storageKeyForSrc(row.url);
    if (!key) continue;
    if (!isPurgeableKey(key)) {
      refused.add(key);
      continue;
    }
    const file = files.get(key);
    if (file) file.urls.add(row.url);
    else files.set(key, { urls: new Set([row.url]), bytes: Number(row.size) });
  }

  // Copying a case copies its attachment rows, not the files, so a file goes
  // only when every attachment pointing at it is in this purge. A deleted
  // attachment counts: it can still be restored.
  const usedElsewhere = await keysUsedOutsidePurge(files, purgedPerUrl);
  const remove: FilePlan["remove"] = [];
  for (const [key, file] of files) {
    if (usedElsewhere.has(key)) continue;
    remove.push({ key, urls: [...file.urls], bytes: file.bytes });
  }
  const versioned = countVersions
    ? await urlsInVersions(remove.flatMap((file) => file.urls))
    : new Set<string>();
  return {
    remove,
    refused: [...refused],
    shared: usedElsewhere.size,
    inVersions: remove.filter((file) =>
      file.urls.some((url) => versioned.has(url))
    ).length,
  };
}

/** Remove the planned files; returns how many storage would not give up. */
async function removeFiles(files: FilePlan["remove"]): Promise<number> {
  if (files.length === 0) return 0;
  const bucket = process.env.AWS_BUCKET_NAME;
  if (!bucket) {
    console.error(
      "[admin attachments] AWS_BUCKET_NAME is not set; stored files kept."
    );
    return files.length;
  }
  const s3 = getS3Client();
  let failed = 0;
  for (const batch of batches(files, STORAGE_BATCH)) {
    try {
      const [only] = batch;
      if (batch.length === 1 && only) {
        await s3.send(
          new DeleteObjectCommand({ Bucket: bucket, Key: only.key })
        );
        continue;
      }
      const response = await s3.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: {
            Objects: batch.map((file) => ({ Key: file.key })),
            Quiet: true,
          },
        })
      );
      const errors = response.Errors ?? [];
      failed += errors.length;
      for (const error of errors) {
        console.error(
          `[admin attachments] Could not delete ${bucket}/${error.Key}: ${error.Code} ${error.Message}`
        );
      }
    } catch (error) {
      failed += batch.length;
      console.error(
        `[admin attachments] Could not delete ${batch.length} objects from ${bucket}:`,
        error
      );
    }
  }
  return failed;
}

/**
 * Remove the files of a plan from storage, after its rows are gone; returns
 * how many storage would not give up.
 */
export async function removePlannedAttachmentFiles(
  plan: FilePlan
): Promise<number> {
  const failed = await removeFiles(plan.remove);
  if (plan.refused.length > 0) {
    console.warn(
      `[admin attachments] Left ${plan.refused.length} stored file(s) the purge does not delete: ${JSON.stringify(plan.refused.slice(0, 5))}`
    );
  }
  return failed;
}

const AUDIT_OPERATION: Record<AttachmentAction, string> = {
  detach: "detach",
  softDelete: "soft_delete",
  restore: "restore_from_trash",
  purge: "permanent_delete",
};

/**
 * Apply one action to a set of attachments on an administrator's behalf, in
 * one request however many there are. Attachments the action does not fit are
 * skipped and reported, never an error, so a mixed selection does what it can.
 */
export async function applyAttachmentAction(
  request: AttachmentActionRequest,
  actorId: string
): Promise<AttachmentActionResult> {
  const { action, dryRun } = request;
  const ids = [...new Set(request.ids)];
  const byId = new Map<number, ActionRow>();
  for (const batch of batches(ids, DB_BATCH)) {
    const rows = (await db.attachments.findMany({
      where: { id: { in: batch } },
      select: ROW_SELECT,
    })) as ActionRow[];
    for (const row of rows) byId.set(row.id, row);
  }

  const eligible: ActionRow[] = [];
  const skipped: AttachmentActionResult["skipped"] = [];
  for (const id of ids) {
    const row = byId.get(id);
    const reason = row ? skipReason(action, row) : "notFound";
    if (row && !reason) eligible.push(row);
    else skipped.push({ id, reason: reason ?? "notFound" });
  }
  const applied = eligible.map((row) => row.id);
  const result: AttachmentActionResult = { action, dryRun, applied, skipped };

  const plan = action === "purge" ? await planAttachmentFiles(eligible) : null;
  if (plan) {
    result.files = {
      deleted: plan.remove.length,
      bytes: plan.remove.reduce((sum, file) => sum + file.bytes, 0),
      shared: plan.shared,
      inVersions: plan.inVersions,
      failed: 0,
    };
  }
  if (dryRun || eligible.length === 0) return result;

  for (const batch of batches(applied, DB_BATCH)) {
    const where = { id: { in: batch } };
    switch (action) {
      case "detach":
        await db.attachments.updateMany({
          where,
          data: Object.fromEntries(
            PARENT_COLUMNS.map((column) => [column, null])
          ),
        });
        break;
      case "softDelete":
        await db.attachments.updateMany({
          where,
          data: {
            isDeleted: true,
            deletedAt: new Date(),
            deletedById: actorId,
          },
        });
        break;
      case "restore":
        await db.attachments.updateMany({
          where,
          data: { isDeleted: false, deletedAt: null, deletedById: null },
        });
        break;
      case "purge":
        await db.attachments.deleteMany({ where });
        break;
    }
  }
  if (plan) {
    const failed = await removePlannedAttachmentFiles(plan);
    result.files!.failed = failed;
    result.files!.deleted -= failed;
  }

  const operation = AUDIT_OPERATION[action];
  const storage = plan
    ? {
        storageKeys: plan.remove.map((file) => file.key),
        ...(plan.refused.length > 0 ? { keptStorageKeys: plan.refused } : {}),
      }
    : {};
  const auditAction = action === "purge" ? "DELETE" : "UPDATE";
  const [only] = eligible;
  if (eligible.length === 1 && only) {
    const parent = parentOf(only);
    await captureAuditEvent({
      action: auditAction,
      entityType: "Attachments",
      entityId: String(only.id),
      entityName: only.name,
      metadata: {
        operation,
        ...(action === "detach" && parent
          ? { detachedFrom: { [parent.column]: parent.id } }
          : {}),
        ...storage,
      },
    });
  } else {
    // One audit row for the whole bulk decision rather than one per attachment.
    await captureAuditEvent({
      action: auditAction,
      entityType: "Attachments",
      entityId: `bulk:${eligible.length}`,
      metadata: {
        operation,
        bulk: true,
        count: eligible.length,
        ids: applied,
        ...storage,
      },
    });
  }

  return result;
}
