// lib/audit/neverAuditedColumns.ts
/**
 * Columns that never go into an audit entry. Some hold dataset values, a few
 * of them sensitive: the values an iteration ran with, and a parameter's
 * default value. A trigger cannot tell which of them are sensitive. The
 * others hold a credential: the token that confirms a new e-mail address,
 * and a share link's password hash.
 *
 * The trigger registry (scripts/trigger-registry.ts) keeps them out of new
 * change rows. The correlator drops them as well, for rows captured before
 * the triggers were updated; those rows cannot be edited, the change log is
 * append-only.
 */
export const NEVER_AUDITED_COLUMNS: Readonly<
  Record<string, readonly string[]>
> = {
  TestRunCaseIteration: ["valuesJson"],
  TestCaseParameter: ["defaultValue"],
  User: ["pendingEmailToken"],
  ShareLink: ["passwordHash"],
};

/** `changedCols` without the columns that are never audited for `table`. */
export function withoutNeverAuditedColumns<T extends Record<string, unknown>>(
  table: string,
  changedCols: T
): T {
  const dropped = NEVER_AUDITED_COLUMNS[table];
  if (!dropped || !dropped.some((column) => column in changedCols)) {
    return changedCols;
  }
  return Object.fromEntries(
    Object.entries(changedCols).filter(([column]) => !dropped.includes(column))
  ) as T;
}
