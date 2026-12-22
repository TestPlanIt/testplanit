import { randomUUID } from "node:crypto";
import type { TxClient } from "~/lib/zenstack";

import { getAuditContext, SYSTEM_ACTOR_ID } from "~/lib/auditContext";

/**
 * Outbox emit seam.
 *
 * Called from:
 *  - lib/db.ts $extends middleware hooks for testRuns, sessions,
 *    issue, repositoryCases, testRunResult, sessionResults — every emission
 *    site is alongside an existing auditCreate/Update/Delete call. The
 *    middleware constructs an explicit `db.$transaction(async (tx) => ...)`
 *    that wraps the entity mutation AND this emit() call so both writes
 *    commit-or-rollback atomically (crash safety).
 *  - app/actions/webhook-config.ts sendTestOutboundWebhook for the
 *    synthetic `webhook.test` event — also wrapped in db.$transaction.
 *
 * Crash safety: writes are MANDATORILY inside the caller's tx. The
 * outbox row commits with the entity change in the same DB transaction;
 * the worker (webhookOutboxWorker) picks it up async via SKIP LOCKED.
 *
 * **Why tx is required (not optional with singleton fallback):** Prisma
 * does NOT auto-route singleton-client calls into an active $transaction
 * via AsyncLocalStorage in v5/v6. The existing audit/ES sync hooks in
 * lib/db.ts work despite calling the singleton because they enqueue
 * to BullMQ (audit) or fire-and-forget promises (ES sync) — neither is
 * transactionally bound to the producing entity write. The outbox row MUST
 * commit in the same tx as the entity; therefore the caller MUST construct
 * the tx explicitly and thread it here.
 *
 * Suppression: callers who don't want emission (backfill scripts,
 * migrations) call inside `runWithAuditContext({ suppressWebhooks: true }, ...)`.
 *
 * Actor resolution (matches captureAuditEvent at lib/services/auditLog.ts):
 *   const actorUserId = opts.actorUserId ?? ctx?.userId ?? null;
 * SYSTEM_ACTOR_ID, when passed explicitly, maps to NULL in the DB column
 * (no User row exists for the literal "__system__" value).
 */

export interface WebhookEventEmitOptions {
  /** Required: which project this event belongs to (Postgres FK on WebhookOutboxEvent.projectId). */
  projectId: number;
  /**
   * REQUIRED: the `TxClient` returned by
   * `db.$transaction(async (tx) => ...)`. There is NO fallback to
   * the singleton client (Prisma does not route singleton calls into
   * an active tx via ALS — see file-level docs). Typed narrowly so the
   * type system rejects calls outside a transaction; runtime guard below
   * catches `as any` bypasses.
   */
  tx: TxClient;
  /**
   * Optional explicit actor; when omitted, falls back to
   * `getAuditContext().userId`, then `null`. SYSTEM_ACTOR_ID, when passed
   * explicitly, maps to NULL in the DB column.
   */
  actorUserId?: string | null;
  /** Optional explicit timestamp (used by tests; production callers omit). */
  eventTimestamp?: Date;
}

export interface EmitResult {
  /** The `evt_<uuid-v4>` identifier persisted on this row. Stable across all WebhookDelivery retries. */
  eventId: string;
  /** The DB row id (cuid) — useful for correlating in tests. */
  outboxRowId: string;
}

/** The most outbox rows `emitMany` writes in one statement. */
export const EMIT_MANY_CHUNK = 1000;

