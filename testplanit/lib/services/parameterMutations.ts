/**
 * Transactional helpers that wrap every TestCaseParameter mutation site
 * with the Phase 1 / Phase 2 invariants:
 *
 *   1. The CRUD on `tx.testCaseParameter` (NEVER hard delete — soft delete
 *      via `update({ data: { isDeleted: true } })`).
 *   2. `updateHasParameters(caseId, tx)` — Phase 1 carry-forward (the
 *      denormalized `RepositoryCases.hasParameters` flag must stay in sync).
 *   3. `RepositoryCases.currentVersion` increment.
 *   4. `createTestCaseVersionInTransaction` snapshot — PARAM-06: every
 *      schema change bumps the test-case version.
 *   5. For renames: `rewriteParameterReferences` rewrites every Tiptap step
 *      reference and every DataSet row key in the same transaction.
 *
 * Every helper accepts a transaction client (`tx`) so the caller controls
 * atomicity (open the `$transaction` at the route boundary).
 */

import type { JsonValue } from "@zenstackhq/orm";
import type { TxClient } from "~/lib/zenstack";
import { updateHasParameters } from "~/lib/services/parameterMaintenance";
import { createTestCaseVersionInTransaction } from "~/lib/services/testCaseVersionService";
import {
  removeParameterValues,
  rewriteParameterReferences,
} from "~/lib/services/parameterReferences";

// v3 rejects raw `null` for nullable Json columns on write. A `DbNull` sentinel
// would satisfy the Json validator, but the model-level @@validate treats it as
// "set" (DbNull is not `== null`), breaking the SELECT/lookup XOR rule. So OMIT
// null/undefined Json fields: the column then stores SQL NULL on create and the
// @@validate sees them as absent.
type WithoutNullJson<T> = Omit<T, "defaultValue" | "allowedValuesJson"> & {
  defaultValue?: JsonValue;
  allowedValuesJson?: JsonValue;
};

function omitNullJsonFields<T extends object>(d: T): WithoutNullJson<T> {
  const out = { ...d } as Record<string, unknown>;
  for (const k of ["defaultValue", "allowedValuesJson"]) {
    if (out[k] === null || out[k] === undefined) delete out[k];
  }
  return out as WithoutNullJson<T>;
}

/**
 * Empties the Json columns that `data` sets to null, which the typed write has
 * to leave out. Runs after that write, as that is what checks the caller's
 * right to change the parameter.
 */
async function clearNullJsonFields(
  tx: TxClient,
  parameterId: number,
  data: { defaultValue?: unknown; allowedValuesJson?: unknown }
): Promise<void> {
  if (data.defaultValue === null) {
    await tx.$executeRaw`
      UPDATE "TestCaseParameter" SET "defaultValue" = NULL WHERE id = ${parameterId}
    `;
  }
  if (data.allowedValuesJson === null) {
    await tx.$executeRaw`
      UPDATE "TestCaseParameter" SET "allowedValuesJson" = NULL WHERE id = ${parameterId}
    `;
  }
}

/** Another parameter of the test case already has the name. */
export class ParameterNameInUseError extends Error {
  constructor(readonly parameterName: string) {
    super(`A parameter named "${parameterName}" already exists`);
  }
}

/**
 * The parameter of the case that holds `name`, deleted ones included: the
 * unique index on (testCaseId, name) covers them too.
 */
async function parameterHoldingName(
  tx: TxClient,
  caseId: number,
  name: string
): Promise<{ id: number; isDeleted: boolean } | null> {
  return tx.testCaseParameter.findFirst({
    where: { testCaseId: caseId, name },
    select: { id: true, isDeleted: true },
  });
}

export interface ParameterMutationSession {
  id: string;
  name?: string | null;
  email?: string | null;
}

export interface ParameterCreateData {
  testCaseId: number;
  name: string;
  description?: string | null;
  type: "STRING" | "INTEGER" | "BOOLEAN" | "SELECT";
  defaultValue?: JsonValue | null;
  order?: number;
  required?: boolean;
  sensitive?: boolean;
  allowedValuesJson?: JsonValue | null;
  lookupDataSetId?: number | null;
}

export interface ParameterUpdateData {
  name?: string;
  description?: string | null;
  type?: "STRING" | "INTEGER" | "BOOLEAN" | "SELECT";
  defaultValue?: JsonValue | null;
  order?: number;
  required?: boolean;
  sensitive?: boolean;
  allowedValuesJson?: JsonValue | null;
  lookupDataSetId?: number | null;
}

function creatorMeta(session: ParameterMutationSession) {
  return {
    creatorId: session.id,
    creatorName: session.name ?? session.email ?? "",
  };
}

