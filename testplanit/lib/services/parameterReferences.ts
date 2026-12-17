/**
 * Server-side helpers that scan and rewrite `parameterMention` references
 * across a test case's Tiptap step content and its attached DataSet rows.
 *
 * Used by the parameter mutation server endpoints (Phase 2 Plan 02-02):
 *   - GET  scan-references endpoint surfaces counts before destructive
 *     actions (rename, delete) so the user can see usage before confirming.
 *   - PATCH parameter rename invokes rewrite to atomically rewrite every
 *     reference in the same `$transaction` as the rename.
 *
 * Implementation notes:
 *   - `step.step` and `step.expectedResult` may be Json (object) OR a
 *     stringified JSON blob. We mirror the defensive parsing pattern from
 *     StepsForm.tsx:561 (mapDbJsonToTipTapContent).
 *   - DataSet rows store values keyed by parameter name. A "reference" is
 *     a key whose name matches the parameter being scanned/renamed.
 *   - Both helpers accept a transaction client (`tx`) so callers can scope
 *     them inside an outer `db.$transaction(...)`. Atomicity is the
 *     caller's responsibility.
 */

import type { JsonObject } from "@zenstackhq/orm";
import type { TxClient } from "~/lib/zenstack";

export interface ParameterReferences {
  stepCount: number;
  expectedCount: number;
  rowCount: number;
  steps: Array<{
    stepId: number;
    field: "step" | "expectedResult";
    nodeIndex: number;
  }>;
  rows: Array<{ rowId: number; key: string }>;
}

type TipTapNode = {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: TipTapNode[];
};

function parseTipTapJson(raw: unknown): TipTapNode | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") return parsed as TipTapNode;
      return null;
    } catch {
      return null;
    }
  }
  if (typeof raw === "object") return raw as TipTapNode;
  return null;
}

/**
 * Recursively walks a Tiptap document tree, invoking `visit` for each node
 * with its zero-based index among its parent's children. The root node has
 * index 0.
 */
function walkNodes(
  node: TipTapNode | null,
  visit: (n: TipTapNode, index: number) => void,
  index = 0
): void {
  if (!node) return;
  visit(node, index);
  const children = Array.isArray(node.content) ? node.content : [];
  for (let i = 0; i < children.length; i++) {
    walkNodes(children[i], visit, i);
  }
}

function isMatchingMention(node: TipTapNode, paramName: string): boolean {
  if (node.type !== "parameterMention") return false;
  const label = node.attrs?.label;
  return typeof label === "string" && label === paramName;
}

/**
 * Recursively rebuilds a Tiptap document, renaming every `parameterMention`
 * whose `attrs.label === oldName` to use `newName`. Returns a NEW object
 * graph; the input is not mutated. Returns `{ doc, changed }` where
 * `changed === true` iff at least one mention was rewritten.
 */
function renameInDoc(
  node: TipTapNode | null,
  oldName: string,
  newName: string
): { doc: TipTapNode | null; changed: boolean } {
  if (!node) return { doc: null, changed: false };
  let changed = false;
  let nextAttrs = node.attrs;
  if (
    node.type === "parameterMention" &&
    typeof node.attrs?.label === "string" &&
    node.attrs.label === oldName
  ) {
    nextAttrs = { ...node.attrs, id: newName, label: newName };
    changed = true;
  }
  let nextContent = node.content;
  if (Array.isArray(node.content)) {
    const rebuilt: TipTapNode[] = [];
    let childChanged = false;
    for (const child of node.content) {
      const result = renameInDoc(child, oldName, newName);
      childChanged = childChanged || result.changed;
      rebuilt.push(result.doc as TipTapNode);
    }
    if (childChanged) {
      nextContent = rebuilt;
      changed = true;
    }
  }
  if (!changed) return { doc: node, changed: false };
  return {
    doc: { ...node, attrs: nextAttrs, content: nextContent },
    changed: true,
  };
}

