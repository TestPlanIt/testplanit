import Papa from "papaparse";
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
  const taken = new Set<string>();
  const mapping: Record<string, string> = {};
  const claim = (header: string, name: string | undefined) => {
    if (!name || taken.has(name) || mapping[header]) return;
    mapping[header] = name;
    taken.add(name);
  };
  // An exact match comes first: names may differ in case only.
  for (const header of headers)
    claim(header, parameters.find((p) => p.name === header)?.name);
  for (const header of headers)
    claim(
      header,
      parameters.find(
        (p) =>
          !taken.has(p.name) && p.name.toLowerCase() === header.toLowerCase()
      )?.name
    );
  for (const header of headers)
    if (header.toLowerCase() === "label") claim(header, CSV_LABEL_TARGET);
  // In the order of the file.
  return Object.fromEntries(
    headers.map((header) => [header, mapping[header] ?? CSV_SKIP_TARGET])
  );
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
