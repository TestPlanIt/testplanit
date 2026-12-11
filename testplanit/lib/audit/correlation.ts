/**
 * COR-01 — the CDC consumer that makes the Phase 13 capture substrate readable.
 *
 * The Phase 13 triggers append one DataChangeLog row per INSERT/UPDATE/DELETE on the 23-table
 * allowlist. This module drains those rows into the user-facing AuditLog: it groups rows by
 * operationId (one logical save → one group), rolls each child/value/join row up to its owning
 * root entity via ROLLUP_MAP (COR-02), humanizes the FK ids in the diff to display names (COR-03),
 * maps an isDeleted false→true soft-delete to a DELETE action (Phase 12 Decision 4), and inserts
 * AuditLog rows idempotently. `pollDataChangeLogsAcrossTenants(listClients, …)` runs the loop forever
 * as the worker's Loop B (one poll pass per tenant per cycle); `pollDataChangeLogsOnce(db, …)`
 * does a single pass (the supervisor's per-tenant unit + the test + manual-drain entry).
 *
 * ── LOAD-BEARING INVARIANTS ────────────────────────────────────────────────────────────────────
 *  1. SOLE AUTHORIZED READER. DataChangeLog is `@@deny('all', true)` at the ZenStack policy layer.
 *     This module reads + marks it ONLY through the raw `rawDb` client (passed in), which
 *     bypasses policy by design — the same raw-client pattern the existing AuditLog writes use. No
 *     other code path reads DataChangeLog. The `processed=true` UPDATE is the single sanctioned
 *     exception to Phase 13's append-only enforcement triggers (the worker-cursor write).
 *
 *  2. RESTART-SAFE + MULTI-REPLICA-SAFE. The unprocessed SELECT uses `FOR UPDATE SKIP LOCKED` and is
 *     wrapped — together with the `processed=true` UPDATE — in ONE `$transaction`. Autocommit would
 *     release the row locks immediately and let a second replica double-claim the same batch
 *     (research Pitfall B); the single transaction holds the locks for the batch's lifetime and
 *     commits the cursor advance atomically with the read.
 *
 *  3. CRASH-RESUME YIELDS ZERO DUPLICATES (criterion #5). The AuditLog INSERT(s) AND the
 *     `processed=true` UPDATE share the SAME transaction, so a crash rolls back BOTH — the source
 *     rows stay processed=false and are simply re-polled, with NO half-written AuditLog committed.
 *     This is the primary guarantee and covers ALL rows, including null-operationId singletons (the
 *     partial idempotency index only covers non-null operationId). Belt-and-suspenders: the INSERT
 *     also carries `ON CONFLICT (audit_log_cdc_idempotency: operationId, sourceTable, entityId,
 *     action) DO NOTHING`, so even a crash that somehow committed AuditLog before the cursor advance
 *     (or a re-run with markProcessed disabled, as the test simulates) cannot duplicate a non-null
 *     operationId row.
 *
 *  4. SPOOFABLE ATTRIBUTION (T-14-05-01, accepted). actor/operationId originate from the
 *     app.audit_context GUC, which a determined writer could set on their own transaction. AuditLog
 *     is the READABLE PROJECTION of the append-only DataChangeLog — a claim, not cryptographic
 *     proof. A spoofed actor/operationId only mis-attributes or mis-groups the spoofer's OWN writes;
 *     it grants no access. The append-only substrate is the integrity boundary, not this projection.
 * ────────────────────────────────────────────────────────────────────────────────────────────────
 */
import type { DbClient } from "~/lib/zenstack";
import { SYSTEM_ACTOR_ID } from "~/lib/auditContextConstants";
import { withoutNeverAuditedColumns } from "~/lib/audit/neverAuditedColumns";
import {
  ROLLUP_MAP,
  resolveTwoHop,
  type TwoHopRow,
} from "~/lib/audit/rollupMap";
import {
  createHumanizeCache,
  createDbLookup,
  humanize,
  type ChangedCols,
  type ChangedColEntry,
  type HumanizedColEntry,
  type HumanizedCols,
} from "~/lib/audit/humanize";
import { createTenantPollBackoff } from "~/lib/tenantPollBackoff";

/** Batch cap — keeps the FOR UPDATE SKIP LOCKED transaction small (research: ≤ 500). */
const DEFAULT_BATCH_SIZE = 500;
/** Idle sleep between empty polls. */
const DEFAULT_POLL_INTERVAL_MS = 500;
/** Per-tenant backoff ceiling for idle multi-tenant clients (see pollDataChangeLogsAcrossTenants). */
const DEFAULT_MAX_IDLE_POLL_MS = 300_000;
/** Humanization cache TTL (catalog data is infrequently updated). */
const HUMANIZE_TTL_MS = 60_000;

/**
 * A raw DataChangeLog row as returned by `SELECT *` (snake_case Postgres columns). BigInt columns
 * (id, seq, txid) arrive as `bigint` through node-postgres' default parser as configured by Prisma.
 */
interface RawDclRow {
  id: bigint | number | string;
  seq: bigint | number | string;
  table: string;
  op: string; // 'I' | 'U' | 'D'
  pk: string;
  changed_cols: ChangedCols | null;
  actor: string | null;
  actor_name: string | null;
  actor_email: string | null;
  entity_name: string | null;
  project_id: string | null;
  operation_id: string | null;
  tenant: string | null;
  txid: bigint | number | string;
  ts: Date;
  processed: boolean;
}

/** A DataChangeLog row resolved to its owning root entity + humanized diff, ready for AuditLog. */
export interface MaterializedRow {
  sourceRowId: bigint | number | string;
  sourceTable: string;
  op: string;
  /** The owning root entity table (self for root tables, the rollup ownerTable for children). */
  entityType: string;
  /** The owning root entity id (the row's own pk for root tables, the resolved FK for children). */
  entityId: string;
  action: AuditActionLiteral;
  actor: string | null;
  /** Write-time human-context snapshot, copied verbatim from DataChangeLog — NEVER looked up. */
  userName: string | null;
  userEmail: string | null;
  entityName: string | null;
  projectId: string | null;
  operationId: string | null;
  tenant: string | null;
  changes: HumanizedCols;
}

/** AuditAction values this worker emits (string literals — avoids a generated-enum import). */
type AuditActionLiteral = "CREATE" | "UPDATE" | "DELETE";

export interface PollOnceOptions {
  batchSize?: number;
  /**
   * When false, the AuditLog INSERTs commit but the `processed=true` cursor UPDATE is skipped. This
   * exists ONLY to let the crash-resume test simulate a worker that wrote AuditLog and then died
   * before advancing the cursor. Production callers leave it true (atomic insert + mark).
   */
  markProcessed?: boolean;
}

export interface PollOnceResult {
  processed: number;
  auditLogsWritten: number;
}

/**
 * Group raw rows into one logical operation. A non-null operationId is the group key (the browser
 * minted one per logical save). When it is null — e.g. a quick-add create, a session create, a
 * parameter add — fall back to the database transaction id (`txid`): rows written in the SAME
 * transaction ARE one atomic write, so grouping by txid lets a parent and the children written with
 * it share a group (so the children inherit the parent's name/project, and the UI collapses them
 * into one entry). The synthetic `tx:<txid>` operationId is stamped on the materialized rows
 * downstream. Non-null operationIds group regardless of contiguity (research Pitfall G).
 */
