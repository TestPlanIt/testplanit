import { MAX_DATASET_ROWS } from "~/lib/schemas/datasetRowSchema";
import type { TxClient } from "~/lib/zenstack";

/**
 * The first free position after a dataset's rows.
 *
 * `@@unique([dataSetId, rowIndex])` covers deleted rows too, so a position
 * once used stays taken. Positions therefore have gaps, and neither the number
 * of rows nor the highest position of the live ones says what is free.
 */
export async function nextRowIndex(
  tx: Pick<TxClient, "dataSetRow">,
  dataSetId: number
): Promise<number> {
  const last = await tx.dataSetRow.findFirst({
    where: { dataSetId },
    orderBy: { rowIndex: "desc" },
    select: { rowIndex: true },
  });
  return (last?.rowIndex ?? -1) + 1;
}

export class TooManyDatasetRowsError extends Error {
  constructor() {
    super(`A dataset cannot have more than ${MAX_DATASET_ROWS} rows.`);
  }
}

/** Refuses rows that would take a dataset over the most it can hold. */
export async function assertRowsFit(
  tx: Pick<TxClient, "dataSetRow">,
  dataSetId: number,
  added: number
): Promise<void> {
  const live = await tx.dataSetRow.count({
    where: { dataSetId, isDeleted: false },
  });
  if (live + added > MAX_DATASET_ROWS) throw new TooManyDatasetRowsError();
}

/** The rows sent for reordering are not all live rows of the dataset. */
export class UnknownDatasetRowsError extends Error {}

/**
 * Puts the given rows in the given order. They share out the positions they
 * already hold, so rows left out, such as those on another page, stay where
 * they are.
 */
export async function reorderRows(
  tx: TxClient,
  dataSetId: number,
  orderedIds: number[]
): Promise<void> {
  const rows = await tx.dataSetRow.findMany({
    where: { id: { in: orderedIds }, dataSetId, isDeleted: false },
    orderBy: { rowIndex: "asc" },
    select: { id: true, rowIndex: true },
  });
  if (
    rows.length !== orderedIds.length ||
    new Set(orderedIds).size !== orderedIds.length
  ) {
    throw new UnknownDatasetRowsError();
  }
  const current = new Map(rows.map((row) => [row.id, row.rowIndex]));
  const moves = orderedIds
    .map((id, place) => ({ id, rowIndex: rows[place].rowIndex }))
    .filter((move) => current.get(move.id) !== move.rowIndex);
  // Every position is taken until its row has moved, so the rows step aside to
  // positions nothing uses before they take their new ones.
  for (const [place, move] of moves.entries()) {
    await tx.dataSetRow.update({
      where: { id: move.id },
      data: { rowIndex: -(place + 1) },
    });
  }
  for (const move of moves) {
    await tx.dataSetRow.update({
      where: { id: move.id },
      data: { rowIndex: move.rowIndex },
    });
  }
}