export const webhookEvents = {
  /**
   * Write one WebhookOutboxEvent row inside the caller's transaction.
   * Returns the eventId so the caller can correlate downstream deliveries.
   * Returns null when emission is suppressed via auditContext.suppressWebhooks.
   */
  async emit(
    eventName: string,
    data: unknown,
    opts: WebhookEventEmitOptions
  ): Promise<EmitResult | null> {
    // Runtime guard — catches `as any` bypasses of the TypeScript contract.
    if (!opts || !opts.tx) {
      throw new Error("webhookEvents.emit requires a TxClient");
    }
    const ctx = getAuditContext();
    if (ctx?.suppressWebhooks === true) {
      // Suppression hatch
      return null;
    }
    const resolvedActorUserId =
      opts.actorUserId === SYSTEM_ACTOR_ID
        ? null
        : opts.actorUserId !== undefined
          ? opts.actorUserId
          : (ctx?.userId ?? null);
    const eventId = `evt_${randomUUID()}`;
    const eventTimestamp = opts.eventTimestamp ?? new Date();
    const outboxRowId = `who_${randomUUID()}`;
    // Write the outbox row via a raw INSERT inside the caller's transaction.
    // WebhookOutboxEvent is `@@deny('create,update,delete', true)` — an
    // append-only lock that blocks writes through the public RPC. When the
    // producing entity mutation runs on the policy client (e.g. the import
    // route's getAuthDb), the in-tx hook client threaded here is policy-enhanced,
    // so an ORM `.create` would hit that deny and roll the whole mutation back. A
    // raw INSERT bypasses the CRUD policy layer (the same seam the audit-context
    // `set_config` write uses) while still committing in the same transaction as
    // the entity. The payload is serialized to a JSON string and cast to jsonb —
    // entity snapshots carry Date objects that a typed Json input would reject.
    await opts.tx.$executeRaw`
      INSERT INTO "WebhookOutboxEvent"
        ("id", "projectId", "eventName", "eventId", "eventTimestamp", "actorUserId", "payload", "createdAt")
      VALUES (
        ${outboxRowId}, ${opts.projectId}, ${eventName}, ${eventId},
        ${eventTimestamp}, ${resolvedActorUserId},
        ${JSON.stringify(data ?? null)}::jsonb, now()
      )
    `;
    return { eventId, outboxRowId };
  },

  /**
   * Write one WebhookOutboxEvent row per payload inside the caller's
   * transaction, for a write that changes many records at once. The rows
   * are what `emit` would have written one at a time, with one shared
   * timestamp, sent a statement per `EMIT_MANY_CHUNK` rows.
   *
   * Returns the ids in payload order, or an empty list when emission is
   * suppressed.
   */
  async emitMany(
    eventName: string,
    payloads: readonly unknown[],
    opts: WebhookEventEmitOptions
  ): Promise<EmitResult[]> {
    if (!opts || !opts.tx) {
      throw new Error("webhookEvents.emitMany requires a TxClient");
    }
    const ctx = getAuditContext();
    if (ctx?.suppressWebhooks === true || payloads.length === 0) {
      return [];
    }
    const resolvedActorUserId =
      opts.actorUserId === SYSTEM_ACTOR_ID
        ? null
        : opts.actorUserId !== undefined
          ? opts.actorUserId
          : (ctx?.userId ?? null);
    const eventTimestamp = opts.eventTimestamp ?? new Date();
    const results: EmitResult[] = [];
    for (let start = 0; start < payloads.length; start += EMIT_MANY_CHUNK) {
      const chunk = payloads.slice(start, start + EMIT_MANY_CHUNK);
      const emitted = chunk.map(() => ({
        eventId: `evt_${randomUUID()}`,
        outboxRowId: `who_${randomUUID()}`,
      }));
      const rowIds = emitted.map((row) => row.outboxRowId);
      const eventIds = emitted.map((row) => row.eventId);
      const bodies = chunk.map((data) => JSON.stringify(data ?? null));
      // The casts name each parameter's type: in an INSERT ... SELECT the
      // target columns do not, as they do for a VALUES list.
      await opts.tx.$executeRaw`
        INSERT INTO "WebhookOutboxEvent"
          ("id", "projectId", "eventName", "eventId", "eventTimestamp", "actorUserId", "payload", "createdAt")
        SELECT
          r."id", ${opts.projectId}::int, ${eventName}::text, r."eventId",
          ${eventTimestamp}::timestamptz, ${resolvedActorUserId}::text,
          r."payload"::jsonb, now()
        FROM unnest(${rowIds}::text[], ${eventIds}::text[], ${bodies}::text[])
          AS r("id", "eventId", "payload")
      `;
      results.push(...emitted);
    }
    return results;
  },
};
