import type { DbClient } from "~/lib/zenstack";

/**
 * Finds and repairs case versions credited to the case's creator when another
 * user saved them.
 *
 * Before 1.3.6 the case editor, bulk edit, result submission, the automated-flag
 * hook and case upkeep wrote the case's `creatorId` / `creatorName` onto every
 * new version. The audit log kept the real actor: each save moves
 * `RepositoryCases.currentVersion` up by one, and that update is logged under
 * the user who made it. A version is repaired when:
 *
 *   - it is above version 1 and names the case's creator,
 *   - exactly one user moved the case to that version number, and that user is
 *     someone else with a User row.
 *
 * Audit entries older than the case are left out: they belong to an earlier
 * case with the same id.
 *
 * Skipped, and reported:
 *   - several users moved the case to the same version number;
 *   - no user: the change was made by the system, a webhook or a script, or the
 *     account no longer exists;
 *   - the same transaction deleted another case, which is how a merge renumbers
 *     the merged case's versions onto the one it keeps;
 *   - the version was written during an import that user ran, because imports
 *     credit the case's creator on purpose.
 *
 * Only `creatorId` and `creatorName` change. Dates stay as they are: the audit
 * log is stamped when its worker processed the change, not when it was made.
 */

export type VersionAuthorOutcome =
  "repair" | "severalUsers" | "noUser" | "merge" | "import";

export interface VersionAuthorCandidate {
  versionId: number;
  caseId: number;
  version: number;
  projectId: number;
  projectName: string;
  createdAt: Date;
  creatorId: string;
  creatorName: string;
  /** The user the audit log names, when there is exactly one. */
  auditUserId: string | null;
  auditUserName: string | null;
  outcome: VersionAuthorOutcome;
}

export interface VersionAuthorUndoEntry {
  versionId: number;
  caseId: number;
  version: number;
  from: { creatorId: string; creatorName: string };
  to: { creatorId: string; creatorName: string };
}

type RawDb = Pick<DbClient, "$queryRaw" | "$executeRaw" | "$transaction">;

export async function findVersionAuthorCandidates(
  db: RawDb,
  options: { projectId?: number | null } = {}
): Promise<VersionAuthorCandidate[]> {
  const projectId = options.projectId ?? null;
  const rows = await db.$queryRaw<
    Array<{
      versionId: number;
      caseId: number;
      version: number;
      projectId: number;
      projectName: string;
      createdAt: Date;
      creatorId: string;
      creatorName: string;
      actors: bigint | number;
      auditUserId: string | null;
      auditUserName: string | null;
      userExists: boolean;
      merge: boolean;
      import: boolean;
    }>
  >`
    WITH audit_bumps AS MATERIALIZED (
      SELECT al."entityId"::int AS case_id,
             (al.changes -> 'currentVersion' ->> 'new')::int AS version,
             al."userId" AS user_id,
             al."userName" AS user_name,
             al."operationId" AS operation_id,
             al.timestamp
      FROM "AuditLog" al
      WHERE al."entityType" = 'RepositoryCases'
        AND al.action = 'UPDATE'
        AND al."entityId" ~ '^[0-9]+$'
        AND jsonb_typeof(al.changes -> 'currentVersion' -> 'new') = 'number'
        AND jsonb_typeof(al.changes -> 'currentVersion' -> 'old') = 'number'
        AND (al.changes -> 'currentVersion' ->> 'new')::int
          = (al.changes -> 'currentVersion' ->> 'old')::int + 1
    ), bumps AS (
      SELECT b.*
      FROM audit_bumps b
      JOIN "RepositoryCases" bc ON bc.id = b.case_id
      WHERE b.timestamp >= bc."createdAt"
    ), per_version AS (
      SELECT case_id,
             version,
             count(DISTINCT coalesce(user_id, '')) AS actors,
             min(user_id) AS user_id,
             min(nullif(user_name, '')) AS user_name,
             array_agg(DISTINCT operation_id)
               FILTER (WHERE operation_id IS NOT NULL) AS operation_ids
      FROM bumps
      GROUP BY case_id, version
    )
    SELECT v.id AS "versionId",
           v."repositoryCaseId" AS "caseId",
           v.version,
           c."projectId",
           p.name AS "projectName",
           v."createdAt",
           v."creatorId",
           v."creatorName",
           pv.actors,
           CASE WHEN pv.actors = 1 THEN pv.user_id END AS "auditUserId",
           CASE WHEN pv.actors = 1 THEN coalesce(pv.user_name, u.name) END
             AS "auditUserName",
           (u.id IS NOT NULL) AS "userExists",
           EXISTS (
             SELECT 1
             FROM "AuditLog" d
             WHERE d."operationId" = ANY (pv.operation_ids)
               AND d."entityType" = 'RepositoryCases'
               AND d."entityId" <> v."repositoryCaseId"::text
               AND d.changes -> 'isDeleted' ->> 'new' = 'true'
           ) AS merge,
           (
             EXISTS (
               SELECT 1 FROM "TestmoImportJob" j
               WHERE j."createdById" = pv.user_id
                 AND j."startedAt" IS NOT NULL
                 AND v."createdAt" BETWEEN j."startedAt"
                   AND coalesce(j."completedAt", j."updatedAt")
             )
             OR EXISTS (
               SELECT 1 FROM "QaseImportJob" j
               WHERE j."createdById" = pv.user_id
                 AND j."startedAt" IS NOT NULL
                 AND v."createdAt" BETWEEN j."startedAt"
                   AND coalesce(j."completedAt", j."updatedAt")
             )
           ) AS import
    FROM "RepositoryCaseVersions" v
    JOIN "RepositoryCases" c ON c.id = v."repositoryCaseId"
    JOIN "Projects" p ON p.id = c."projectId"
    JOIN per_version pv
      ON pv.case_id = v."repositoryCaseId" AND pv.version = v.version
    LEFT JOIN "User" u ON u.id = pv.user_id AND pv.actors = 1
    WHERE v.version > 1
      AND v."creatorId" = c."creatorId"
      AND (pv.actors > 1 OR pv.user_id IS DISTINCT FROM v."creatorId")
      AND (${projectId}::int IS NULL OR c."projectId" = ${projectId}::int)
    ORDER BY c."projectId", v."repositoryCaseId", v.version
  `;

  return rows.map((r) => ({
    versionId: r.versionId,
    caseId: r.caseId,
    version: r.version,
    projectId: r.projectId,
    projectName: r.projectName,
    createdAt: new Date(r.createdAt),
    creatorId: r.creatorId,
    creatorName: r.creatorName,
    auditUserId: r.auditUserId,
    auditUserName: r.auditUserName,
    outcome:
      Number(r.actors) > 1
        ? "severalUsers"
        : !r.userExists
          ? "noUser"
          : r.merge
            ? "merge"
            : r.import
              ? "import"
              : "repair",
  }));
}