export async function scanParameterReferences(
  tx: TxClient,
  caseId: number,
  paramName: string
): Promise<ParameterReferences> {
  const steps = (await tx.steps.findMany({
    where: { testCaseId: caseId, isDeleted: false },
    select: { id: true, step: true, expectedResult: true },
  })) as Array<{ id: number; step: unknown; expectedResult: unknown }>;

  const stepHits: ParameterReferences["steps"] = [];
  let stepCount = 0;
  let expectedCount = 0;

  for (const s of steps) {
    const stepDoc = parseTipTapJson(s.step);
    walkNodes(stepDoc, (n, idx) => {
      if (isMatchingMention(n, paramName)) {
        stepCount += 1;
        stepHits.push({ stepId: s.id, field: "step", nodeIndex: idx });
      }
    });
    const expectedDoc = parseTipTapJson(s.expectedResult);
    walkNodes(expectedDoc, (n, idx) => {
      if (isMatchingMention(n, paramName)) {
        expectedCount += 1;
        stepHits.push({
          stepId: s.id,
          field: "expectedResult",
          nodeIndex: idx,
        });
      }
    });
  }

  const dataset = await tx.dataSet.findFirst({
    where: { ownerCaseId: caseId, isDeleted: false },
    include: {
      rows: {
        where: { isDeleted: false },
        select: { id: true, valuesJson: true },
      },
    },
  });

  const rowHits: ParameterReferences["rows"] = [];
  let rowCount = 0;
  if (dataset && Array.isArray(dataset.rows)) {
    for (const row of dataset.rows as Array<{
      id: number;
      valuesJson: unknown;
    }>) {
      const values = (row.valuesJson ?? {}) as JsonObject;
      if (
        values &&
        typeof values === "object" &&
        Object.prototype.hasOwnProperty.call(values, paramName)
      ) {
        rowCount += 1;
        rowHits.push({ rowId: row.id, key: paramName });
      }
    }
  }

  return {
    stepCount,
    expectedCount,
    rowCount,
    steps: stepHits,
    rows: rowHits,
  };
}

