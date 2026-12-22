/**
 * Report metrics made from Number and Integer result fields.
 *
 * The other report metrics are a fixed list. Result fields are defined by
 * administrators, so their metrics are generated: one per field and figure,
 * with an id that names both (`resultField_12_avg`).
 *
 * Client-safe: no database or server imports.
 */

/** The figures a number result field offers, in the order they are listed. */
export const RESULT_FIELD_AGGREGATES = [
  "avg",
  "median",
  "p90",
  "min",
  "max",
  "count",
] as const;

export type ResultFieldAggregate = (typeof RESULT_FIELD_AGGREGATES)[number];

/** The field types whose values can be summarized as numbers. */
export const NUMERIC_RESULT_FIELD_TYPES = ["Number", "Integer"] as const;

const METRIC_ID_RE = /^resultField_([1-9]\d*)_(avg|median|p90|min|max|count)$/;

export function resultFieldMetricId(
  fieldId: number,
  aggregate: ResultFieldAggregate
): string {
  return `resultField_${fieldId}_${aggregate}`;
}

export function parseResultFieldMetricId(
  metricId: string | null | undefined
): { fieldId: number; aggregate: ResultFieldAggregate } | null {
  const match = metricId ? METRIC_ID_RE.exec(metricId) : null;
  if (!match) return null;
  return {
    fieldId: Number(match[1]),
    aggregate: match[2] as ResultFieldAggregate,
  };
}

export function isResultFieldMetricId(
  metricId: string | null | undefined
): boolean {
  return parseResultFieldMetricId(metricId) !== null;
}

/**
 * The English label a metric's values are keyed by in report rows. The
 * interface shows its own translated label. The figure comes first, so
 * column headers cut short still differ.
 */
export function resultFieldMetricLabel(
  fieldName: string,
  aggregate: ResultFieldAggregate
): string {
  switch (aggregate) {
    case "avg":
      return `Avg. ${fieldName}`;
    case "median":
      return `Median ${fieldName}`;
    case "p90":
      return `P90 ${fieldName}`;
    case "min":
      return `Min. ${fieldName}`;
    case "max":
      return `Max. ${fieldName}`;
    case "count":
      return `${fieldName} count`;
  }
}

/**
 * A stored result field value as a number, or null when it is not one.
 * Values are JSON and arrive both as numbers and as numeric strings
 * (`0.91` and `"0.91"`), depending on what recorded the result.
 */
export function parseResultFieldNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text === "") return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Keeps computed figures free of binary floating point noise. */
function tidy(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/**
 * The value below which `fraction` of the sorted values fall, interpolating
 * between the two nearest values (the method spreadsheets call
 * PERCENTILE.INC).
 */
function percentile(sorted: number[], fraction: number): number {
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

/**
 * One figure for a group's values. With no values the count is 0 and every
 * other figure is null: a group without a score has no average, not 0.
 */
export function summarizeResultFieldValues(
  values: number[],
  aggregate: ResultFieldAggregate
): number | null {
  if (aggregate === "count") return values.length;
  if (values.length === 0) return null;
  switch (aggregate) {
    case "avg":
      return tidy(values.reduce((sum, v) => sum + v, 0) / values.length);
    case "min":
      return values.reduce((min, v) => (v < min ? v : min), values[0]);
    case "max":
      return values.reduce((max, v) => (v > max ? v : max), values[0]);
    case "median":
      return tidy(
        percentile(
          [...values].sort((a, b) => a - b),
          0.5
        )
      );
    case "p90":
      return tidy(
        percentile(
          [...values].sort((a, b) => a - b),
          0.9
        )
      );
  }
}

/** A metric as the report interface holds it. */
interface MetricOption {
  value: string;
  label: string;
  apiLabel?: string;
  resultField?: { name: string } | null;
  figure?: string | null;
}

/**
 * Gives a result field's metric its translated label ("Avg. Judge
 * score"), keeping the English one as `apiLabel`, the key its values are
 * read by. Other metrics are returned as they are.
 *
 * `t` is the global translator.
 */
export function localizeResultFieldMetricOption<T extends MetricOption>(
  option: T,
  t: (key: any, values?: any) => string
): T {
  const parsed = parseResultFieldMetricId(option.value);
  if (!parsed || !option.resultField?.name) return option;
  return {
    ...option,
    label: t(`reports.resultFieldMetrics.${parsed.aggregate}`, {
      field: option.resultField.name,
    }),
    apiLabel: option.apiLabel ?? option.label,
  };
}
