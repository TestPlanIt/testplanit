import { ApplicationArea } from "~/zenstack/models";

/**
 * The areas where Complete takes Add/Edit as well. Completing a run or a
 * session is a change to it, which the server allows only with Add/Edit, so
 * the role editor keeps the two switches together.
 */
const COMPLETE_NEEDS_ADD_EDIT: readonly ApplicationArea[] = [
  ApplicationArea.TestRuns,
  ApplicationArea.Sessions,
];

export type RolePermissionNotice = "addEditTurnedOn" | "completeTurnedOff";

/**
 * Sets one switch of the role editor. Turning Complete on turns Add/Edit on,
 * and turning Add/Edit off turns Complete off. Returns the notice to show
 * when a second switch moved with the user's, or null.
 */
export function setRolePermission(params: {
  area: ApplicationArea;
  field: string;
  checked: boolean;
  getValues: (name: any) => unknown;
  setValue: (
    name: any,
    value: boolean,
    options?: { shouldDirty?: boolean }
  ) => void;
}): RolePermissionNotice | null {
  const { area, field, checked, getValues, setValue } = params;
  setValue(`permissions.${area}.${field}`, checked, { shouldDirty: true });
  if (!COMPLETE_NEEDS_ADD_EDIT.includes(area)) return null;

  if (
    field === "canClose" &&
    checked &&
    !getValues(`permissions.${area}.canAddEdit`)
  ) {
    setValue(`permissions.${area}.canAddEdit`, true, { shouldDirty: true });
    return "addEditTurnedOn";
  }
  if (
    field === "canAddEdit" &&
    !checked &&
    getValues(`permissions.${area}.canClose`)
  ) {
    setValue(`permissions.${area}.canClose`, false, { shouldDirty: true });
    return "completeTurnedOff";
  }
  return null;
}
