import { comparableCaseValue } from "~/lib/restrictedFieldGuard";
import { defaultCaseFieldValue } from "~/lib/services/caseFieldValueCoercion";

/** A restricted field the author of a write may not set. */
export interface LockedCaseField {
  displayName: string;
  fieldType: string;
  /** What Add Case starts the field with, or `undefined` when it starts empty. */
  defaultValue: unknown;
}

/** The read this needs, on any client. */
type CaseFieldsReader = {
  caseFields: {
    findMany(args: {
      where: { id: { in: number[] }; isRestricted: true };
      select: Record<string, unknown>;
    }): Promise<
      Array<{
        id: number;
        displayName: string;
        defaultValue: string | null;
        isChecked: boolean | null;
        type: { type: string } | null;
        fieldOptions: Array<{
          fieldOption: { id: number; name: string; isDefault: boolean };
        }>;
      }>
    >;
  };
};

/**
 * The restricted fields among `fieldIds`, read from the database. A request
 * says which fields it writes and may describe them as it likes, so what is
 * restricted, and what each field starts with, is never taken from it.
 */
export async function loadLockedRestrictedCaseFields(
  reader: CaseFieldsReader,
  fieldIds: Iterable<number>
): Promise<Map<number, LockedCaseField>> {
  const ids = [...new Set(fieldIds)].filter((id) => Number.isInteger(id));
  if (ids.length === 0) return new Map();
  const fields = await reader.caseFields.findMany({
    where: { id: { in: ids }, isRestricted: true },
    select: {
      id: true,
      displayName: true,
      defaultValue: true,
      isChecked: true,
      type: { select: { type: true } },
      fieldOptions: {
        where: { fieldOption: { isEnabled: true, isDeleted: false } },
        select: {
          fieldOption: { select: { id: true, name: true, isDefault: true } },
        },
      },
    },
  });
  return new Map(
    fields.map((field) => {
      const fieldType = field.type?.type ?? "";
      return [
        field.id,
        {
          displayName: field.displayName,
          fieldType,
          defaultValue: defaultCaseFieldValue({
            fieldName: field.displayName,
            fieldType,
            fieldOptions: field.fieldOptions.map((o) => o.fieldOption),
            isChecked: field.isChecked,
            defaultValue: field.defaultValue,
          }),
        },
      ];
    })
  );
}

/** Nothing chosen: no value, an unticked box, an empty list. */
const isBlank = (field: LockedCaseField, value: unknown) =>
  ["", "false", "[]"].includes(comparableCaseValue(field.fieldType, value));

/** Whether a value leaves a locked field as a new case would have it. */
export function leavesLockedFieldUnset(
  field: LockedCaseField,
  value: unknown
): boolean {
  return (
    isBlank(field, value) ||
    comparableCaseValue(field.fieldType, value) ===
      comparableCaseValue(field.fieldType, field.defaultValue)
  );
}

/**
 * Holds the field values of a new test case to what its author may set: a
 * locked field keeps its starting value, whatever the request carried.
 * `strict` refuses the write instead, for callers that report each field.
 *
 * `values` are the rows for CaseFieldValues, keyed by field id; `versionValues`
 * the ones for the version snapshot, keyed by the field's display name.
 */
export function applyLockedRestrictedCaseFields<
  V extends { fieldId: number; value: unknown },
  S extends { field: string; value: unknown },
>(
  locked: ReadonlyMap<number, LockedCaseField>,
  values: V[],
  versionValues: S[],
  strict: boolean
): { values: V[]; versionValues: S[] } {
  if (locked.size === 0) return { values, versionValues };
  const byName = new Map(
    [...locked.values()].map((field) => [field.displayName, field])
  );
  const held = <T extends { value: unknown }>(
    row: T,
    field: LockedCaseField | undefined
  ): T | null => {
    if (!field || leavesLockedFieldUnset(field, row.value)) return row;
    if (strict) {
      throw new Error(
        `Custom field '${field.displayName}' is restricted; you do not have permission to set it.`
      );
    }
    return field.defaultValue === undefined
      ? null
      : { ...row, value: field.defaultValue };
  };
  return {
    values: values
      .map((row) => held(row, locked.get(row.fieldId)))
      .filter((row): row is V => row !== null),
    versionValues: versionValues
      .map((row) => held(row, byName.get(row.field)))
      .filter((row): row is S => row !== null),
  };
}