export function groupByOperationId(rows: RawDclRow[]): RawDclRow[][] {
  const groups: RawDclRow[][] = [];
  const byKey = new Map<string, number>();
  for (const row of rows) {
    const key =
      row.operation_id != null
        ? `op:${row.operation_id}`
        : `tx:${String(row.txid)}`;
    const existing = byKey.get(key);
    if (existing === undefined) {
      byKey.set(key, groups.length);
      groups.push([row]);
    } else {
      groups[existing].push(row);
    }
  }
  return groups;
}

/** The synthetic operationId for a null-operationId row: its transaction id (see groupByOperationId). */
function effectiveOperationId(row: RawDclRow): string {
  return row.operation_id ?? `tx:${String(row.txid)}`;
}

/**
 * COMMENT attribution. A Comment row carries the parent it is attached to via exactly one of these
 * FKs; the comment rolls up to that entity (the audit reads as an event on that case/run/session/…)
 * and takes its display name from it. The actor is the comment's own creatorId (the GUC actor is not
 * set on the comment path). Order matters only in that the first populated FK wins — only one is set.
 */
const COMMENT_PARENT_FKS: Array<{ fk: string; entityType: string }> = [
  { fk: "repositoryCaseId", entityType: "RepositoryCases" },
  { fk: "sessionId", entityType: "Sessions" },
  { fk: "testRunId", entityType: "TestRuns" },
  { fk: "milestoneId", entityType: "Milestones" },
  { fk: "reviewRequestId", entityType: "ReviewRequest" },
];

/**
 * Nameless join tables carry no name column, so without help their AuditLog rows
 * have a blank list-view name and (for the project-config tables) no project
 * scope. Derive a readable label + projectId from the FK display names the
 * humanizer already resolved in the diff — NO lookup, everything is read from the
 * humanized diff. Two groups:
 *  - Access/permission tables (UserProjectPermission, …) self-attribute (not in
 *    ROLLUP_MAP); the semantic events are decommissioned so the CDC row is the
 *    sole source → label e.g. "UAT3 Sweep User → Demo Project".
 *  - Project-config assignment tables (Project*Assignment) roll up to Projects;
 *    at create time the owner snapshot supplies the project name, but when an
 *    assignment changes on an EXISTING project (no Projects row in the operation)
 *    this fallback derives the project name from the projectId FK.
 */
const ACCESS_LABEL_COLS: Record<string, string[]> = {
  UserProjectPermission: ["userId", "projectId"],
  GroupProjectPermission: ["groupId", "projectId"],
  GroupAssignment: ["userId", "groupId"],
  ProjectWorkflowAssignment: ["projectId"],
  ProjectStatusAssignment: ["projectId"],
  MilestoneTypesAssignment: ["projectId"],
  ProjectConfigurationAssignment: ["projectId"],
  ProjectAssignment: ["projectId"],
};

/** Pull a column's value (new ?? old) from a changed_cols diff. */
function colValue(row: RawDclRow, col: string): number | string | null {
  const entry = row.changed_cols?.[col];
  if (!entry) return null;
  const v = entry.new ?? entry.old;
  return v == null ? null : (v as number | string);
}

/** Resolve a Comment row to its parent entity (entityType + entityId), or null if no parent FK is present. */
function resolveCommentParent(
  row: RawDclRow
): { entityType: string; entityId: string } | null {
  for (const { fk, entityType } of COMMENT_PARENT_FKS) {
    const v = colValue(row, fk);
    if (v != null) return { entityType, entityId: String(v) };
  }
  return null;
}

/**
 * Resolve every row in a group to its owning root entity (COR-02). Root tables (absent from
 * ROLLUP_MAP) attribute to themselves: entityType = the table, entityId = the row's own pk. Direct
 * rollups read the owning FK straight off the changed_cols diff (or are left attributed to the row's
 * own pk when the FK is not in the diff). Two-hop rollups are resolved in ONE batched lookup per
 * distinct intermediate FK value (research Pitfall F — no per-row N+1), via `resolveTwoHop` and the
 * injected `twoHopQuery`.
 */
export async function applyRollupMap(
  group: RawDclRow[],
  twoHopQuery: (
    hopTable: string,
    hopFkCol: string,
    fkValues: Array<number | string>
  ) => Promise<TwoHopRow[]>
): Promise<Array<{ row: RawDclRow; entityType: string; entityId: string }>> {
  const out: Array<{ row: RawDclRow; entityType: string; entityId: string }> =
    [];

  // Pre-resolve two-hop owners for the whole group in one query per distinct fk value set.
  const twoHopOwners = new Map<string, Map<number | string, number | string>>();
  const twoHopTables = new Set(
    group
      .map((r) => r.table)
      .filter((t) => {
        const cfg = ROLLUP_MAP[t];
        return cfg && cfg.twoHop === true;
      })
  );
  for (const table of twoHopTables) {
    const cfg = ROLLUP_MAP[table];
    if (!cfg || cfg.twoHop !== true) continue;
    const fkValues = group
      .filter((r) => r.table === table)
      .map((r) => extractFk(r, cfg.fkCol))
      .filter((v): v is number | string => v !== null);
    twoHopOwners.set(table, await resolveTwoHop(cfg, fkValues, twoHopQuery));
  }

  // ResultFieldValues is a shared value table: besides the test-run hop handled by ROLLUP_MAP above,
  // a row may instead belong to a session result (sessionResultsId → SessionResults.sessionId →
  // Sessions). Pre-resolve that hop in one batched query for the whole group.
  const rfvSessionOwners = new Map<number | string, number | string>();
  const rfvSessionFks = group
    .filter((r) => r.table === "ResultFieldValues")
    .map((r) => extractFk(r, "sessionResultsId"))
    .filter((v): v is number | string => v !== null);
  if (rfvSessionFks.length > 0) {
    for (const r of await twoHopQuery(
      "SessionResults",
      "sessionId",
      rfvSessionFks
    )) {
      rfvSessionOwners.set(r.id, r.ownerId);
    }
  }

  for (const row of group) {
    if (row.table === "Comment") {
      // Roll a comment up to the entity it is attached to (resolved name comes later).
      const parent = resolveCommentParent(row);
      out.push(
        parent
          ? { row, ...parent }
          : { row, entityType: row.table, entityId: row.pk }
      );
      continue;
    }
    if (row.table === "ResultFieldValues") {
      // Shared 3-way value table — attribute to whichever owner FK is set (the trigger captures all
      // three). Session and case rows would otherwise fall through to the test-run two-hop below and
      // mis-attribute to TestRuns.
      const sessionResultId = extractFk(row, "sessionResultsId");
      if (sessionResultId != null) {
        const owner = rfvSessionOwners.get(sessionResultId);
        out.push({
          row,
          entityType: "Sessions",
          entityId: owner != null ? String(owner) : String(sessionResultId),
        });
        continue;
      }
      const caseId = extractFk(row, "testCaseId");
      if (caseId != null) {
        out.push({
          row,
          entityType: "RepositoryCases",
          entityId: String(caseId),
        });
        continue;
      }
      // else: testRunResultsId (or none) — fall through to the ROLLUP_MAP two-hop below.
    }
    const cfg = ROLLUP_MAP[row.table];
    if (!cfg) {
      // Root entity — attributes to itself.
      out.push({ row, entityType: row.table, entityId: row.pk });
      continue;
    }
    const fk = extractFk(row, cfg.fkCol);
    if (fk === null) {
      // FK not present in the diff — fall back to the row's own pk under its owner table so the
      // event is never silently dropped (a humanization/rollup miss must not lose the audit row).
      out.push({ row, entityType: cfg.ownerTable, entityId: row.pk });
      continue;
    }
    if (cfg.twoHop === true) {
      const owner = twoHopOwners.get(row.table)?.get(fk);
      out.push({
        row,
        entityType: cfg.ownerTable,
        entityId: owner != null ? String(owner) : String(fk),
      });
    } else {
      out.push({ row, entityType: cfg.ownerTable, entityId: String(fk) });
    }
  }
  return out;
}

