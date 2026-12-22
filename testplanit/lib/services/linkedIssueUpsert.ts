/**
 * upsertLinkedIssueShell — the ONE reviewed raw write to `Issue` outside the
 * blessed sync path (`SyncService.upsertIssueFromExternal`).
 *
 * WHY THIS EXISTS: `baseDb` and any `auditedTransaction` client carry
 * side-effect hooks (Elasticsearch, webhook/live emit) but NO policy plugin
 * — the field-level `@deny` predicate on Issue.title/description/status/
 * priority/parentId (schema.zmodel, requirement-lock clause) never fires on
 * their writes. Every non-sync call site that upserts `Issue` on this tier
 * (PROV-06) routes through this function instead, so the lock holds at
 * every tier, not only the policy-client tier.
 *
 * SECURITY CONTRACT FOR REVIEWERS: `LOCKED_ISSUE_FIELDS` and
 * `isRequirementLocked` mirror the schema.zmodel `@deny('update',
 * isRequirement == true && integrationId != null && requirementDetachedAt
 * == null)` clause exactly — change both together. Adding a new raw
 * `issue.upsert`/`issue.update` anywhere else in this codebase is a
 * regression: the structural containment test
 * (`linkedIssueUpsert.containment.test.ts`) fails the build when it finds
 * one outside the reviewed allowlist.
 */

import { issueUrlForms } from "~/lib/integrations/issueUrlForms";
import { parseRepositoryIssueId } from "~/lib/integrations/repositoryIssueId";
import { issueInProjectWhere } from "~/lib/issues/projectMembershipWhere";
import { isUniqueConstraintError } from "~/lib/utils/errors";
import type { TxClient } from "~/lib/zenstack";

type IssueUpsertArgs = Parameters<TxClient["issue"]["upsert"]>[0];

// Mirrors the field-level @deny predicate in schema.zmodel (Issue model,
// requirement-lock clause) — change both together. `name` is deliberately
// NOT locked: it carries the external key and stays writable. `note` is
// deliberately NOT locked: it is a local annotation (Phase 20 decision P1c).
export const LOCKED_ISSUE_FIELDS = [
  "title",
  "description",
  "status",
  "priority",
  "parentId",
] as const;

type LockableRow = {
  isRequirement?: boolean | null;
  integrationId?: number | null;
  requirementDetachedAt?: Date | string | null;
} | null;

/**
 * The lock predicate, identical to the schema.zmodel field-level `@deny`: a
 * synced (integrationId set), classified-as-requirement, non-detached row
 * has its tracker-owned fields locked against non-sync writers.
 */
export function isRequirementLocked(row: LockableRow): boolean {
  if (!row) return false;
  return (
    row.isRequirement === true &&
    row.integrationId != null &&
    row.requirementDetachedAt == null
  );
}

/**
 * The lock's inverse ownership state: a requirement released to local
 * ownership by detach. The user now owns the LOCKED_ISSUE_FIELDS content,
 * so TRACKER-sourced writers (the sync poll, shell refreshes) must not
 * overwrite those five columns — the mirror columns (`externalStatus`,
 * `externalPriority`, `externalData`, `data`) are what they keep fresh.
 */
export function isDetachedRequirement(row: LockableRow): boolean {
  if (!row) return false;
  return row.isRequirement === true && row.requirementDetachedAt != null;
}

interface ReconnectUnlinkedIssueArgs {
  integrationId: number;
  /** The id this integration files the issue under: the upsert key. */
  externalId: string;
  externalKey?: unknown;
  externalUrl?: unknown;
  /** Only consider records this project can see. */
  projectId?: number;
}

/**
 * Deleting an integration leaves its issues in place with no integration,
 * still holding their external id, key and URL, and still linked to cases,
 * runs and results. When an integration is added again for the same tracker
 * it has a new id, so the `[externalId, integrationId]` key no longer finds
 * those records and every writer would create a second one for the same
 * tracker issue.
 *
 * Call this when that key finds nothing. It looks for a record with no
 * integration whose URL is an address of the issue at `externalUrl` and
 * whose id or key is one of the two given, and attaches it to
 * `integrationId` under `externalId`, so the caller's upsert lands on it.
 * The URL is what tells trackers and repositories apart: several providers
 * number issues per repository, and the id column has held the key for some
 * writers.
 *
 * Returns the id of the reconnected record, or null when there was none or
 * another writer got there first.
 */
