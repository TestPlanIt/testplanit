/**
 * Exact totals for the groups of a multi-dimension report.
 *
 * Adding up a group's rows counts some records more than once: a test run
 * with results in two statuses is in both status rows, and a case with two
 * tags is in both tag rows. The grouping helpers therefore keep the records
 * behind each aggregated row here, and a group is counted again from its
 * distinct records. This runs after the report's value filters, so a total
 * covers exactly the rows shown.
 */

type AggregatedRow = Record<string, unknown>;

interface RowRecords {
  records: Iterable<unknown>;
  /** The metric value(s) of any set of these records. */
  total: (records: Iterable<any>) => Record<string, unknown>;
}

// Held beside the rows, not on them, so nothing reaches the response.
const recordsByRow = new WeakMap<object, RowRecords>();

export function keepRowRecords(
  row: object,
  records: Iterable<unknown>,
  total: RowRecords["total"]
): void {
  recordsByRow.set(row, { records, total });
}

/** Carries the records to a row derived from `from`, with its own metric. */
export function copyRowRecords(
  from: object,
  to: object,
  mapTotal: (total: Record<string, unknown>) => Record<string, unknown>
): void {
  const kept = recordsByRow.get(from);
  if (!kept) return;
  recordsByRow.set(to, {
    records: kept.records,
    total: (records) => mapTotal(kept.total(records)),
  });
}

/**
 * The metric's value over the rows' distinct records, or undefined when a row
 * has no kept records. Rows keep none when no record can be in two of them,
 * so their sum is already exact.
 */
export function distinctTotal(
  rows: AggregatedRow[],
  metricId: string
): number | undefined {
  const distinct = new Set<unknown>();
  let total: RowRecords["total"] | undefined;
  for (const row of rows) {
    const kept = recordsByRow.get(row);
    if (!kept) return undefined;
    for (const record of kept.records) distinct.add(record);
    total ??= kept.total;
  }
  const value = total?.(distinct)[metricId];
  return typeof value === "number" ? value : undefined;
}