async function bumpVersionAndSnapshot(
  tx: TxClient,
  caseId: number,
  session: ParameterMutationSession
) {
  await tx.repositoryCases.update({
    where: { id: caseId },
    data: { currentVersion: { increment: 1 } },
  });
  // copyFieldValues: the case's custom field values are untouched by a
  // parameter edit, but the snapshot still has to carry them — a version
  // without CaseFieldVersionValues renders in the history UI as though every
  // custom field had been cleared at that version.
  await createTestCaseVersionInTransaction(tx, caseId, {
    ...creatorMeta(session),
    copyFieldValues: true,
  });
}

export async function createParameterInTransaction(
  tx: TxClient,
  caseId: number,
  data: ParameterCreateData,
  session: ParameterMutationSession
): Promise<unknown> {
  const clean = omitNullJsonFields(data);
  const holder = await parameterHoldingName(tx, caseId, data.name);
  if (holder && !holder.isDeleted) throw new ParameterNameInUseError(data.name);

  let created: unknown;
  if (holder) {
    // The deleted parameter's row is used again, as its name is still taken.
    // It becomes the new parameter: none of the old settings or values stay.
    const { testCaseId: _testCaseId, name: _name, ...rest } = clean;
    await tx.testCaseParameter.update({
      where: { id: holder.id },
      data: {
        description: null,
        lookupDataSetId: null,
        required: false,
        sensitive: false,
        ...rest,
        isDeleted: false,
      },
    });
    await clearNullJsonFields(tx, holder.id, {
      defaultValue: data.defaultValue ?? null,
      allowedValuesJson: data.allowedValuesJson ?? null,
    });
    await removeParameterValues(tx, caseId, data.name);
    created = await tx.testCaseParameter.findUnique({
      where: { id: holder.id },
    });
  } else {
    created = await tx.testCaseParameter.create({ data: clean });
  }
  await updateHasParameters(caseId, tx);
  await bumpVersionAndSnapshot(tx, caseId, session);
  return created;
}

export async function updateParameterInTransaction(
  tx: TxClient,
  caseId: number,
  paramId: number,
  data: ParameterUpdateData,
  session: ParameterMutationSession
): Promise<unknown> {
  const existing = await tx.testCaseParameter.findFirst({
    where: { id: paramId, testCaseId: caseId, isDeleted: false },
  });
  if (!existing) {
    throw new Error(`Parameter ${paramId} not found on case ${caseId}`);
  }

  const renaming =
    typeof data.name === "string" &&
    data.name.length > 0 &&
    data.name !== existing.name;

  if (renaming) {
    const holder = await parameterHoldingName(tx, caseId, data.name!);
    if (holder && !holder.isDeleted) {
      throw new ParameterNameInUseError(data.name!);
    }
    if (holder) {
      // A deleted parameter gives up the name, and the values it left behind.
      await tx.testCaseParameter.update({
        where: { id: holder.id },
        data: { name: `${data.name} (deleted ${holder.id})` },
      });
      await removeParameterValues(tx, caseId, data.name!);
    }
    await rewriteParameterReferences(tx, caseId, existing.name, data.name!);
  }

  await tx.testCaseParameter.update({
    where: { id: paramId },
    data: omitNullJsonFields(data),
  });
  await clearNullJsonFields(tx, paramId, data);
  const updated = await tx.testCaseParameter.findUnique({
    where: { id: paramId },
  });
  await updateHasParameters(caseId, tx);
  await bumpVersionAndSnapshot(tx, caseId, session);
  return updated;
}

/** The parameters sent for reordering are not the case's live ones. */
export class UnknownParametersError extends Error {}

/** Puts the case's parameters in the given order, as one new version. */
export async function reorderParametersInTransaction(
  tx: TxClient,
  caseId: number,
  orderedIds: number[],
  session: ParameterMutationSession
): Promise<void> {
  const live = await tx.testCaseParameter.findMany({
    where: { testCaseId: caseId, isDeleted: false },
    select: { id: true, order: true },
  });
  const current = new Map(live.map((p) => [p.id, p.order]));
  if (
    orderedIds.length !== live.length ||
    new Set(orderedIds).size !== orderedIds.length ||
    !orderedIds.every((id) => current.has(id))
  ) {
    throw new UnknownParametersError();
  }
  const moved = orderedIds
    .map((id, order) => ({ id, order }))
    .filter(({ id, order }) => current.get(id) !== order);
  if (moved.length === 0) return;
  for (const { id, order } of moved) {
    await tx.testCaseParameter.update({ where: { id }, data: { order } });
  }
  await bumpVersionAndSnapshot(tx, caseId, session);
}

export async function softDeleteParameterInTransaction(
  tx: TxClient,
  caseId: number,
  paramId: number,
  session: ParameterMutationSession
): Promise<void> {
  await tx.testCaseParameter.update({
    where: { id: paramId },
    data: { isDeleted: true },
  });
  await updateHasParameters(caseId, tx);
  await bumpVersionAndSnapshot(tx, caseId, session);
}