export async function reconnectUnlinkedIssue(
  db: TxClient,
  args: ReconnectUnlinkedIssueArgs
): Promise<number | null> {
  const { integrationId, externalId, externalKey, externalUrl, projectId } =
    args;
  if (typeof externalUrl !== "string" || externalUrl === "") return null;
  if (
    typeof db.issue?.findFirst !== "function" ||
    typeof db.issue?.updateMany !== "function"
  ) {
    return null;
  }
  const refs = [externalId];
  if (
    typeof externalKey === "string" &&
    externalKey !== "" &&
    externalKey !== externalId
  ) {
    refs.push(externalKey);
  }
  // A record written before ids carried the repository holds the bare number.
  const qualified = parseRepositoryIssueId(externalId);
  if (qualified) refs.push(qualified.number, `#${qualified.number}`);

  // A record that is not in the Trash wins over one that is; reconnecting a
  // deleted one leaves the caller's upsert to treat it as it would have
  // before the integration was deleted.
  const candidate = await db.issue.findFirst({
    where: {
      integrationId: null,
      externalUrl: { in: issueUrlForms(externalUrl) },
      OR: [{ externalId: { in: refs } }, { externalKey: { in: refs } }],
      ...(projectId != null ? issueInProjectWhere(projectId) : {}),
    },
    orderBy: [{ isDeleted: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  if (!candidate) return null;

  try {
    const { count } = await db.issue.updateMany({
      where: { id: candidate.id, integrationId: null },
      data: { integrationId, externalId },
    });
    return count > 0 ? candidate.id : null;
  } catch (error) {
    if (isUniqueConstraintError(error)) return null;
    throw error;
  }
}

/**
 * The reconnect arguments carried by an `issue.upsert` request to the model
 * API, which is how the issue pickers in the browser write: keyed on
 * `externalId_integrationId`, with the URL and the project in `create`.
 * Null for anything else. The project is required so the caller can check
 * the actor may write issues there and keep the search inside it.
 */
export function issueUpsertReconnectArgs(
  model: string,
  operation: string,
  body: unknown
): (ReconnectUnlinkedIssueArgs & { projectId: number }) | null {
  if (model !== "issue" || operation !== "upsert") return null;
  const args = asRecord(body);
  const key = asRecord(asRecord(args?.where)?.externalId_integrationId);
  const create = asRecord(args?.create);
  if (!key || !create) return null;
  const projectId =
    create.projectId ?? asRecord(asRecord(create.project)?.connect)?.id;
  if (
    typeof key.externalId !== "string" ||
    typeof key.integrationId !== "number" ||
    typeof projectId !== "number" ||
    typeof create.externalUrl !== "string"
  ) {
    return null;
  }
  return {
    integrationId: key.integrationId,
    externalId: key.externalId,
    externalKey: create.externalKey,
    externalUrl: create.externalUrl,
    projectId,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

interface UpsertLinkedIssueShellArgs {
  externalId: string;
  integrationId: number;
  create: Record<string, unknown>;
  update: Record<string, unknown>;
  select?: Record<string, unknown>;
}

export async function upsertLinkedIssueShell(
  db: TxClient,
  args: UpsertLinkedIssueShellArgs
): Promise<any> {
  const { externalId, integrationId, create, update, select } = args;
  const where = { externalId_integrationId: { externalId, integrationId } };

  // Guarded existence pre-check — same idiom as
  // `SyncService.upsertIssueFromExternal` and
  // `MilestoneSyncService._upsertMilestoneShell`: some db clients/mocks
  // (and any injected transaction client) expose `issue.upsert` but omit
  // `findUnique` — absence reads as "not found" rather than throwing.
  const findExisting = async () =>
    typeof db.issue?.findUnique === "function"
      ? await db.issue.findUnique({
          where,
          select: {
            id: true,
            isRequirement: true,
            integrationId: true,
            requirementDetachedAt: true,
          },
        })
      : null;
  let existing = await findExisting();
  if (!existing) {
    const reconnectedId = await reconnectUnlinkedIssue(db, {
      integrationId,
      externalId,
      externalKey: create.externalKey,
      externalUrl: create.externalUrl,
    });
    if (reconnectedId != null) existing = await findExisting();
  }

  // Only the update branch is ever stripped — a fresh create has no prior
  // state to protect, and the caller's create payload is the row's own
  // initial values, not an overwrite. Both ownership states strip: while
  // LOCKED the tracker owns these fields and a local writer's stale copy
  // must not land; once DETACHED the user owns them and a tracker-sourced
  // refresh must not clobber local edits. Either way the shell's update
  // only refreshes mirror/metadata columns.
  let effectiveUpdate = update;
  if (isRequirementLocked(existing) || isDetachedRequirement(existing)) {
    effectiveUpdate = { ...update };
    for (const field of LOCKED_ISSUE_FIELDS) {
      delete effectiveUpdate[field];
    }
  }

  const row = await db.issue.upsert({
    where,
    create: create as IssueUpsertArgs["create"],
    update: effectiveUpdate as IssueUpsertArgs["update"],
    ...(select ? { select: select as IssueUpsertArgs["select"] } : {}),
  });
  // The caller's project reaches the row whether this took the create or
  // the update branch: a row another project imported first is shared, not
  // taken over.
  if (
    typeof create.projectId === "number" &&
    create.projectId > 0 &&
    typeof row?.id === "number"
  ) {
    await ensureIssueProjectMembership(db, row.id, create.projectId);
  }
  return row;
}

/**
 * Record that `projectId` reaches `issueId`. Idempotent; absent on clients
 * that do not expose the model (mocks, narrow transaction clients) it is a
 * no-op rather than a throw, matching the guarded `findUnique` pre-checks.
 */
export async function ensureIssueProjectMembership(
  db: TxClient,
  issueId: number,
  projectId: number
): Promise<void> {
  if (typeof db.issueProjectMembership?.upsert !== "function") return;
  await db.issueProjectMembership.upsert({
    where: { issueId_projectId: { issueId, projectId } },
    create: { issueId, projectId },
    update: {},
  });
}