/**
 * Pull a FK value for a rollup from a DataChangeLog row. The trigger records the FK inside
 * changed_cols only when it actually changed; for the common case (a child created/updated under a
 * stable parent) the FK is the `new` value of that column. Returns null when the FK column is not in
 * the diff (caller falls back to the row's own pk).
 */
function extractFk(row: RawDclRow, fkCol: string): number | string | null {
  const entry = row.changed_cols?.[fkCol];
  if (!entry) return null;
  const value = entry.new ?? entry.old;
  return value == null ? null : (value as number | string);
}

/**
 * Derive the AuditLog action. A soft-delete (op='U' with changed_cols.isDeleted {old:false →
 * new:true}) is surfaced as DELETE (Phase 12 Decision 4 — generic across any isDeleted table).
 * Otherwise: I→CREATE, U→UPDATE, D→DELETE.
 */
export function deriveAction(row: RawDclRow): AuditActionLiteral {
  if (row.op === "U") {
    const isDeleted = row.changed_cols?.isDeleted;
    // changed_cols stores isDeleted as a boolean JSON value; ChangedColEntry types old/new as
    // number|string|null, so compare against the raw (unknown-cast) values for the false→true flip.
    if (
      isDeleted &&
      (isDeleted.old as unknown) === false &&
      (isDeleted.new as unknown) === true
    ) {
      return "DELETE";
    }
    return "UPDATE";
  }
  return row.op === "I" ? "CREATE" : "DELETE";
}

/**
 * Join two diff entries for the SAME column into one, comma-listing the distinct
 * displayed values (e.g. two workflow assignments → `newName: "Default, Smoke"`).
 */
function mergeColumnEntries(
  a: ChangedColEntry | HumanizedColEntry,
  b: ChangedColEntry | HumanizedColEntry
): HumanizedColEntry {
  const render = (v: unknown): string =>
    // Values are humanized (flattened) before merge, so this normally sees strings/numbers; guard
    // anyway so a stray object never becomes the literal "[object Object]" in the joined diff.
    typeof v === "object" ? JSON.stringify(v) : String(v);
  const join = (x: unknown, y: unknown): string | null => {
    const seen = new Set<string>();
    const parts: string[] = [];
    for (const v of [x, y]) {
      if (v === null || v === undefined) continue;
      for (const piece of render(v).split(", ")) {
        if (piece !== "" && !seen.has(piece)) {
          seen.add(piece);
          parts.push(piece);
        }
      }
    }
    return parts.length ? parts.join(", ") : null;
  };
  const an = a as HumanizedColEntry;
  const bn = b as HumanizedColEntry;
  const merged: HumanizedColEntry = {
    old: join(a.old, b.old),
    new: join(a.new, b.new),
  };
  if (an.oldName != null || bn.oldName != null)
    merged.oldName = join(an.oldName, bn.oldName);
  if (an.newName != null || bn.newName != null)
    merged.newName = join(an.newName, bn.newName);
  return merged;
}

/**
 * Combine materialized rows that share an audit identity — the idempotency key
 * (operationId + sourceTable + entityId + action). Several child / value /
 * assignment rows that roll up to the same owner in one operation would otherwise
 * be silently dropped by writeAuditLogRows' `ON CONFLICT DO NOTHING` (only the
 * first survives). Merging here preserves EVERY change: distinct columns are
 * unioned; a column present in several rows (e.g. N project-config assignments →
 * one `workflowId` column) has its display values joined into a deduped comma
 * list so the auditor sees ALL of them — not just the first.
 */
