import { REDACTION_SENTINEL } from "~/lib/services/parameterRedaction";

/** What is needed of a lookup dataset to list the options it gives. */
export interface LookupDatasetShape {
  rows?: { valuesJson?: unknown }[];
  /** The latest version first; it declares the columns and their order. */
  versions?: { parametersJson?: unknown }[];
}

function columnsOf(dataset: LookupDatasetShape): string[] {
  const declared = dataset.versions?.[0]?.parametersJson;
  if (Array.isArray(declared) && declared.length > 0) {
    return (declared as { name?: unknown; order?: unknown }[])
      .filter((column) => typeof column?.name === "string")
      .map((column, index) => ({
        name: column.name as string,
        order: typeof column.order === "number" ? column.order : index,
      }))
      .sort((a, b) => a.order - b.order)
      .map((column) => column.name);
  }
  return Object.keys((dataset.rows?.[0]?.valuesJson ?? {}) as object);
}

/**
 * The column of a lookup dataset that gives a SELECT parameter its options:
 * the one named like the parameter when there is one, else the first.
 */
export function lookupColumn(
  parameterName: string,
  dataset: LookupDatasetShape | null | undefined
): string | undefined {
  if (!dataset) return undefined;
  const columns = columnsOf(dataset);
  return columns.includes(parameterName) ? parameterName : columns[0];
}

/** The values a lookup dataset offers a SELECT parameter. */
export function lookupOptions(
  parameterName: string,
  dataset: LookupDatasetShape | null | undefined
): string[] {
  const column = lookupColumn(parameterName, dataset);
  if (!dataset || column === undefined) return [];
  const options = new Set<string>();
  for (const row of dataset.rows ?? []) {
    const value = (row.valuesJson as Record<string, unknown> | null)?.[column];
    if (value === null || value === undefined) continue;
    const option = String(value);
    if (option !== "" && option !== REDACTION_SENTINEL) options.add(option);
  }
  return Array.from(options);
}
