import type { ApplicationArea } from "~/zenstack/models";
import {
  areaPermissionsFrom,
  resolveEffectiveProjectAccess,
} from "~/lib/services/areaPermission";

/**
 * Does `user` have `canAddEdit` for `area` on `project`? The answer comes from
 * the ladder in lib/services/areaPermission.ts, the one `/api/get-user-permissions`
 * gives the UI, so a route that calls this refuses exactly what the screen hides.
 *
 * `_userAccess` is not used: the ladder reads the user's system access from the
 * database.
 *
 * Read-only; the caller is responsible for having authenticated the user.
 */
export async function userCanAddEditArea(
  userId: string,
  projectId: number,
  area: ApplicationArea,
  _userAccess?: string | null
): Promise<boolean> {
  return userCanAddEditAreas(userId, projectId, [area]);
}

/**
 * Does `user` have `canAddEdit` for EVERY area in `areas` on `project`?
 * One ladder walk for all of them.
 */
export async function userCanAddEditAreas(
  userId: string,
  projectId: number,
  areas: readonly ApplicationArea[],
  _userAccess?: string | null
): Promise<boolean> {
  if (areas.length === 0) return false;
  const resolution = await resolveEffectiveProjectAccess(userId, projectId);
  return areas.every(
    (area) => areaPermissionsFrom(resolution, area).canAddEdit
  );
}
