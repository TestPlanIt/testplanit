import type { TxClient } from "~/lib/zenstack";
import {
  parseDatasetCell,
  type DatasetCellProblem,
  type ParameterShape,
} from "~/lib/schemas/datasetRowSchema";
import type {
  SharedDatasetParameter,
  SharedDatasetRow,
} from "~/lib/schemas/sharedDatasetSaveSchema";
import { nextRowIndex } from "~/lib/services/datasetRows";
import { REDACTION_SENTINEL } from "~/lib/services/parameterRedaction";

/** Someone saved the dataset after the version this save was based on. */
export class DatasetChangedError extends Error {
  constructor(public readonly version: number | null) {
    super("This dataset was saved by someone else in the meantime.");
  }
}

const PROBLEM_TEXT: Record<DatasetCellProblem, string> = {
  required: "Value cannot be empty for required field.",
  integer: "Must be a whole number.",
  select: "Not one of the allowed values.",
  invalid: "Must be true or false.",
};

export interface RowErrors {
  rowIndex: number;
  issues: { path: string[]; message: string }[];
}

/**
 * The rows as they are stored: only values of declared columns, each in its
 * column's type. A value left by a deleted column would come back with the
 * next column of that name.
 */
export function cleanSharedRows(
  columns: SharedDatasetParameter[],
  rows: SharedDatasetRow[]
): { rows: SharedDatasetRow[]; errors: RowErrors[] } {
  const shapes: ParameterShape[] = columns.map((column) => ({
    name: column.name,
    type: column.type,
    required: column.required ?? false,
    allowedValuesJson: column.allowedValues,
  }));
  const errors: RowErrors[] = [];
  const cleaned = rows.map((row, rowIndex) => {
    const valuesJson: Record<string, unknown> = {};
    const issues: RowErrors["issues"] = [];
    for (const shape of shapes) {
      const value = row.valuesJson[shape.name];
      if (value === REDACTION_SENTINEL) {
        valuesJson[shape.name] = value;
        continue;
      }
      const result = parseDatasetCell(shape, value);
      if (!result.ok) {
        issues.push({
          path: [shape.name],
          message: PROBLEM_TEXT[result.problem],
        });
      } else if (value !== undefined) {
        valuesJson[shape.name] = result.value;
      }
    }
    if (issues.length > 0) errors.push({ rowIndex, issues });
    return { ...row, valuesJson };
  });
  return { rows: cleaned, errors };
}

/** STRING columns for the names used in the rows. */
export function columnsFromRows(
  rows: { valuesJson: unknown }[]
): SharedDatasetParameter[] {
  const names = new Set(
    rows.flatMap((row) => Object.keys((row.valuesJson ?? {}) as object))
  );
  return Array.from(names, (name, order) => ({
    name,
    type: "STRING" as const,
    order,
    required: false,
  }));
}

/**
 * Locks the dataset until the transaction ends and returns its newest
 * version. `baseVersion` is the version the caller edited: when another one
 * was saved since, the save is refused.
 */
export async function lockForSave(
  tx: TxClient,
  dataSetId: number,
  baseVersion: number | null | undefined
): Promise<number | null> {
  await tx.$queryRaw`SELECT id FROM "DataSet" WHERE id = ${dataSetId} FOR UPDATE`;
  const newest = await tx.dataSetVersion.aggregate({
    where: { dataSetId },
    _max: { version: true },
  });
  const current = newest._max.version ?? null;
  if (baseVersion !== undefined && baseVersion !== current) {
    throw new DatasetChangedError(current);
  }
  return current;
}

/**
 * Makes the dataset's live rows those of the saved version. A row that was
 * there before keeps its identity, and with it a lease a running test holds.
 */
