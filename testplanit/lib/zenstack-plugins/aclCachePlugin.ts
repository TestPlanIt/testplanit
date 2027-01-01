// Drops the cached project scopes (lib/authContext.ts, 60s in Valkey) when a
// write changes what they are computed from, so a granted or revoked project
// permission, group membership, role grid or project default applies on the
// next request instead of when the cache entry expires.
//
// It runs AFTER the transaction commits (`runAfterMutationWithinTransaction:
// false`): dropped inside the transaction, the entry could be recomputed from
// the rows as they were before the commit and cached again for a full minute.
// The hook does not fire for a transaction that rolls back.
//
// Writes on the raw client carry no plugins and are not seen here (the SCIM
// services use it); for those the cache's own expiry stays the bound.
import { definePlugin } from "@zenstackhq/orm";

import { schema } from "~/zenstack/schema";

/** Any write to one of these changes somebody's resolved project scopes. */
const SCOPE_SOURCE_MODELS = new Set<string>([
  "ProjectAssignment",
  "UserProjectPermission",
  "GroupProjectPermission",
  "GroupAssignment",
  "RolePermission",
]);

/** The project columns the scopes are computed from. */
const PROJECT_SCOPE_FIELDS = [
  "defaultAccessType",
  "defaultRoleId",
  "createdBy",
  "isDeleted",
] as const;

type Row = Record<string, unknown>;

function projectScopeChanged(before: Row[], after: Row[]): boolean {
  // Without both images there is nothing to compare; assume it changed.
  if (before.length === 0 || before.length !== after.length) return true;
  const beforeById = new Map(before.map((row) => [row.id, row]));
  return after.some((row) => {
    const old = beforeById.get(row.id);
    return (
      !old || PROJECT_SCOPE_FIELDS.some((field) => old[field] !== row[field])
    );
  });
}

// `lib/authContext` is imported lazily: it reaches `lib/db` -> `lib/zenstack`,
// which registers this plugin at module scope, so a static import here would
// be a cycle (see the same note in esSyncPlugin).
async function dropScopes(): Promise<void> {
  try {
    const { invalidateAllAccessibleProjectIds } =
      await import("~/lib/authContext");
    await invalidateAllAccessibleProjectIds();
  } catch (error) {
    console.error("Failed to drop the cached project scopes:", error);
  }
}

// A bulk change (an import, a dialog saving many rows) fires this hook once
// per row. One drop runs at a time; writes that land while it runs share a
// single follow-up drop, which starts after their commit and so covers them.
// Every caller resolves only once a drop that began after its own write has
// finished.
let inFlight: Promise<void> | null = null;
let followUp: Promise<void> | null = null;

function invalidateScopes(): Promise<void> {
  if (!inFlight) {
    inFlight = dropScopes().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }
  followUp ??= inFlight.then(() => {
    followUp = null;
    return invalidateScopes();
  });
  return followUp;
}

export const aclCachePlugin = definePlugin(schema, {
  id: "testplanit-acl-cache",

  onEntityMutation: {
    $all: {
      runAfterMutationWithinTransaction: false,

      beforeEntityMutation: async ({
        model,
        action,
        loadBeforeMutationEntities,
      }) => {
        if (
          (model === "Projects" || model === "Roles" || model === "Groups") &&
          action === "update"
        ) {
          await loadBeforeMutationEntities();
        }
      },

      afterEntityMutation: async ({
        model,
        action,
        loadAfterMutationEntities,
        beforeMutationEntities,
      }) => {
        if (SCOPE_SOURCE_MODELS.has(model)) {
          await invalidateScopes();
          return;
        }

        if (model !== "Projects" && model !== "Roles" && model !== "Groups") {
          return;
        }
        if (action !== "update") {
          // A new project can be open to everyone through its default; a
          // removed role or project takes its grants with it.
          await invalidateScopes();
          return;
        }

        const before = (beforeMutationEntities ?? []) as Row[];
        const after = ((await loadAfterMutationEntities()) ?? []) as Row[];
        const changed =
          model === "Projects"
            ? projectScopeChanged(before, after)
            : before.length === 0 ||
              before.length !== after.length ||
              after.some(
                (row) =>
                  before.find((old) => old.id === row.id)?.isDeleted !==
                  row.isDeleted
              );
        if (changed) await invalidateScopes();
      },
    },
  },
});
