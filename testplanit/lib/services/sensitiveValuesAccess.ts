import type { DbClient } from "~/lib/zenstack";
import { resolveEffectiveProjectRoleId } from "~/lib/services/effectiveRole";
import type { SensitiveValuesArea } from "~/lib/services/parameterRedaction";

/** The reads the check makes. The base client and a plain client both fit. */
type SensitiveAccessReader = Pick<
  DbClient,
  | "user"
  | "userProjectPermission"
  | "groupProjectPermission"
  | "projects"
  | "rolePermission"
>;

/**
 * Whether a user may see sensitive values of an area in a project: a system
 * administrator, or a user whose role in that project carries Read Sensitive
 * on the area.
 *
 * The role is the one that applies to the user in the project (their own
 * setting there, then a group's, then the project default), not their global
 * role: a user can see sensitive values in one project and not in another.
 * Being a project administrator does not grant it.
 */
export async function userCanReadSensitiveInProject(params: {
  userId: string;
  projectId: number;
  area: SensitiveValuesArea;
  /** Defaults to the base client. A plugin passes its own plain client. */
  db?: SensitiveAccessReader;
}): Promise<boolean> {
  const { userId, projectId, area } = params;
  const db =
    params.db ?? ((await import("~/lib/db")).baseDb as SensitiveAccessReader);

  const user = await db.user.findUnique({
    where: { id: userId },
    select: { access: true, isActive: true, isDeleted: true },
  });
  if (!user || user.isDeleted || !user.isActive || user.access === "NONE") {
    return false;
  }
  if (user.access === "ADMIN") return true;

  const roleId = await resolveEffectiveProjectRoleId(userId, projectId, db);
  if (roleId === null) return false;
  const permission = await db.rolePermission.findUnique({
    where: { roleId_area: { roleId, area } },
    select: { canReadSensitive: true, role: { select: { isDeleted: true } } },
  });
  return (
    permission?.canReadSensitive === true && permission.role?.isDeleted !== true
  );
}
