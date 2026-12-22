import { z } from "zod/v4";

/**
 * Server-side Zod schemas for DataSet row mutations and CSV import row
 * validation. The `buildRowSchemaFromParameters` factory returns a Zod
 * schema that mirrors the parameter set — it's the runtime guard for
 * dataset row writes (auto-save grid edits + CSV import wizard commit).
 */

export const dataSetRowCreateSchema = z.object({
  dataSetId: z.number().int(),
  label: z.string().nullable(),
  rowIndex: z.number().int(),
  valuesJson: z.record(z.string(), z.unknown()),
});

export const csvImportRowSchema = z.object({
  label: z.string().nullable().optional(),
  values: z.record(z.string(), z.unknown()),
});

/** The most rows a dataset holds, as a run takes one iteration per row. */
export const MAX_DATASET_ROWS = 5000;

/** CSV columns are mapped to a parameter's name or to one of these. */
export const CSV_SKIP_TARGET = "__skip__";
export const CSV_LABEL_TARGET = "__label__";

export interface ParameterShape {
  name: string;
  type: "STRING" | "INTEGER" | "BOOLEAN" | "SELECT";
  required: boolean;
  /**
   * Inline allowed values for SELECT parameters — populated from the
   * parameter's `allowedValuesJson` column (already the parsed array).
   */
  allowedValuesJson?: unknown;
  /**
   * Resolved allowed values from the lookup dataset for SELECT parameters
   * with `lookupDataSetId`. The caller resolves the lookup dataset's rows
   * (cross-project filter applied) and passes the column values here.
   */
  lookupAllowedValues?: string[];
}

/** An empty cell of any type but STRING is no value, not a value of that type. */
const emptyToNull = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? null : value;

/** Cells of a CSV file and of a number input arrive as strings. */
const toNumber = (value: unknown) =>
  typeof value === "string" ? Number(value) : value;

function cellSchemaFor(p: ParameterShape): z.ZodType {
  switch (p.type) {
    case "STRING": {
      const base = p.required ? z.string().min(1) : z.string();
      return base;
    }
    case "INTEGER": {
      return z.preprocess(toNumber, z.number().int());
    }
    case "BOOLEAN": {
      // Accept literal booleans and the string forms 'true'/'false'
      // (CSV cells arrive as strings; checkbox toggles arrive as boolean).
      return z
        .union([
          z.boolean(),
          z.literal("true").transform(() => true),
          z.literal("false").transform(() => false),
          z.literal("True").transform(() => true),
          z.literal("False").transform(() => false),
          z.literal("TRUE").transform(() => true),
          z.literal("FALSE").transform(() => false),
        ])
        .pipe(z.boolean());
    }
    case "SELECT": {
      const allowed = inferAllowedValues(p);
      if (allowed.length === 0) {
        // No values resolvable — fall back to a string at minimum.
        return z.string();
      }
      const literals = allowed.map((v) => z.literal(v));
      // z.union requires at least 2 — for a single-allowed list, anchor
      // with z.literal directly.
      if (literals.length === 1) {
        return literals[0];
      }
      return z.union(
        literals as unknown as readonly [z.ZodType, z.ZodType, ...z.ZodType[]]
      );
    }
    default:
      return z.unknown();
  }
}

function inferAllowedValues(p: ParameterShape): string[] {
  if (
    Array.isArray(p.lookupAllowedValues) &&
    p.lookupAllowedValues.length > 0
  ) {
    return p.lookupAllowedValues.map(String);
  }
  if (Array.isArray(p.allowedValuesJson)) {
    return (p.allowedValuesJson as unknown[]).map(String);
  }
  return [];
}

/**
 * Builds a Zod object schema from a list of parameter shapes. Each
 * parameter contributes a key whose schema reflects its `type`. Optional
 * parameters wrap their cell schema in `.optional().nullable()`.
 *
 * Used by:
 *   - `import-csv/route.ts` — pre-flight validates every CSV row before
 *     any DB insert; partial failure rolls back the entire commit.
 *   - The dataset grid (Plan 02-04) for client-side per-cell coercion.
 */
export function buildRowSchemaFromParameters(
  parameters: ParameterShape[]
): z.ZodType {
  const shape: Record<string, z.ZodType> = {};
  for (const p of parameters) {
    const cell = cellSchemaFor(p);
    const accepted = p.required ? cell : cell.nullable().optional();
    shape[p.name] =
      p.type === "STRING" ? accepted : z.preprocess(emptyToNull, accepted);
  }
  return z.object(shape);
}

export type DatasetCellProblem = "required" | "integer" | "select" | "invalid";

/**
 * One cell's value in the type its parameter declares, or why it cannot be
 * stored. A cell without a value is stored as `null`.
 */
export function parseDatasetCell(
  parameter: ParameterShape,
  value: unknown
): { ok: true; value: unknown } | { ok: false; problem: DatasetCellProblem } {
  const schema = buildRowSchemaFromParameters([parameter]);
  const result = schema.safeParse({ [parameter.name]: value });
  if (result.success) {
    const parsed = (result.data as Record<string, unknown>)[parameter.name];
    return { ok: true, value: parsed ?? null };
  }
  const isEmpty = value === undefined || emptyToNull(value) === null;
  if (parameter.required && isEmpty) return { ok: false, problem: "required" };
  if (parameter.type === "INTEGER") return { ok: false, problem: "integer" };
  if (parameter.type === "SELECT") return { ok: false, problem: "select" };
  return { ok: false, problem: "invalid" };
}

/** The values a SELECT parameter takes; empty when none could be resolved. */
export function allowedValuesOf(p: ParameterShape): string[] {
  return inferAllowedValues(p);
}

/**
 * A row's values as they are stored: under the parameters' names, each in its
 * parameter's type. An empty cell is allowed, required or not, as the row can
 * still be filled in later. Names the first value that does not fit.
 */
export function cleanRowValues(
  parameters: ParameterShape[],
  values: Record<string, unknown>
):
  | { ok: true; values: Record<string, unknown> }
  | { ok: false; parameter: string; problem: DatasetCellProblem } {
  const byName = new Map(
    Object.entries(values).map(([name, value]) => [name.trim(), value])
  );
  const cleaned: Record<string, unknown> = {};
  for (const parameter of parameters) {
    if (!byName.has(parameter.name)) continue;
    const result = parseDatasetCell(
      { ...parameter, required: false },
      byName.get(parameter.name)
    );
    if (!result.ok)
      return { ok: false, parameter: parameter.name, problem: result.problem };
    cleaned[parameter.name] = result.value;
  }
  return { ok: true, values: cleaned };
}