function mergeByIdentity(rows: MaterializedRow[]): MaterializedRow[] {
  const byKey = new Map<string, MaterializedRow>();
  for (const r of rows) {
    const key = `${r.operationId ?? ""} ${r.sourceTable} ${r.entityId} ${r.action}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...r, changes: { ...r.changes } });
      continue;
    }
    for (const col of Object.keys(r.changes)) {
      const current = existing.changes[col];
      existing.changes[col] =
        current === undefined
          ? r.changes[col]
          : mergeColumnEntries(current, r.changes[col]);
    }
  }
  return [...byKey.values()];
}

/**
 * Replace a (bulk) TestRunCases CREATE or DELETE diff — the noisy per-column id /
 * order / iteration-counter set (add) or the isDeleted flip (remove) — with one
 * readable line: "N test cases added" / "N test cases removed" carrying the
 * comma-listed case names. Runs AFTER mergeByIdentity, so a bulk add/remove already
 * merged into one row reads as a count + the named list instead of raw ids. The
 * count comes from the merged `repositoryCaseId` column (numeric pks never contain
 * ", "), with the name-list length as a fallback. A soft-delete (UPDATE isDeleted)
 * only carries repositoryCaseId because the trigger registry lists it in captureCols;
 * a hard delete carries it on the `old` side. Non-case and untouched-action rows pass
 * through.
 */
export function summarizeBulkCaseChanges(
  rows: MaterializedRow[]
): MaterializedRow[] {
  return rows.map((r) => {
    if (
      r.sourceTable !== "TestRunCases" ||
      (r.action !== "CREATE" && r.action !== "DELETE")
    )
      return r;
    const caseCol = r.changes.repositoryCaseId as HumanizedColEntry | undefined;
    const names =
      caseCol?.newName ?? caseCol?.new ?? caseCol?.oldName ?? caseCol?.old;
    if (names == null) return r;
    const idList = caseCol?.new ?? caseCol?.old;
    const count =
      idList != null
        ? String(idList).split(", ").length
        : String(names).split(", ").length;
    const verb = r.action === "CREATE" ? "added" : "removed";
    const label = `${count} test case${count === 1 ? "" : "s"} ${verb}`;
    const entry =
      r.action === "CREATE"
        ? { old: null, new: String(names) }
        : { old: String(names), new: null };
    return { ...r, changes: { [label]: entry } };
  });
}

/** Savepoint names for the FK-poison isolation backstop in writeAuditLogRows (constant, not row data). */
const BATCH_SAVEPOINT = "audit_cdc_batch";
const ROW_SAVEPOINT = "audit_cdc_row";
/** Savepoint names for the per-group isolation in pollDataChangeLogsOnce (constant, not row data). */
const GROUP_SAVEPOINT = "audit_cdc_group";
const WRITE_SAVEPOINT = "audit_cdc_write";

/** Coerce a materialized row's projectId to a finite integer, or null when absent/unparseable. */
function toProjectId(raw: string | null): number | null {
  if (raw == null) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * Resolve which of the batch's referenced project ids still exist. `AuditLog.projectId` has an FK to
 * Projects (ON DELETE SET NULL), but SET NULL only rewrites EXISTING rows — it does nothing for a
 * fresh INSERT, so a captured projectId that points at an already-deleted project would 23503-abort
 * the whole batch INSERT (and, since inserts + the processed=true cursor share one transaction, wedge
 * the tenant's audit pipeline in an infinite re-poll). Resolving the live set once per batch lets us
 * null the danglers before the write — matching the FK's SET NULL intent while preserving the audit
 * trail. One query for the whole batch (no per-row N+1).
 */
async function resolveExistingProjectIds(
  tx: RawTxClient,
  materialized: MaterializedRow[]
): Promise<Set<number>> {
  const referenced = new Set<number>();
  for (const m of materialized) {
    const pid = toProjectId(m.projectId);
    if (pid != null) referenced.add(pid);
  }
  if (referenced.size === 0) return referenced;
  const rows = await tx.$queryRawUnsafe<
    Array<{ id: number | bigint | string }>
  >(`SELECT id FROM "Projects" WHERE id = ANY($1::int[])`, [...referenced]);
  return new Set(rows.map((r) => Number(r.id)));
}

/**
 * Audited root tables carrying a scalar `projectId`, mapped to their primary-key
 * type. A row attributed to one of these — either because it IS such a row or
 * because a child rolled up to it — can always be scoped by reading the owner's
 * project.
 *
 * Every entry must be a table in scripts/trigger-registry.ts (an unaudited table
 * never appears as an entityType) AND declare `projectId Int` in schema.zmodel.
 * The pk type selects the array cast for the batched lookup: casting `id` itself
 * would work for both but defeats the primary-key index on tables large enough
 * for this to matter.
 */
export const PROJECT_SCOPED_ROOT_TABLES: Record<string, "int" | "text"> = {
  RepositoryCases: "int",
  RepositoryCaseVersions: "int",
  TestRuns: "int",
  Sessions: "int",
  Milestones: "int",
  SharedStepGroup: "int",
  Repositories: "int",
  RepositoryFolders: "int",
  DataSet: "int",
  Issue: "int",
  DuplicateScanResult: "int",
  StepSequenceMatch: "int",
  ImpactAnalysis: "int",
  FailureSignature: "int",
  CaseQuarantine: "int",
  ReviewRequest: "text",
  ProjectIntegration: "text",
  WebhookConfig: "text",
  Comment: "text",
};

/**
 * Ids that cannot address a single row: empty, composite ("5:390"), or the
 * synthetic placeholders bulk operations mint.
 */
function isAddressableId(entityId: string): boolean {
  return (
    entityId !== "" &&
    !entityId.includes(":") &&
    !/^(bulk|createMany|deleteMany|create|update|delete)-/.test(entityId)
  );
}

/**
 * Resolve every attachment's project in ONE query. Attachments has no `projectId`
 * column and no single owner: it hangs off a case, a session, a session result, a
 * run, a run result, a run step result, or a JUnit result. Each parent reaches a
 * project by a different number of hops, so they are resolved together as
 * LEFT JOINs and COALESCEd in FK-declaration order (only one is ever non-null).
 */
async function resolveAttachmentProjectIds(
  tx: RawTxClient,
  attachmentIds: number[]
): Promise<Map<string, number>> {
  const rows = await tx.$queryRawUnsafe<
    Array<{ id: number | string; projectId: number | string | null }>
  >(
    `SELECT a.id,
            COALESCE(rc."projectId", s1."projectId", s2."projectId",
                     tr1."projectId", tr2."projectId", tr3."projectId", tr4."projectId") AS "projectId"
       FROM "Attachments" a
       LEFT JOIN "RepositoryCases"    rc   ON rc.id   = a."testCaseId"
       LEFT JOIN "Sessions"           s1   ON s1.id   = a."sessionId"
       LEFT JOIN "SessionResults"     sr   ON sr.id   = a."sessionResultsId"
       LEFT JOIN "Sessions"           s2   ON s2.id   = sr."sessionId"
       LEFT JOIN "TestRuns"           tr1  ON tr1.id  = a."testRunsId"
       LEFT JOIN "TestRunResults"     trr  ON trr.id  = a."testRunResultsId"
       LEFT JOIN "TestRuns"           tr2  ON tr2.id  = trr."testRunId"
       LEFT JOIN "TestRunStepResults" tsr  ON tsr.id  = a."testRunStepResultId"
       LEFT JOIN "TestRunResults"     trr2 ON trr2.id = tsr."testRunResultId"
       LEFT JOIN "TestRuns"           tr3  ON tr3.id  = trr2."testRunId"
       LEFT JOIN "JUnitTestResult"    jr   ON jr.id   = a."junitTestResultId"
       LEFT JOIN "JUnitTestSuite"     js   ON js.id   = jr."testSuiteId"
       LEFT JOIN "TestRuns"           tr4  ON tr4.id  = js."testRunId"
      WHERE a.id = ANY($1::int[])`,
    attachmentIds
  );
  const out = new Map<string, number>();
  for (const r of rows) {
    if (r.projectId != null) out.set(String(r.id), Number(r.projectId));
  }
  return out;
}

/**
 * Last-resort project scoping for rows the capture substrate could not scope.
 *
 * `project_id` is written by the trigger from the row's own `projectCol` or the
 * GUC subject (db/audit_row_change.sql). Child, value and join tables declare
 * neither, so they rely on the owning root row's snapshot being present in the
 * SAME operation (ownerSnapshot passes 1-3 above). When the owner was written by
 * an EARLIER request — a reporter adding cases to a run it created minutes ago, a
 * tag applied to an existing case — no snapshot exists and the row lands with no
 * project, which drops it out of the project audit log entirely.
 *
 * Reading the owner's project live is sound in a way a live `entityName` read
 * would NOT be: an entity never moves between projects, so the value cannot drift
 * from what it was at write time. `entityName` therefore keeps its write-time
 * snapshot and is deliberately left alone here.
 *
 * Batched: one query per owning table for the whole poll batch, plus one for
 * attachments — never per row.
 */
export async function backfillProjectIds(
  tx: RawTxClient,
  materialized: MaterializedRow[]
): Promise<void> {
  const gaps = materialized.filter((m) => toProjectId(m.projectId) == null);
  if (gaps.length === 0) return;

  // A Projects row IS its own scope — the entityId is the project id.
  for (const m of gaps) {
    if (m.entityType === "Projects" && /^\d+$/.test(m.entityId)) {
      m.projectId = m.entityId;
    }
  }

  // Group the remaining gaps by owning table, one batched lookup each.
  const idsByTable = new Map<string, Set<string>>();
  for (const m of gaps) {
    if (toProjectId(m.projectId) != null) continue;
    const pkType = PROJECT_SCOPED_ROOT_TABLES[m.entityType];
    if (pkType == null) continue;
    if (!isAddressableId(m.entityId)) continue;
    if (pkType === "int" && !/^\d+$/.test(m.entityId)) continue;
    const ids = idsByTable.get(m.entityType);
    if (ids) ids.add(m.entityId);
    else idsByTable.set(m.entityType, new Set([m.entityId]));
  }

  for (const [table, ids] of idsByTable) {
    // `table` and its pk cast come only from the static PROJECT_SCOPED_ROOT_TABLES
    // registry (never row data), so interpolating them is safe; ids are bound as $1.
    const pkType = PROJECT_SCOPED_ROOT_TABLES[table];
    const rows = await tx.$queryRawUnsafe<
      Array<{ id: number | string; projectId: number | string | null }>
    >(
      `SELECT id, "projectId" FROM "${table}" WHERE id = ANY($1::${pkType}[])`,
      pkType === "int" ? [...ids].map(Number) : [...ids]
    );
    const found = new Map<string, number>();
    for (const r of rows) {
      if (r.projectId != null) found.set(String(r.id), Number(r.projectId));
    }
    for (const m of gaps) {
      if (m.entityType !== table) continue;
      const pid = found.get(m.entityId);
      if (pid != null) m.projectId = String(pid);
    }
  }

  // Attachments self-attribute (they carry their own filename, which is what the
  // auditor wants to read) but have no owning column, so they resolve separately.
  const attachmentIds = gaps
    .filter(
      (m) =>
        m.entityType === "Attachments" &&
        toProjectId(m.projectId) == null &&
        /^\d+$/.test(m.entityId)
    )
    .map((m) => Number(m.entityId));
  // (Attachments.id is an autoincrement int — the numeric guard is the pk check.)
  if (attachmentIds.length > 0) {
    const found = await resolveAttachmentProjectIds(tx, [
      ...new Set(attachmentIds),
    ]);
    for (const m of gaps) {
      if (m.entityType !== "Attachments") continue;
      const pid = found.get(m.entityId);
      if (pid != null) m.projectId = String(pid);
    }
  }
}

/**
 * Insert ONE materialized row into AuditLog, idempotently. Carries `ON CONFLICT (operationId,
 * sourceTable, entityId, action) WHERE operationId IS NOT NULL DO NOTHING` — a partial unique index —
 * so a re-poll over already-materialized non-null-operationId rows inserts nothing. Returns the count
 * actually inserted (a conflict returns 0). `projectId` is passed already-validated (or null); raw
 * SQL is required because the named partial-index conflict arbiter is not expressible through the
 * Prisma model API. AuditLog.id is @default(cuid()) (generated app-side by Prisma, NOT in Postgres),
 * so a raw INSERT must supply it — gen_random_uuid()::text is a fine unique id; the idempotency index
 * (not the PK) is what de-dupes CDC rows.
 */
async function insertAuditLogRow(
  tx: RawTxClient,
  m: MaterializedRow,
  projectId: number | null
): Promise<number> {
  const changesJson = JSON.stringify(m.changes);
  const metadataJson = JSON.stringify({
    cdc: true,
    sourceTable: m.sourceTable,
    sourceRowId: String(m.sourceRowId),
    tenant: m.tenant,
  });
  const result = await tx.$executeRaw`
    INSERT INTO "AuditLog"
      ("id", "userId", "userName", "userEmail", "action", "entityType", "entityId", "entityName", "changes", "metadata", "operationId", "sourceTable", "projectId", "timestamp")
    VALUES (
      gen_random_uuid()::text,
      ${m.actor},
      ${m.userName},
      ${m.userEmail},
      ${m.action}::"AuditAction",
      ${m.entityType},
      ${m.entityId},
      ${m.entityName},
      ${changesJson}::jsonb,
      ${metadataJson}::jsonb,
      ${m.operationId},
      ${m.sourceTable},
      ${projectId},
      now()
    )
    ON CONFLICT ("operationId", "sourceTable", "entityId", "action") WHERE "operationId" IS NOT NULL
    DO NOTHING
  `;
  return Number(result) || 0;
}

/**
 * Slow path (only entered after the fast batch INSERT hit a residual constraint error): re-insert the
 * rows one at a time under a per-row SAVEPOINT so a single un-insertable row is isolated instead of
 * wedging the whole batch. On an error the row is retried once with projectId forced NULL — this
 * absorbs the narrow TOCTOU race where a project is deleted by a concurrent transaction between the
 * batch resolve and the insert (SET-NULL semantics again). If it STILL fails it is logged and skipped
 * so the poll can never infinite-loop on one poison row (criterion: a single bad row must not wedge
 * the batch). The good rows still commit with the outer transaction.
 */
async function insertRowsIsolated(
  tx: RawTxClient,
  materialized: MaterializedRow[],
  existingProjectIds: Set<number>
): Promise<number> {
  let written = 0;
  for (const m of materialized) {
    const pid = toProjectId(m.projectId);
    const safePid = pid != null && existingProjectIds.has(pid) ? pid : null;
    await tx.$executeRawUnsafe(`SAVEPOINT ${ROW_SAVEPOINT}`);
    try {
      written += await insertAuditLogRow(tx, m, safePid);
    } catch {
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${ROW_SAVEPOINT}`);
      try {
        // Retry with no project association (a project must have vanished under us mid-batch).
        written += await insertAuditLogRow(tx, m, null);
        console.warn(
          `[correlation] nulled dangling projectId for AuditLog row (source ${m.sourceTable}:${String(m.sourceRowId)}) after FK error`
        );
      } catch (secondErr) {
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${ROW_SAVEPOINT}`);
        console.error(
          `[correlation] skipping un-insertable AuditLog row (source ${m.sourceTable}:${String(m.sourceRowId)}):`,
          secondErr
        );
      }
    }
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${ROW_SAVEPOINT}`);
  }
  return written;
}

