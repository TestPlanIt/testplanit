import Papa from "papaparse";
import { autoMapColumns } from "~/lib/utils/datasetMapping";
import {
  buildRowSchemaFromParameters,
  CSV_LABEL_TARGET,
  CSV_SKIP_TARGET,
  parseDatasetCell,
  type DatasetCellProblem,
  type ParameterShape,
} from "~/lib/schemas/datasetRowSchema";

export type CsvRow = Record<string, unknown>;

/** A cell that cannot be imported. `row` counts from 1, without the header. */
export interface CsvProblem {
  row: number;
  field: string;
  problem?: DatasetCellProblem;
  /** The server's own words, for a problem only the server found. */
  message?: string;
}

/** Reads CSV or tab-separated text whose first line holds the column names. */
export function parseCsvText(text: string): {
  headers: string[];
  rows: CsvRow[];
} {
  const { data, meta } = Papa.parse<CsvRow>(text, {
    header: true,
    skipEmptyLines: "greedy",
    transformHeader: (header) => header.trim(),
  });
  return {
    headers: (meta.fields ?? []).filter((header) => header !== ""),
    rows: data,
  };
}

/** Maps each CSV header to the parameter of the same name, ignoring case. */
export function autoMapCsvHeaders(
  headers: string[],
  parameters: { name: string }[]
): Record<string, string> {
  const mapping = autoMapColumns(headers, parameters);
  const label = headers.find(
    (header) =>
      header.toLowerCase() === "label" && mapping[header] === CSV_SKIP_TARGET
  );
  return label === undefined
    ? mapping
    : { ...mapping, [label]: CSV_LABEL_TARGET };
}

/** Every cell that the parameters do not accept. */
export function csvProblems(
  rows: CsvRow[],
  mapping: Record<string, string>,
  parameters: ParameterShape[]
): CsvProblem[] {
  const schema = buildRowSchemaFromParameters(parameters);
  const headerOf = new Map(
    Object.entries(mapping).map(([header, target]) => [target, header])
  );
  const problems: CsvProblem[] = [];
  rows.forEach((row, index) => {
    const cells = parameters.map((parameter) => {
      const header = headerOf.get(parameter.name);
      return {
        parameter,
        value: header === undefined ? undefined : row[header],
      };
    });
    const values = Object.fromEntries(
      cells.map(({ parameter, value }) => [parameter.name, value])
    );
    if (schema.safeParse(values).success) return;
    for (const { parameter, value } of cells) {
      const result = parseDatasetCell(parameter, value);
      if (!result.ok)
        problems.push({
          row: index + 1,
          field: `@${parameter.name}`,
          problem: result.problem,
        });
    }
  });
  return problems;
}

/** The problems listed in a refused import's response. */
export function csvProblemsFromResponse(body: unknown): CsvProblem[] {
  const errors = (body as { errors?: unknown } | null)?.errors;
  if (!Array.isArray(errors)) return [];
  return errors.flatMap((error: { rowIndex?: number; issues?: unknown }) =>
    (Array.isArray(error.issues) ? error.issues : []).map(
      (issue: { path?: unknown[]; message?: string }) => ({
        row: (error.rowIndex ?? 0) + 1,
        field: `@${String(issue.path?.[0] ?? "")}`,
        message: issue.message ?? "",
      })
    )
  );
}

/** A row read from CSV, with its values in the types of the parameters. */
export interface ImportedRow {
  label: string | null;
  valuesJson: Record<string, unknown>;
}

/** The rows of a CSV text that `csvProblems` found nothing wrong with. */
export function importedRows(
  rows: CsvRow[],
  mapping: Record<string, string>,
  parameters: ParameterShape[]
): ImportedRow[] {
  const targets = Object.entries(mapping);
  const labelHeader = targets.find(([, to]) => to === CSV_LABEL_TARGET)?.[0];
  const columns = targets.flatMap(([header, to]) => {
    const parameter = parameters.find((p) => p.name === to);
    return parameter ? [{ header, parameter }] : [];
  });
  return rows.map((row) => ({
    label:
      labelHeader === undefined
        ? null
        : String(row[labelHeader] ?? "").trim() || null,
    valuesJson: Object.fromEntries(
      columns.map(({ header, parameter }) => {
        const result = parseDatasetCell(parameter, row[header]);
        return [parameter.name, result.ok ? result.value : null];
      })
    ),
  }));
}
