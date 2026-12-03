"use server";

import { baseDb } from "~/lib/db";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { getServerAuthSession } from "~/server/auth";

const MAX_PAGE_SIZE = 100;

/** A whole number in [min, max], whatever the caller sent. */
function boundedInt(value: unknown, min: number, max: number): number {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n)) return min;
  return Math.min(Math.max(n, min), max);
}

/**
 * Search and paginate configurations that are actually used by the
 * Parameterized Test Iteration Matrix for `projectId`.
 *
 * Scoping mirrors `fetchConfigAxis` in `lib/matrix/matrixAggregation.ts`:
 * a configuration appears here if at least one TestRun in the project
 * contains a TestRunCase whose RepositoryCase has `hasParameters = true`.
 * Without this filter the combobox would list every Configuration in
 * the system — most of which produce empty filter results.
 *
 * The "(none)" sentinel column (configId 0) is added by the caller, not
 * here — DB rows always have a real configurationId.
 */
export async function searchProjectMatrixConfigurations(
  projectId: number,
  query: string,
  page: number,
  pageSize: number
): Promise<{
  results: Array<{ id: number; name: string }>;
  total: number;
}> {
  const empty = { results: [], total: 0 };
  const session = await getServerAuthSession();
  if (
    !session?.user?.id ||
    !Number.isInteger(projectId) ||
    !(await userHasProjectAccess(session.user, projectId))
  ) {
    return empty;
  }

  try {
    const trimmed = typeof query === "string" ? query.trim() : "";
    const nameFilter = trimmed.length > 0 ? trimmed.toLowerCase() : null;

    const whereSql = nameFilter ? `AND LOWER(c.name) LIKE $2` : "";
    const params: Array<string | number> = [projectId];
    if (nameFilter) params.push(`%${nameFilter}%`);

    // Count distinct configurations matching the scope.
    const totalRows = await baseDb.$queryRawUnsafe<Array<{ count: bigint }>>(
      `
      SELECT COUNT(DISTINCT c.id)::bigint AS count
      FROM "Configurations" c
      WHERE c."isDeleted" = false
        AND c.id IN (
          SELECT DISTINCT tr."configId"
          FROM "TestRuns" tr
          INNER JOIN "TestRunCases" trc ON trc."testRunId" = tr.id
          INNER JOIN "RepositoryCases" rc ON trc."repositoryCaseId" = rc.id
          WHERE tr."projectId" = $1
            AND tr."isDeleted" = false
            AND tr."configId" IS NOT NULL
            AND trc."isDeleted" = false
            AND rc."isDeleted" = false
            AND rc."hasParameters" = true
        )
        ${whereSql}
      `,
      ...params
    );
    const total = Number(totalRows[0]?.count ?? 0n);

    // Bound and pass as parameters: a server action takes whatever the
    // caller sends, so nothing from it is ever written into the SQL text.
    const limit = boundedInt(pageSize, 1, MAX_PAGE_SIZE);
    const offset = boundedInt(page, 0, 1_000_000) * limit;
    const limitParam = params.length + 1;
    const offsetParam = params.length + 2;
    const rows = await baseDb.$queryRawUnsafe<
      Array<{ id: number; name: string }>
    >(
      `
      SELECT c.id, c.name
      FROM "Configurations" c
      WHERE c."isDeleted" = false
        AND c.id IN (
          SELECT DISTINCT tr."configId"
          FROM "TestRuns" tr
          INNER JOIN "TestRunCases" trc ON trc."testRunId" = tr.id
          INNER JOIN "RepositoryCases" rc ON trc."repositoryCaseId" = rc.id
          WHERE tr."projectId" = $1
            AND tr."isDeleted" = false
            AND tr."configId" IS NOT NULL
            AND trc."isDeleted" = false
            AND rc."isDeleted" = false
            AND rc."hasParameters" = true
        )
        ${whereSql}
      ORDER BY LOWER(c.name) ASC
      LIMIT $${limitParam} OFFSET $${offsetParam}
      `,
      ...params,
      limit,
      offset
    );

    return { results: rows, total };
  } catch (error) {
    console.error("Error searching project matrix configurations:", error);
    return empty;
  }
}