/**
 * Insert the materialized rows into AuditLog inside the given transaction, idempotently, and return
 * the count actually written. Two-layer FK-poison protection (a captured projectId can point at a
 * since-deleted project — see resolveExistingProjectIds):
 *   1. PRIMARY — resolve the batch's live project ids once and null any dangling reference before the
 *      write. This alone fixes the reported infinite-loop bug (a committed cascade delete leaves the
 *      project simply absent, so its id is nulled and the INSERT never violates the FK).
 *   2. BACKSTOP — run the batch under a SAVEPOINT; if a residual constraint error slips through (e.g.
 *      a concurrent delete between the resolve and the insert), roll the batch back and re-insert
 *      row-by-row so the single offender is isolated/skipped rather than aborting every row. This
 *      guarantees one un-insertable row can never wedge the batch in a re-poll loop again.
 * The happy path costs one extra resolve SELECT plus a SAVEPOINT/RELEASE pair; the per-row isolation
 * only runs on an actual error. Idempotency (ON CONFLICT DO NOTHING) is identical on both paths.
 */
export async function writeAuditLogRows(
  tx: RawTxClient,
  materialized: MaterializedRow[]
): Promise<number> {
  if (materialized.length === 0) return 0;

  const existingProjectIds = await resolveExistingProjectIds(tx, materialized);

  // Fast path: one savepoint wraps the whole batch. Sanitized rows never FK-violate, so this commits
  // in the overwhelming common case; the savepoint only matters if a residual error appears.
  await tx.$executeRawUnsafe(`SAVEPOINT ${BATCH_SAVEPOINT}`);
  try {
    let written = 0;
    for (const m of materialized) {
      const pid = toProjectId(m.projectId);
      const safePid = pid != null && existingProjectIds.has(pid) ? pid : null;
      written += await insertAuditLogRow(tx, m, safePid);
    }
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${BATCH_SAVEPOINT}`);
    return written;
  } catch (batchErr) {
    // A residual constraint error aborted the batch INSERT. Undo the partial batch and isolate.
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${BATCH_SAVEPOINT}`);
    console.error(
      "[correlation] batch AuditLog insert hit a constraint error; retrying rows in isolation:",
      batchErr
    );
    const written = await insertRowsIsolated(
      tx,
      materialized,
      existingProjectIds
    );
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${BATCH_SAVEPOINT}`);
    return written;
  }
}

/** The minimal raw-client surface this module needs (rawDb satisfies it). */
export interface RawTxClient {
  $queryRaw: <T = unknown>(
    query: TemplateStringsArray,
    ...values: unknown[]
  ) => Promise<T>;
  $executeRaw: (
    query: TemplateStringsArray,
    ...values: unknown[]
  ) => Promise<number>;
  $queryRawUnsafe: <T = unknown>(
    query: string,
    ...values: unknown[]
  ) => Promise<T>;
  /** Used for the FK-poison isolation savepoints in writeAuditLogRows (SAVEPOINT/RELEASE/ROLLBACK TO). */
  $executeRawUnsafe: (query: string, ...values: unknown[]) => Promise<number>;
}
export interface RawDbClient extends RawTxClient {
  $transaction: <T>(fn: (tx: RawTxClient) => Promise<T>) => Promise<T>;
}

/** A correlation target: one tenant's raw client (tenantId undefined in single-tenant mode). */
export interface TenantPollClient {
  tenantId: string | undefined;
  client: RawDbClient;
}

/**
 * One poll pass: read up to `batchSize` unprocessed rows under FOR UPDATE SKIP LOCKED, materialize
 * them into AuditLog, and (unless markProcessed=false) mark the source rows processed=true — ALL in
 * a single transaction so a crash rolls back both the cursor advance and the inserts.
 *
 * Every per-group step runs under a SAVEPOINT: a SQL error anywhere aborts the whole Postgres
 * transaction, and a bare try/catch cannot un-abort it — every later statement fails with 25P02, so
 * without the savepoints one poison group would mark nothing and re-poll the same head-of-line batch
 * forever. A failed group's source rows stay processed=false (retried next poll once the underlying
 * issue clears); the rest of the batch drains normally.
 *
 * Returns `processed` = rows whose group COMPLETED this pass (materialized and written), not rows
 * fetched — the supervisor treats processed>0 as "had work" and skips its idle sleep, so counting a
 * failed group as progress would spin the loop at full speed against a poison-only batch.
 */
export async function pollDataChangeLogsOnce(
  db: RawDbClient,
  opts: PollOnceOptions = {}
): Promise<PollOnceResult> {
  const batchSize = opts.batchSize ?? DEFAULT_BATCH_SIZE;
  const markProcessed = opts.markProcessed ?? true;

  const cache = createHumanizeCache(createDbLookup(db as unknown as DbClient), {
    ttlMs: HUMANIZE_TTL_MS,
  });

  // The batched two-hop lookup, bound to this transaction's client (set inside the tx below).
  return db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<RawDclRow[]>`
      SELECT * FROM "DataChangeLog"
      WHERE processed = false
      ORDER BY seq ASC
      LIMIT ${batchSize}
      FOR UPDATE SKIP LOCKED
    `;

    if (rows.length === 0) {
      return { processed: 0, auditLogsWritten: 0 };
    }

    const twoHopQuery = async (
      hopTable: string,
      hopFkCol: string,
      fkValues: Array<number | string>
    ): Promise<TwoHopRow[]> => {
      if (fkValues.length === 0) return [];
      // hopTable / hopFkCol come from the static ROLLUP_MAP (not row data) — safe to interpolate;
      // the fk VALUES are bound as a parameter ($1) via $queryRawUnsafe (no injection surface).
      const sql = `SELECT id, "${hopFkCol}" AS "ownerId" FROM "${hopTable}" WHERE id = ANY($1::int[])`;
      return tx.$queryRawUnsafe<TwoHopRow[]>(
        sql,
        fkValues.map((v) => Number(v))
      );
    };

    const groups = groupByOperationId(rows);
    // One entry per successfully-materialized group: its AuditLog-bound rows plus
    // the source ids to mark done — including no-op rows that were cancelled (they
    // produce no AuditLog row but ARE done, so they must still be marked processed
    // or they would re-poll forever). Kept per group so a write-path failure can
    // release exactly one group's rows back to the queue (see below).
    const units: Array<{
      materialized: MaterializedRow[];
      sourceIds: string[];
    }> = [];

    for (const group of groups) {
      await tx.$executeRawUnsafe(`SAVEPOINT ${GROUP_SAVEPOINT}`);
      try {
        const materialized: MaterializedRow[] = [];
        const rolled = await applyRollupMap(group, twoHopQuery);

        // No-op association churn cancel: when a save re-applies an UNCHANGED
        // many-to-many association it writes a join-table DELETE and a CREATE of
        // the SAME link in the one operation, netting to zero — so a rename reads
        // as "removed tag / added tag". Drop matched DELETE+CREATE pairs per link.
        // A genuine one-sided add or remove keeps its row (only pairs cancel).
        const cancelled = new Set<RawDclRow>();
        {
          const creates = new Map<string, RawDclRow[]>();
          const deletes = new Map<string, RawDclRow[]>();
          for (const { row } of rolled) {
            if (!row.table.startsWith("_")) continue;
            const a = colValue(row, "A");
            const b = colValue(row, "B");
            if (a == null || b == null) continue;
            const key = `${row.table}|${a}|${b}`;
            const action = deriveAction(row);
            const bucket =
              action === "CREATE"
                ? creates
                : action === "DELETE"
                  ? deletes
                  : null;
            if (!bucket) continue;
            const list = bucket.get(key);
            if (list) list.push(row);
            else bucket.set(key, [row]);
          }
          for (const [key, cs] of creates) {
            const ds = deletes.get(key) ?? [];
            const n = Math.min(cs.length, ds.length);
            for (let i = 0; i < n; i++) {
              cancelled.add(cs[i]);
              cancelled.add(ds[i]);
            }
          }
        }
        const kept = rolled.filter((r) => !cancelled.has(r.row));

        // Owning-entity name/project snapshot, harvested from the root row IN THIS GROUP that
        // attributes to itself (its table === entityType and its pk === entityId). A child/value/
        // join row that rolls up to that owner inherits the owner's write-time snapshot — so e.g.
        // editing a case's steps shows the case's name as it was at that instant, without any
        // lookup. (For child-only operations the owner row is absent; those rows carry the GUC
        // subject the originating route set, captured on the row itself — see below.)
        const ownerSnapshot = new Map<
          string,
          { entityName: string | null; projectId: string | null }
        >();
        // Pass 1 (authoritative): the owning root row's own snapshot — the row
        // that attributes to itself (table === entityType, pk === entityId).
        for (const { row, entityType, entityId } of kept) {
          if (
            row.table === entityType &&
            String(row.pk) === String(entityId) &&
            (row.entity_name != null || row.project_id != null)
          ) {
            ownerSnapshot.set(`${entityType}:${entityId}`, {
              entityName: row.entity_name,
              projectId: row.project_id,
            });
          }
        }
        // Pass 2 (fallback): when the owning root row was NOT written in this
        // operation, harvest the subject from any other row in the group that
        // captured it for the same owner — e.g. recording a result writes the
        // TestRunResults row (carrying the run's name/project from the GUC
        // subject) but not the TestRuns row, and the step-result rows that share
        // the operationId then inherit it. Never overwrites a pass-1 snapshot.
        for (const { row, entityType, entityId } of kept) {
          const key = `${entityType}:${entityId}`;
          if (
            !ownerSnapshot.has(key) &&
            (row.entity_name != null || row.project_id != null)
          ) {
            ownerSnapshot.set(key, {
              entityName: row.entity_name,
              projectId: row.project_id,
            });
          }
        }

        // Pass 3 (cross-batch back-fill): a save spanning several transactions (one operationId,
        // many txids) can have its owner root row and its child/value rows land in DIFFERENT poll
        // batches — each txn commits separately, so a poll can cut between them. A child polled
        // after its owner then finds no in-group snapshot above and would show a blank name. The
        // owner's DataChangeLog row still exists (append-only) and carries the write-time name for
        // THIS operationId, so read it from the immutable log — NOT the live entity, so the name is
        // still as-of the change. Only runs when a real operationId is present and an owner is
        // actually missing (txid-grouped rows share one transaction → never split across batches).
        const opId = group.find((r) => r.operation_id)?.operation_id ?? null;
        if (
          opId &&
          kept.some(
            ({ entityType, entityId }) =>
              !ownerSnapshot.has(`${entityType}:${entityId}`)
          )
        ) {
          const backfillRows = await tx.$queryRaw<RawDclRow[]>`
            SELECT * FROM "DataChangeLog"
            WHERE operation_id = ${opId} AND entity_name IS NOT NULL
          `;
          // Roll the name-carrying rows up to their OWNING entity before keying the snapshot. A row
          // that holds the name is often a child carrying the GUC subject (e.g. a TestRunResults row
          // holds the run name), whose owner is TestRuns:<runId> — NOT TestRunResults:<pk>. Keying by
          // the raw (table,pk) would never match a sibling step-result that looks up TestRuns:<runId>.
          const backfillRolled = await applyRollupMap(
            backfillRows,
            twoHopQuery
          );
          for (const { row, entityType, entityId } of backfillRolled) {
            const key = `${entityType}:${entityId}`;
            if (
              !ownerSnapshot.has(key) &&
              (row.entity_name != null || row.project_id != null)
            ) {
              ownerSnapshot.set(key, {
                entityName: row.entity_name,
                projectId: row.project_id,
              });
            }
          }
        }

        for (const { row, entityType, entityId } of kept) {
          const changes = row.changed_cols
            ? await humanize(
                cache,
                row.table,
                withoutNeverAuditedColumns(row.table, row.changed_cols)
              )
            : {};
          const action = deriveAction(row);
          // The trigger injects the rollup FK (unchanged, old === new) on value-only child UPDATEs
          // so the row can attribute to its owner; it's noise in the displayed diff, so drop it.
          // (applyRollupMap above read the FK from the RAW changed_cols, not this humanized copy.)
          for (const key of Object.keys(changes)) {
            // Keep the captured repositoryCaseId on a run-case soft-delete: it IS unchanged
            // (old === new) there, but summarizeBulkCaseChanges needs it to render
            // "N test cases removed: <names>". On any other update it stays noise → dropped.
            if (
              row.table === "TestRunCases" &&
              action === "DELETE" &&
              key === "repositoryCaseId"
            )
              continue;
            const e = changes[key] as { old?: unknown; new?: unknown };
            if (e && e.old === e.new) delete changes[key];
          }
          const owner = ownerSnapshot.get(`${entityType}:${entityId}`);

          // A captured row with no GUC actor (raw rawDb writes, seeds,
          // migrations, or any path without a session) is attributed to the
          // system sentinel so every materialized AuditLog row answers "who".
          let actor = row.actor || SYSTEM_ACTOR_ID;
          // Write-time snapshot, copied straight through (no lookup): the row's own captured
          // value (root rows, or children carrying the GUC subject) first, else the owner's.
          let userName = row.actor_name;
          let entityName = row.entity_name ?? owner?.entityName ?? null;
          let projectId = row.project_id ?? owner?.projectId ?? null;

          // Nameless access/permission rows (sole-sourced from CDC): build a
          // readable label + project scope from the humanized FK names already
          // resolved in `changes` — no lookup, all read from the diff.
          const accessCols = ACCESS_LABEL_COLS[row.table];
          if (accessCols && entityName == null) {
            const parts: string[] = [];
            for (const col of accessCols) {
              const e = changes[col] as
                | {
                    newName?: unknown;
                    oldName?: unknown;
                    new?: unknown;
                    old?: unknown;
                  }
                | undefined;
              const label = e?.newName ?? e?.oldName;
              if (label != null) parts.push(String(label));
              if (projectId == null && col === "projectId") {
                const raw = e?.new ?? e?.old;
                if (raw != null) projectId = String(raw);
              }
            }
            if (parts.length) entityName = parts.join(" → ");
          }

          // Comment is the one exception that needs a lookup: its row carries the
          // creatorId (the actor) and the parent FK (the attached entity) but not
          // their names, and the comment write path sets no GUC actor. Resolve the
          // creator's name and the parent entity's name here.
          if (row.table === "Comment") {
            const creatorId = colValue(row, "creatorId");
            if (creatorId != null) {
              actor = String(creatorId);
              userName =
                (await cache.resolve("User", "name", creatorId)) ?? userName;
            }
            const parentName = await cache.resolve(
              entityType,
              "name",
              entityId
            );
            if (parentName) entityName = parentName;
          }

          materialized.push({
            sourceRowId: row.id,
            sourceTable: row.table,
            op: row.op,
            entityType,
            entityId,
            action,
            actor,
            userName,
            userEmail: row.actor_email,
            entityName,
            projectId,
            // Synthetic tx-based operationId when the browser minted none, so the
            // UI groups same-transaction rows and the idempotency index covers them.
            operationId: effectiveOperationId(row),
            tenant: row.tenant,
            changes,
          });
        }
        // The whole group materialized successfully — record every source row as
        // done (materialized OR cancelled) so none re-polls.
        units.push({
          materialized,
          sourceIds: rolled.map(({ row }) => String(row.id)),
        });
        await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${GROUP_SAVEPOINT}`);
      } catch (err) {
        // Per-group isolation (T-14-05-04): a malformed diff in one group must not wedge the batch.
        // The rollback also clears any transaction-abort a failed materialization statement caused,
        // so the remaining groups still drain. The group's source rows stay processed=false (it
        // never becomes a unit) and are retried on the next poll once the underlying issue clears.
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${GROUP_SAVEPOINT}`);
        await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${GROUP_SAVEPOINT}`);
        console.error(
          "[correlation] group materialization failed, skipping group:",
          err
        );
      }
    }

    // Source ids of every completed group; a write failure below removes the failed
    // group's ids again so only completed rows are marked and counted.
    const processedSourceIds = new Set(units.flatMap((u) => u.sourceIds));
    const materialized = units.flatMap((u) => u.materialized);
    let auditLogsWritten = 0;

    if (materialized.length > 0) {
      // The shared write path runs under its own SAVEPOINT: writeAuditLogRows isolates
      // constraint errors internally (the FK-poison backstop), but a failure OUTSIDE
      // that guard — a project-backfill lookup error, or an abort the backstop cannot
      // absorb — would otherwise poison the transaction and wedge the batch. On failure
      // the write rolls back and each group retries in isolation, so one poison group
      // costs only its own rows (they stay queued) — never the batch.
      await tx.$executeRawUnsafe(`SAVEPOINT ${WRITE_SAVEPOINT}`);
      try {
        // Scope any row the capture substrate could not: rolled-up children whose
        // owner was written by an earlier request, and attachments (no project
        // column of their own). Runs before the merge so every row of a merged
        // identity carries the same project.
        await backfillProjectIds(tx, materialized);

        // Merge same-identity rows so multiple children of one owner in one operation
        // are all preserved instead of being dropped by the idempotency index.
        auditLogsWritten = await writeAuditLogRows(
          tx,
          summarizeBulkCaseChanges(mergeByIdentity(materialized))
        );
        await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${WRITE_SAVEPOINT}`);
      } catch (batchErr) {
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${WRITE_SAVEPOINT}`);
        await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${WRITE_SAVEPOINT}`);
        console.error(
          "[correlation] batch write path failed; retrying groups in isolation:",
          batchErr
        );
        // mergeByIdentity keys on operationId and summarizeBulkCaseChanges maps rows
        // independently, so per-group output is identical to the batch output — no
        // merge crosses a group boundary.
        for (const unit of units) {
          if (unit.materialized.length === 0) continue; // cancelled-only group: nothing to write
          await tx.$executeRawUnsafe(`SAVEPOINT ${WRITE_SAVEPOINT}`);
          try {
            await backfillProjectIds(tx, unit.materialized);
            auditLogsWritten += await writeAuditLogRows(
              tx,
              summarizeBulkCaseChanges(mergeByIdentity(unit.materialized))
            );
            await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${WRITE_SAVEPOINT}`);
          } catch (groupErr) {
            await tx.$executeRawUnsafe(
              `ROLLBACK TO SAVEPOINT ${WRITE_SAVEPOINT}`
            );
            await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${WRITE_SAVEPOINT}`);
            for (const id of unit.sourceIds) processedSourceIds.delete(id);
            console.error(
              `[correlation] write failed for group ${unit.materialized[0]?.operationId ?? "?"}; leaving its ${unit.sourceIds.length} source row(s) queued:`,
              groupErr
            );
          }
        }
      }
    }

    if (markProcessed) {
      // Mark ONLY the rows whose group completed (processedSourceIds includes both
      // the written rows and the no-op-cancelled rows). A group that failed above is
      // excluded and will be re-polled.
      const ids = rows
        .filter((r) => processedSourceIds.has(String(r.id)))
        .map((r) => BigInt(r.id));
      if (ids.length > 0) {
        await tx.$executeRaw`
          UPDATE "DataChangeLog" SET processed = true WHERE id = ANY(${ids}::bigint[])
        `;
      }
    }

    return { processed: processedSourceIds.size, auditLogsWritten };
  });
}

/**
 * Multi-tenant Loop B supervisor. DataChangeLog lives in EVERY tenant database (the capture
 * triggers are applied per-DB), so the consumer must drain each tenant's log into that tenant's
 * AuditLog — a single primary-DB loop would leave every other tenant's audit changes captured but
 * never surfaced (and never purged). Each cycle it re-resolves the live (tenantId, client) set via
 * `listClients` — re-read every pass so tenants added at runtime are picked up WITHOUT a worker
 * restart (mirrors the webhook outbox poller) — and runs ONE poll pass per client, serially.
 * Per-client failures are isolated (logged; the cycle continues with the next tenant). It sleeps
 * `pollIntervalMs` only when NO client had work this cycle, so a backlog on any tenant drains fast.
 * Single-tenant callers pass a `listClients` returning exactly one entry with `tenantId: undefined`.
 *
 * Multi-tenant clients (tenantId defined) back off adaptively: a tenant whose polls keep coming
 * back empty doubles its own interval up to `maxIdlePollIntervalMs`, and snaps back to every-cycle
 * polling on the first poll that finds rows — a tenant with a backlog drains at full cadence until
 * empty. This bounds the idle Postgres fan-out across a mostly-hibernated fleet. The single-tenant
 * client (tenantId undefined) is exempt and keeps the fixed cadence: its database is local to the
 * deployment and prompt audit visibility matters more than one idle poll per interval.
 */
export async function pollDataChangeLogsAcrossTenants(
  listClients: () => TenantPollClient[],
  runningRef: { running: boolean },
  opts: {
    batchSize?: number;
    pollIntervalMs?: number;
    maxIdlePollIntervalMs?: number;
  } = {}
): Promise<void> {
  const batchSize = opts.batchSize ?? DEFAULT_BATCH_SIZE;
  const pollIntervalMs = opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const backoff = createTenantPollBackoff({
    baseIntervalMs: pollIntervalMs,
    maxIntervalMs: opts.maxIdlePollIntervalMs ?? DEFAULT_MAX_IDLE_POLL_MS,
  });

  while (runningRef.running) {
    let clients: TenantPollClient[];
    try {
      clients = listClients();
    } catch (err) {
      // A bad tenant config must not kill the loop — back off and re-resolve next pass.
      console.error(
        "[correlation] failed to resolve tenant clients for Loop B, backing off:",
        err
      );
      await sleep(pollIntervalMs);
      continue;
    }

    backoff.prune(
      clients.flatMap(({ tenantId }) =>
        tenantId !== undefined ? [tenantId] : []
      )
    );

    let anyProcessed = false;
    for (const { tenantId, client } of clients) {
      if (!runningRef.running) break;
      if (tenantId !== undefined && !backoff.shouldPoll(tenantId)) continue;
      try {
        const { processed } = await pollDataChangeLogsOnce(client, {
          batchSize,
        });
        if (processed > 0) anyProcessed = true;
        if (tenantId !== undefined) {
          if (processed > 0) backoff.recordWork(tenantId);
          else backoff.recordEmpty(tenantId);
        }
      } catch (err) {
        // Per-tenant isolation: one tenant's poll failure must not starve the others.
        // A failing tenant backs off like an idle one so an unreachable database
        // is not hammered every cycle.
        if (tenantId !== undefined) backoff.recordEmpty(tenantId);
        console.error(
          `[correlation] Loop B poll failed${tenantId ? ` for tenant ${tenantId}` : ""}, continuing:`,
          err
        );
      }
    }

    if (!anyProcessed) {
      await sleep(pollIntervalMs);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