const APPLY_CHUNK = 500;

/**
 * Credits each `repair` candidate to the user the audit log names. A version
 * whose author changed since it was found is left alone and listed in
 * `changedSince`.
 */
export async function applyVersionAuthorRepairs(
  db: RawDb,
  candidates: readonly VersionAuthorCandidate[],
  onChunk?: (repaired: readonly VersionAuthorUndoEntry[]) => void
): Promise<{ repaired: VersionAuthorUndoEntry[]; changedSince: number[] }> {
  const repaired: VersionAuthorUndoEntry[] = [];
  const changedSince: number[] = [];
  const toRepair = candidates.filter(
    (c) => c.outcome === "repair" && c.auditUserId
  );

  for (let i = 0; i < toRepair.length; i += APPLY_CHUNK) {
    const chunk = toRepair.slice(i, i + APPLY_CHUNK);
    const done: VersionAuthorUndoEntry[] = [];
    const missed: number[] = [];
    await db.$transaction(async (tx) => {
      for (const c of chunk) {
        const to = {
          creatorId: c.auditUserId!,
          creatorName: c.auditUserName ?? "",
        };
        const count = await tx.$executeRaw`
          UPDATE "RepositoryCaseVersions"
          SET "creatorId" = ${to.creatorId}, "creatorName" = ${to.creatorName}
          WHERE id = ${c.versionId} AND "creatorId" = ${c.creatorId}
        `;
        if (count === 1) {
          done.push({
            versionId: c.versionId,
            caseId: c.caseId,
            version: c.version,
            from: { creatorId: c.creatorId, creatorName: c.creatorName },
            to,
          });
        } else {
          missed.push(c.versionId);
        }
      }
    });
    repaired.push(...done);
    changedSince.push(...missed);
    onChunk?.(repaired);
  }

  return { repaired, changedSince };
}

/**
 * Puts back the authors an earlier run replaced, for each version still
 * credited to the user that run wrote.
 */
export async function undoVersionAuthorRepairs(
  db: RawDb,
  entries: readonly VersionAuthorUndoEntry[]
): Promise<{ restored: number; changedSince: number[] }> {
  let restored = 0;
  const changedSince: number[] = [];
  for (let i = 0; i < entries.length; i += APPLY_CHUNK) {
    const chunk = entries.slice(i, i + APPLY_CHUNK);
    await db.$transaction(async (tx) => {
      for (const e of chunk) {
        const count = await tx.$executeRaw`
          UPDATE "RepositoryCaseVersions"
          SET "creatorId" = ${e.from.creatorId},
              "creatorName" = ${e.from.creatorName}
          WHERE id = ${e.versionId} AND "creatorId" = ${e.to.creatorId}
        `;
        if (count === 1) restored += 1;
        else changedSince.push(e.versionId);
      }
    });
  }
  return { restored, changedSince };
}
