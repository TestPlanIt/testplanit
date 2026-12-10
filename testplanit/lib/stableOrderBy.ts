// lib/stableOrderBy.ts
/**
 * Append `id` as the last sort key, so rows that tie on the requested sort
 * always come back in the same sequence.
 *
 * Postgres may return tied rows in a different sequence for each LIMIT/OFFSET
 * window. Without a unique last key, a list read page by page repeats some rows
 * and never returns others. Most case sorts tie: `order` restarts in every
 * folder, and counts and risk scores are shared by many cases.
 */
export function withIdTiebreaker(orderBy: unknown): Record<string, unknown>[] {
  const terms = (
    Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []
  ) as Record<string, unknown>[];
  return terms.some((term) => "id" in term) ? terms : [...terms, { id: "asc" }];
}
