// lib/zenstack-plugins/completedRunLinksPlugin.ts
//
// The issues linked to a completed test run are add-only: an issue may still
// be linked (the run is evidence for it), none may be unlinked. The link is an
// implicit many-to-many relation, so there is no row the access rules could
// allow creating and refuse deleting. This plugin reads the write instead: a
// write made by a signed-in user that would take an issue off a completed run
// is refused, from either side of the relation.
//
// It acts only on a client bound to a user (the policy client), for every
// user, system administrators included. Server code on the unrestricted
// clients (tracker sync, the trash) is not affected. It looks the runs up
// under the caller's own access rules: the write's `where` is the caller's,
// and an answer about rows the caller cannot read would tell what they hold.
import { definePlugin } from "@zenstackhq/orm";

import { noteModelApiWriteRejection } from "~/lib/modelApiWriteGate";
import { schema } from "~/zenstack/schema";

const UPDATE_OPERATIONS = new Set([
  "update",
  "updateMany",
  "updateManyAndReturn",
  "upsert",
]);

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Thrown when a write would unlink an issue from a completed test run. */
export class CompletedRunLinkError extends Error {
  readonly code = "RUN_COMPLETED";
  constructor() {
    super(
      "This test run is completed. Issues can still be linked to it, but a linked issue can no longer be removed."
    );
    this.name = "CompletedRunLinkError";
  }
}

function refuse(): never {
  const error = new CompletedRunLinkError();
  noteModelApiWriteRejection({ code: error.code, message: error.message });
  throw error;
}

interface LinkWrite {
  /** Ids the write removes; null when it removes links it does not name. */
  removes: number[] | null;
  /** The ids a `set` leaves linked; undefined when the write has no `set`. */
  keeps?: number[];
}

/** The ids named by a relation operand: `{ id }`, a list of them, or neither. */
function namedIds(operand: unknown): number[] | null {
  const entries = Array.isArray(operand) ? operand : [operand];
  const found: number[] = [];
  for (const entry of entries) {
    if (!isRow(entry) || typeof entry.id !== "number") return null;
    found.push(entry.id);
  }
  return found;
}

/** What a nested write on the relation takes away, or null when nothing. */
function linkWrite(relation: unknown): LinkWrite | null {
  if (!isRow(relation)) return null;
  const write: LinkWrite = { removes: [] };
  let removesSomething = false;
  for (const key of ["disconnect", "delete", "deleteMany"] as const) {
    if (!(key in relation) || relation[key] === undefined) continue;
    removesSomething = true;
    const ids = key === "deleteMany" ? null : namedIds(relation[key]);
    write.removes =
      ids === null || write.removes === null
        ? null
        : [...write.removes, ...ids];
  }
  if ("set" in relation && relation.set !== undefined) {
    const kept = namedIds(relation.set);
    // A `set` whose members cannot be read is treated as removing everything.
    if (kept === null) return { removes: null };
    write.keeps = kept;
    removesSomething = true;
  }
  return removesSomething ? write : null;
}

const PLUGIN_ID = "testplanit-completed-run-links";

/** The reads below, on the caller's client without this plugin. */
interface CallerClient {
  testRuns: { findMany(args: unknown): Promise<Row[]> };
  issue: { findMany(args: unknown): Promise<Row[]> };
}

const idsOf = (rows: unknown): number[] =>
  Array.isArray(rows)
    ? rows
        .map((row) => (isRow(row) ? row.id : undefined))
        .filter((id): id is number => typeof id === "number")
    : [];

/** True when `write` takes any of `linked` away. */
function takesAway(write: LinkWrite, linked: number[]): boolean {
  if (linked.length === 0) return false;
  if (write.removes === null) return true;
  if (write.removes.some((id) => linked.includes(id))) return true;
  return (
    write.keeps !== undefined && linked.some((id) => !write.keeps!.includes(id))
  );
}

export const completedRunLinksPlugin = definePlugin(schema, {
  id: PLUGIN_ID,

  onQuery: async ({ model, operation, args, proceed, client }) => {
    const bound = (client as unknown as { $auth?: unknown }).$auth;
    if (
      !bound ||
      !UPDATE_OPERATIONS.has(operation) ||
      (model !== "TestRuns" && model !== "Issue")
    ) {
      return proceed(args as never);
    }

    const write = (args ?? {}) as { where?: unknown; data?: Row; update?: Row };
    const data = operation === "upsert" ? write.update : write.data;
    const relation = model === "TestRuns" ? "issues" : "testRuns";
    const change = isRow(data) ? linkWrite(data[relation]) : null;
    if (!change) return proceed(args as never);

    // The plugin client has no model accessors; a derived client shares the
    // connection and the caller's access rules and, without this plugin, does
    // not re-enter the hook.
    const caller = client.$unuse(PLUGIN_ID) as unknown as CallerClient;

    if (model === "TestRuns") {
      // The completed runs this write reaches, with the issues linked now.
      const runs = await caller.testRuns.findMany({
        where: { AND: [write.where ?? {}, { isCompleted: true }] },
        select: { id: true, issues: { select: { id: true } } },
      });
      if (runs.some((run) => takesAway(change, idsOf(run.issues)))) {
        refuse();
      }
    } else {
      // The issues this write reaches, with their completed runs linked now.
      const issues = await caller.issue.findMany({
        where: write.where ?? {},
        select: {
          id: true,
          testRuns: { where: { isCompleted: true }, select: { id: true } },
        },
      });
      if (issues.some((issue) => takesAway(change, idsOf(issue.testRuns)))) {
        refuse();
      }
    }

    return proceed(args as never);
  },
});