export async function rewriteParameterReferences(
  tx: TxClient,
  caseId: number,
  oldName: string,
  newName: string
): Promise<void> {
  if (oldName === newName) return;

  const steps = (await tx.steps.findMany({
    where: { testCaseId: caseId, isDeleted: false },
    select: { id: true, step: true, expectedResult: true },
  })) as Array<{ id: number; step: unknown; expectedResult: unknown }>;

  for (const s of steps) {
    const originalStepWasString = typeof s.step === "string";
    const originalExpectedWasString = typeof s.expectedResult === "string";
    const stepDoc = parseTipTapJson(s.step);
    const expectedDoc = parseTipTapJson(s.expectedResult);
    const stepRename = renameInDoc(stepDoc, oldName, newName);
    const expectedRename = renameInDoc(expectedDoc, oldName, newName);
    if (!stepRename.changed && !expectedRename.changed) continue;

    const data: Record<string, unknown> = {};
    if (stepRename.changed) {
      data.step = originalStepWasString
        ? JSON.stringify(stepRename.doc)
        : stepRename.doc;
    }
    if (expectedRename.changed) {
      data.expectedResult = originalExpectedWasString
        ? JSON.stringify(expectedRename.doc)
        : expectedRename.doc;
    }
    await tx.steps.update({ where: { id: s.id }, data });
  }

  // A run shows the steps as they are now, with the values it was made with.
  await tx.$executeRaw`
    UPDATE "TestRunCaseIteration" AS it
       SET "valuesJson" = (it."valuesJson" - ${oldName}::text)
             || jsonb_build_object(${newName}::text, it."valuesJson" -> ${oldName}::text)
      FROM "TestRunCases" AS trc
     WHERE trc.id = it."testRunCaseId"
       AND trc."repositoryCaseId" = ${caseId}
       AND jsonb_exists(it."valuesJson", ${oldName}::text)
  `;
  await tx.$executeRaw`
    UPDATE "TestRunCaseDataSetSnapshot" AS s
       SET "parametersJson" = (
             SELECT COALESCE(jsonb_agg(
                      CASE WHEN p.value ->> 'name' = ${oldName}::text
                           THEN jsonb_set(p.value, '{name}', to_jsonb(${newName}::text))
                           ELSE p.value END
                      ORDER BY p.place), '[]'::jsonb)
               FROM jsonb_array_elements(s."parametersJson")
                    WITH ORDINALITY AS p(value, place)),
           "rowsJson" = (
             SELECT COALESCE(jsonb_agg(
                      CASE WHEN jsonb_exists(r.value -> 'valuesJson', ${oldName}::text)
                           THEN jsonb_set(r.value, '{valuesJson}',
                                  ((r.value -> 'valuesJson') - ${oldName}::text)
                                  || jsonb_build_object(${newName}::text,
                                       r.value -> 'valuesJson' -> ${oldName}::text))
                           ELSE r.value END
                      ORDER BY r.place), '[]'::jsonb)
               FROM jsonb_array_elements(s."rowsJson")
                    WITH ORDINALITY AS r(value, place))
      FROM "TestRunCases" AS trc
     WHERE trc.id = s."testRunCaseId"
       AND trc."repositoryCaseId" = ${caseId}
       AND jsonb_typeof(s."parametersJson") = 'array'
       AND jsonb_typeof(s."rowsJson") = 'array'
       AND EXISTS (
             SELECT 1 FROM jsonb_array_elements(s."parametersJson") AS p
              WHERE p ->> 'name' = ${oldName}::text)
  `;

  // The columns of an assigned shared dataset are mapped to parameter names.
  await tx.$executeRaw`
    UPDATE "CaseSharedDataSetAssignment"
       SET "mappingJson" = (
             SELECT jsonb_object_agg(
                      key,
                      CASE WHEN value = to_jsonb(${oldName}::text)
                           THEN to_jsonb(${newName}::text)
                           ELSE value END)
               FROM jsonb_each("mappingJson")),
           "updatedAt" = now()
     WHERE "caseId" = ${caseId}
       AND jsonb_typeof("mappingJson") = 'object'
       AND EXISTS (
             SELECT 1 FROM jsonb_each("mappingJson")
              WHERE value = to_jsonb(${oldName}::text))
  `;

  const dataset = await tx.dataSet.findFirst({
    where: { ownerCaseId: caseId, isDeleted: false },
    select: { id: true },
  });
  if (!dataset) return;

  // The rows are rewritten whole, so they are read with raw SQL: a read
  // through the caller's client masks sensitive values for a user without
  // the grant to read them, and the mask must never be written back.
  const rows = await tx.$queryRaw<Array<{ id: number; valuesJson: unknown }>>`
    SELECT id, "valuesJson"
      FROM "DataSetRow"
     WHERE "dataSetId" = ${dataset.id} AND "isDeleted" = false
  `;

  for (const row of rows) {
    const values = (row.valuesJson ?? {}) as JsonObject;
    if (
      !values ||
      typeof values !== "object" ||
      !Object.prototype.hasOwnProperty.call(values, oldName)
    ) {
      continue;
    }
    const next: JsonObject = { ...values };
    next[newName] = next[oldName];
    delete next[oldName];
    // Written with raw SQL too. Renaming a parameter is a change to the test
    // case, which the caller has already been allowed; the row keeps its
    // values, so the right to edit datasets is not asked for.
    await tx.$executeRaw`
      UPDATE "DataSetRow"
         SET "valuesJson" = ${JSON.stringify(next)}::jsonb
       WHERE id = ${row.id}
    `;
  }
}

/**
 * Drops `paramName` from the rows of the case's own dataset. Used when the
 * name passes to another parameter, which must not take over the old values.
 */
export async function removeParameterValues(
  tx: TxClient,
  caseId: number,
  paramName: string
): Promise<void> {
  await tx.$executeRaw`
    UPDATE "DataSetRow" AS r
       SET "valuesJson" = r."valuesJson" - ${paramName}::text
      FROM "DataSet" AS d
     WHERE d.id = r."dataSetId"
       AND d."ownerCaseId" = ${caseId}
       AND jsonb_exists(r."valuesJson", ${paramName}::text)
  `;
}
