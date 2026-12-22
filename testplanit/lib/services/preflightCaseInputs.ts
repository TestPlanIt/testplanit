// lib/services/preflightCaseInputs.ts
//
// Reads what the iteration preflight needs to know about a set of cases: for
// each one, whether it is data-driven and how many rows its dataset has.
//
// A case's rows come from its own dataset when it has one. Otherwise they come
// from the shared dataset assigned to it: the pinned version's row count, or,
// when no version is pinned, the row count of that dataset's latest version.
// The latest versions are read once for all the cases together.
import type { PreflightCaseInput } from "~/lib/services/iterationCardinality";

/** The most case ids one preflight request may carry. */
export const MAX_PREFLIGHT_CASES = 50000;

interface PreflightCaseRow {
  id: number;
  name: string;
  hasParameters: boolean;
  ownedDataSets: Array<{ _count: { rows: number } }>;
  sharedDataSetAssignment: {
    sharedDataSetId: number;
    pinnedVersionId: number | null;
    pinnedVersion: { rowCount: number } | null;
    sharedDataSet: { id: number; version: number; isDeleted: boolean } | null;
  } | null;
}

interface PreflightDb {
  repositoryCases: { findMany(args: unknown): Promise<unknown> };
  dataSetVersion: { findMany(args: unknown): Promise<unknown> };
}

const ownerRowCount = (row: PreflightCaseRow) =>
  row.ownedDataSets[0]?._count.rows ?? 0;

/** The shared dataset whose latest version decides this case's row count. */
function followedDataSetId(row: PreflightCaseRow): number | null {
  if (ownerRowCount(row) > 0) return null;
  const assignment = row.sharedDataSetAssignment;
  if (!assignment || assignment.sharedDataSet?.isDeleted) return null;
  if (assignment.pinnedVersionId && assignment.pinnedVersion) return null;
  return assignment.sharedDataSetId || null;
}

/**
 * The preflight inputs for the cases of `projectId` among `caseIds` that the
 * client's user may read. Cases of another project, deleted cases and cases
 * the user cannot read are left out.
 */
export async function resolvePreflightCaseInputs(
  db: PreflightDb,
  { caseIds, projectId }: { caseIds: number[]; projectId: number }
): Promise<PreflightCaseInput[]> {
  if (caseIds.length === 0) return [];

  const rows = (await db.repositoryCases.findMany({
    where: { id: { in: caseIds }, projectId, isDeleted: false },
    select: {
      id: true,
      name: true,
      hasParameters: true,
      ownedDataSets: {
        where: { isDeleted: false },
        select: {
          _count: { select: { rows: { where: { isDeleted: false } } } },
        },
        take: 1,
      },
      sharedDataSetAssignment: {
        select: {
          sharedDataSetId: true,
          pinnedVersionId: true,
          pinnedVersion: { select: { rowCount: true } },
          sharedDataSet: {
            select: { id: true, version: true, isDeleted: true },
          },
        },
      },
    },
  })) as PreflightCaseRow[];

  const followedIds = new Set<number>();
  for (const row of rows) {
    const dataSetId = followedDataSetId(row);
    if (dataSetId !== null) followedIds.add(dataSetId);
  }

  const latest = new Map<number, { version: number; rowCount: number }>();
  if (followedIds.size > 0) {
    const versions = (await db.dataSetVersion.findMany({
      where: { dataSetId: { in: [...followedIds] } },
      select: { dataSetId: true, version: true, rowCount: true },
    })) as Array<{ dataSetId: number; version: number; rowCount: number }>;
    for (const version of versions) {
      const known = latest.get(version.dataSetId);
      if (!known || version.version > known.version) {
        latest.set(version.dataSetId, version);
      }
    }
  }

  return rows.map((row) => {
    const owned = ownerRowCount(row);
    let assignedRowCount = 0;
    if (owned === 0) {
      const assignment = row.sharedDataSetAssignment;
      if (assignment && !assignment.sharedDataSet?.isDeleted) {
        if (assignment.pinnedVersionId && assignment.pinnedVersion) {
          assignedRowCount = assignment.pinnedVersion.rowCount;
        } else if (assignment.sharedDataSetId) {
          assignedRowCount =
            latest.get(assignment.sharedDataSetId)?.rowCount ?? 0;
        }
      }
    }
    return {
      caseId: row.id,
      caseTitle: row.name,
      hasParameters: row.hasParameters,
      rowCount: owned,
      assignedRowCount,
    };
  });
}
