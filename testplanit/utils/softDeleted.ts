type SoftDeletable = { isDeleted: boolean };
type WithId = { id: number };

/** The rows that are not soft-deleted. */
export function liveOnly<T extends SoftDeletable>(
  rows: readonly T[] | null | undefined
): T[] {
  return (rows ?? []).filter((row) => !row.isDeleted);
}

/**
 * The `set` payload for a relation that a form edits as a live-only list.
 *
 * A relation `set` unlinks every row it does not list, so the rows the form
 * never showed (the soft-deleted ones) are listed again here. Trash finds a
 * deleted attachment through its parent, so an unlinked one cannot be
 * restored to it.
 */
export function setKeepingDeleted(
  formRows: readonly WithId[] | null | undefined,
  loadedRows: readonly (WithId & SoftDeletable)[] | null | undefined
): WithId[] {
  const ids = new Set<number>();
  for (const row of formRows ?? []) ids.add(row.id);
  for (const row of loadedRows ?? []) {
    if (row.isDeleted) ids.add(row.id);
  }
  return Array.from(ids, (id) => ({ id }));
}
