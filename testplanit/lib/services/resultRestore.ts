import type { TxClient } from "~/lib/zenstack";

/** The answer for a result that cannot come back: see `resultsOfEarlierRows`. */
export const RESULT_OF_EARLIER_ROWS = {
  code: "RESULT_OF_EARLIER_ROWS",
  message:
    "This result was recorded on dataset rows that its test run no longer has. It cannot be restored.",
} as const;

/** The answer for an iteration that its run case no longer has a row for. */
export const ITERATION_OF_EARLIER_ROWS = {
  code: "ITERATION_OF_EARLIER_ROWS",
  message:
    "This iteration is of a dataset row that its test run no longer has. It cannot be restored.",
} as const;

/**
 * The results among these that were removed before their run case last took
 * other parameters, rows or values, or whose iteration the run case has left
 * out since. `deletedAt` is when a result was removed, for a caller that has
 * already restored the row; a result removed before removals were timed goes
 * by when it was recorded.
 */
export async function resultsOfEarlierRows(
  db: Pick<TxClient, "$queryRaw">,
  removed: Array<{ id: number; deletedAt?: unknown }>
): Promise<number[]> {
  if (removed.length === 0) return [];
  const rows = await db.$queryRaw<
    Array<{
      id: number;
      removedAt: Date | null;
      takenAt: Date;
      leftOut: boolean;
    }>
  >`
    SELECT r.id, COALESCE(r."deletedAt", r."executedAt") AS "removedAt",
           c."snapshotAt" AS "takenAt",
           (i."isDeleted" AND i."dataSetSnapshotId" IS NULL
              AND NOT i."ciExtended") AS "leftOut"
      FROM "TestRunResults" r
      JOIN "TestRunCaseIteration" i ON i.id = r."iterationId"
      JOIN "TestRunCaseDataSetSnapshot" c
        ON c."testRunCaseId" = r."testRunCaseId"
     WHERE r.id = ANY(${removed.map((result) => result.id)}::int[])`;
  const given = new Map(removed.map((result) => [result.id, result.deletedAt]));
  return rows
    .filter(({ id, removedAt: stored, takenAt, leftOut }) => {
      const removedAt = given.get(id) ?? stored;
      return (
        leftOut ||
        ((removedAt instanceof Date || typeof removedAt === "string") &&
          new Date(takenAt).getTime() > new Date(removedAt).getTime())
      );
    })
    .map(({ id }) => id);
}