export async function replaceLiveRows(
  tx: TxClient,
  dataSetId: number,
  rows: SharedDatasetRow[]
): Promise<void> {
  const live = await tx.$queryRaw<{ id: number; rowIndex: number }[]>`
    SELECT id, "rowIndex" FROM "DataSetRow"
     WHERE "dataSetId" = ${dataSetId} AND "isDeleted" = false
  `;
  const placeOf = new Map(live.map((row) => [row.id, row.rowIndex]));
  const kept = new Set<number>();
  // Rows may keep their places when they are still in order and every new one
  // comes after them.
  let inOrder = true;
  let lastPlace = -1;
  const placed = rows.map((row) => {
    const place =
      row.id !== undefined && !kept.has(row.id)
        ? placeOf.get(row.id)
        : undefined;
    if (place === undefined) {
      lastPlace = Number.POSITIVE_INFINITY;
      return { row, id: null };
    }
    kept.add(row.id!);
    if (place <= lastPlace) inOrder = false;
    if (lastPlace !== Number.POSITIVE_INFINITY) lastPlace = place;
    return { row, id: row.id! };
  });

  const next = await nextRowIndex(tx, dataSetId);
  const removed = live.filter((row) => !kept.has(row.id)).map((row) => row.id);
  if (removed.length > 0) {
    await tx.dataSetRow.updateMany({
      where: { id: { in: removed } },
      data: { isDeleted: true },
    });
  }

  const updates: object[] = [];
  const inserts: {
    dataSetId: number;
    rowIndex: number;
    label: string | null;
    valuesJson: never;
  }[] = [];
  placed.forEach(({ row, id }, index) => {
    const label = row.label ?? null;
    if (id === null) {
      inserts.push({
        dataSetId,
        rowIndex: next + index,
        label,
        valuesJson: row.valuesJson as never,
      });
    } else {
      updates.push({
        id,
        rowIndex: inOrder ? placeOf.get(id) : next + index,
        label,
        valuesJson: row.valuesJson,
      });
    }
  });
  if (updates.length > 0) {
    // The new places are all beyond those in use, so no two rows ever meet.
    await tx.$executeRaw`
      UPDATE "DataSetRow" AS r
         SET "rowIndex" = v."rowIndex",
             label = v.label,
             "valuesJson" = v."valuesJson"
        FROM jsonb_to_recordset(${JSON.stringify(updates)}::jsonb)
             AS v(id int, "rowIndex" int, label text, "valuesJson" jsonb)
       WHERE r.id = v.id
         AND r."dataSetId" = ${dataSetId}
         AND (r."rowIndex", r.label, r."valuesJson")
             IS DISTINCT FROM (v."rowIndex", v.label, v."valuesJson")
    `;
  }
  const BATCH = 500;
  for (let from = 0; from < inserts.length; from += BATCH) {
    await tx.dataSetRow.createMany({
      data: inserts.slice(from, from + BATCH),
    });
  }
}

/**
 * Renames columns in the mappings of the cases that follow the newest
 * version. A pinned version keeps its column names, and so does its mapping.
 */
export async function renameMappedColumns(
  tx: TxClient,
  dataSetId: number,
  renames: Map<string, string>
): Promise<void> {
  if (renames.size === 0) return;
  const assignments = await tx.$queryRaw<
    { id: number; mappingJson: Record<string, string> | null }[]
  >`
    SELECT id, "mappingJson" FROM "CaseSharedDataSetAssignment"
     WHERE "sharedDataSetId" = ${dataSetId} AND "pinnedVersionId" IS NULL
  `;
  for (const { id, mappingJson } of assignments) {
    const entries = Object.entries(mappingJson ?? {});
    if (!entries.some(([column]) => renames.has(column))) continue;
    const renamed = Object.fromEntries(
      entries.map(([column, target]) => [renames.get(column) ?? column, target])
    );
    await tx.$executeRaw`
      UPDATE "CaseSharedDataSetAssignment"
         SET "mappingJson" = ${JSON.stringify(renamed)}::jsonb,
             "updatedAt" = now()
       WHERE id = ${id}
    `;
  }
}
