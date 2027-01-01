/**
 * Effective project permissions — the single source of truth for
 * "may user U do P on area A in project X".
 *
 * The ladder below was previously written out inline in
 * `app/api/get-user-permissions/route.ts`, which is what the UI asks before
 * showing a gated action. Any server-side gate that wants to *match* the UI
 * therefore has to answer with the same ladder, and a second hand-written copy
 * would drift. Both now call in here instead.
 *
 * Precedence, highest first:
 *   0. A user whose system access is NONE has no project access, as every
 *      access rule in schema.zmodel says.
 *   1. System access. ADMIN passes everything unconditionally. PROJECTADMIN
 *      passes everything on projects they are assigned to, unless their own
 *      row denies them; elsewhere the steps below decide, as for any user.
 *   2. The user's own UserProjectPermission row:
 *      NO_ACCESS denies · GLOBAL_ROLE uses the user's global role ·
 *      SPECIFIC_ROLE uses the row's role · DEFAULT defers downward.
 *   3. Group grants for any group the user belongs to: a SPECIFIC_ROLE grant
 *      wins over a GLOBAL_ROLE grant (which carries the member's own global
 *      role onto the project); DEFAULT defers downward.
 *   4. The project default: NO_ACCESS denies · GLOBAL_ROLE uses the user's
 *      global role · SPECIFIC_ROLE uses the project's default role.
 *
 * One area stands apart: ProjectAccessControl. Only a system ADMIN or the
 * role resolved in steps 2 to 4 grants it; the project-admin authority of
 * step 1 and of the project's creator does not.
 *
 * A resolved role with no RolePermission row for the area grants nothing.
 */

import { ApplicationArea, ProjectAccessType } from "~/zenstack/models";
import { baseDb } from "~/lib/db";

export type AreaPermissionKey = "canAddEdit" | "canDelete" | "canClose";

export interface AreaPermissions {
  canAddEdit: boolean;
  canDelete: boolean;
  canClose: boolean;
}

export const NO_AREA_PERMISSIONS: AreaPermissions = {
  canAddEdit: false,
  canDelete: false,
  canClose: false,
};

export const ALL_AREA_PERMISSIONS: AreaPermissions = {
  canAddEdit: true,
  canDelete: true,
  canClose: true,
};

interface RoleWithPermissions {
  id: number;
  name: string;
  isDeleted?: boolean;
  rolePermissions: Array<
    { area: ApplicationArea } & Record<AreaPermissionKey, boolean>
  >;
}

/**
 * The resolved state of the ladder for one (user, project) pair, before it is
 * narrowed to a particular area. Callers that only need a yes/no should use
 * `userHasAreaPermission`; the route consumes the whole shape because it also
 * reports the role name and the deciding access type.
 */
export interface EffectiveProjectAccess {
  isSystemAdmin: boolean;
  isSystemProjectAdmin: boolean;
  /**
   * Project-admin authority on this project — the server-side twin of the
   * policies' `projectId in auth().adminProjectIds` (lib/authContext.ts).
   * True for a system ADMIN, the project's creator, a system PROJECTADMIN
   * assigned to the project, or an effective role carrying Settings
   * canAddEdit; the last three only when nothing denies the project.
   */
  isProjectAdmin: boolean;
  /** An explicit NO_ACCESS, from the user's own row or the project default. */
  accessDenied: boolean;
  effectiveRole: RoleWithPermissions | null;
  /** The user's own row's access type, when they have one. */
  userAccessType: ProjectAccessType | null;
  /** Set when a group grant decided the role, so the reported access type
   *  names the deciding path rather than the project default. */
  groupAccessType: ProjectAccessType | null;
  /**
   * The role of every SPECIFIC_ROLE group grant, when that rung decided.
   * `effectiveRole` is one of them. The ProjectAccessControl area asks all
   * of them, as `auth().accessControlProjectIds` does.
   */
  groupSpecificRoles?: RoleWithPermissions[];
  /** The project is soft-deleted. */
  projectDeleted?: boolean;
  projectDefaultAccessType: ProjectAccessType | null;
  /** False when the user or the project row does not exist. */
  resolved: boolean;
}

type AreaPermissionDb = Pick<
  typeof baseDb,
  | "user"
  | "projects"
  | "userProjectPermission"
  | "groupProjectPermission"
  | "projectAssignment"
>;

/** Permission bits a role carries on one area; absent row ⇒ nothing. */
export function permissionsForArea(
  role: RoleWithPermissions | null | undefined,
  area: ApplicationArea
): AreaPermissions {
  const perm = role?.rolePermissions.find((p) => p.area === area);
  if (!perm) return NO_AREA_PERMISSIONS;
  return {
    canAddEdit: perm.canAddEdit,
    canDelete: perm.canDelete,
    canClose: perm.canClose,
  };
}

/** The answer for a user or project that does not exist: nothing. */
const UNRESOLVED_ACCESS: EffectiveProjectAccess = {
  isSystemAdmin: false,
  isSystemProjectAdmin: false,
  isProjectAdmin: false,
  accessDenied: false,
  effectiveRole: null,
  userAccessType: null,
  groupAccessType: null,
  groupSpecificRoles: [],
  projectDeleted: false,
  projectDefaultAccessType: null,
  resolved: false,
};

/** Walks the precedence ladder documented at the top of this file. */
export async function resolveEffectiveProjectAccess(
  userId: string,
  projectId: number,
  db: AreaPermissionDb = baseDb
): Promise<EffectiveProjectAccess> {
  // The ids often come straight from a request: anything but one user id and
  // one project id, a filter object included, names nobody and nothing.
  if (typeof userId !== "string" || !Number.isInteger(projectId)) {
    return { ...UNRESOLVED_ACCESS };
  }

  const [user, project, userProjectPermission, assignment] = await Promise.all([
    db.user.findUnique({
      where: { id: userId },
      include: {
        role: { include: { rolePermissions: true } },
        groups: { select: { groupId: true } },
      },
    }),
    db.projects.findUnique({
      where: { id: projectId },
      include: { defaultRole: { include: { rolePermissions: true } } },
    }),
    db.userProjectPermission.findUnique({
      where: { userId_projectId: { userId, projectId } },
      include: { role: { include: { rolePermissions: true } } },
    }),
    db.projectAssignment.findUnique({
      where: { userId_projectId: { userId, projectId } },
      select: { userId: true },
    }),
  ]);

  if (!user || !project) {
    return { ...UNRESOLVED_ACCESS };
  }

  const access = (user as { access?: string }).access;

  // 0. No system access.
  if (access === "NONE") {
    return {
      isSystemAdmin: false,
      isSystemProjectAdmin: false,
      isProjectAdmin: false,
      accessDenied: true,
      effectiveRole: null,
      userAccessType: userProjectPermission?.accessType ?? null,
      groupAccessType: null,
      groupSpecificRoles: [],
      projectDeleted: project.isDeleted === true,
      projectDefaultAccessType: project.defaultAccessType,
      resolved: true,
    };
  }

  const isSystemAdmin = access === "ADMIN";
  const isSystemProjectAdmin = access === "PROJECTADMIN";

  let effectiveRole: RoleWithPermissions | null = null;
  let accessDenied = false;
  let groupAccessType: ProjectAccessType | null = null;
  let groupSpecificRoles: RoleWithPermissions[] = [];

  // 2. The user's own row.
  if (userProjectPermission) {
    switch (userProjectPermission.accessType) {
      case ProjectAccessType.NO_ACCESS:
        accessDenied = true;
        break;
      case ProjectAccessType.GLOBAL_ROLE:
        effectiveRole = (user.role as RoleWithPermissions | null) ?? null;
        break;
      case ProjectAccessType.SPECIFIC_ROLE:
        effectiveRole =
          (userProjectPermission.role as RoleWithPermissions | null) ?? null;
        break;
      case ProjectAccessType.DEFAULT:
        break;
    }
  }

  // 3. Group grants.
  if (!accessDenied && !effectiveRole && user.groups.length > 0) {
    const groupPermissions = await db.groupProjectPermission.findMany({
      where: {
        projectId,
        groupId: { in: user.groups.map((g) => g.groupId) },
        group: { isDeleted: false },
        accessType: { not: ProjectAccessType.DEFAULT },
      },
      include: { role: { include: { rolePermissions: true } } },
    });

    const specific = groupPermissions.find(
      (p) => p.accessType === ProjectAccessType.SPECIFIC_ROLE
    );
    const global = groupPermissions.find(
      (p) => p.accessType === ProjectAccessType.GLOBAL_ROLE
    );

    if (specific) {
      effectiveRole = (specific.role as RoleWithPermissions | null) ?? null;
      groupAccessType = ProjectAccessType.SPECIFIC_ROLE;
      groupSpecificRoles = groupPermissions
        .filter((p) => p.accessType === ProjectAccessType.SPECIFIC_ROLE)
        .map((p) => p.role as RoleWithPermissions | null)
        .filter((role): role is RoleWithPermissions => role !== null);
    } else if (global) {
      // A group granted GLOBAL_ROLE access carries the member's own global
      // role onto the project.
      effectiveRole = (user.role as RoleWithPermissions | null) ?? null;
      if (effectiveRole) groupAccessType = ProjectAccessType.GLOBAL_ROLE;
    }
  }

  // 4. Project default.
  if (!accessDenied && !effectiveRole) {
    switch (project.defaultAccessType) {
      case ProjectAccessType.NO_ACCESS:
        accessDenied = true;
        break;
      case ProjectAccessType.GLOBAL_ROLE:
        effectiveRole = (user.role as RoleWithPermissions | null) ?? null;
        break;
      case ProjectAccessType.SPECIFIC_ROLE:
        effectiveRole =
          (project.defaultRole as RoleWithPermissions | null) ?? null;
        break;
    }
  }

  // Mirrors the policies: the creator and assigned-PROJECTADMIN clauses are
  // outranked only by the user's own NO_ACCESS row (a project-wide NO_ACCESS
  // default does not deny them), while the Settings-bit path needs an
  // effective role, which any denial removes.
  const deniedByOwnRow =
    userProjectPermission?.accessType === ProjectAccessType.NO_ACCESS;
  const isCreator =
    (project as { createdBy?: string | null }).createdBy === userId;
  const isProjectAdmin =
    isSystemAdmin ||
    (!deniedByOwnRow &&
      (isCreator ||
        (isSystemProjectAdmin && assignment !== null) ||
        (!accessDenied &&
          permissionsForArea(effectiveRole, ApplicationArea.Settings)
            .canAddEdit)));

  return {
    isSystemAdmin,
    isSystemProjectAdmin,
    isProjectAdmin,
    accessDenied,
    effectiveRole,
    userAccessType: userProjectPermission?.accessType ?? null,
    groupAccessType,
    groupSpecificRoles,
    projectDeleted: project.isDeleted === true,
    projectDefaultAccessType: project.defaultAccessType,
    resolved: true,
  };
}

/** Narrows a resolved ladder to one area's permission bits. */
export function areaPermissionsFrom(
  resolution: EffectiveProjectAccess,
  area: ApplicationArea
): AreaPermissions {
  if (!resolution.resolved) return NO_AREA_PERMISSIONS;
  if (resolution.isSystemAdmin) return ALL_AREA_PERMISSIONS;
  // Managing who has access is granted by the role alone, the same way the
  // policies read `auth().accessControlProjectIds`: project-admin authority
  // does not carry it.
  if (area === ApplicationArea.ProjectAccessControl) {
    if (
      resolution.accessDenied ||
      resolution.projectDeleted ||
      !resolution.effectiveRole
    ) {
      return NO_AREA_PERMISSIONS;
    }
    // When group grants decided the role, any of them may carry the area;
    // a soft-deleted role carries nothing.
    const groupRoles = resolution.groupSpecificRoles ?? [];
    const roles =
      groupRoles.length > 0 ? groupRoles : [resolution.effectiveRole];
    const granted = roles.some(
      (role) => !role.isDeleted && permissionsForArea(role, area).canAddEdit
    );
    return granted
      ? { canAddEdit: true, canDelete: false, canClose: false }
      : NO_AREA_PERMISSIONS;
  }
  // Project admins hold every bit on every other area, the same way the
  // policies' adminProjectIds clause sits beside each area's own rule.
  if (resolution.isProjectAdmin) {
    return ALL_AREA_PERMISSIONS;
  }
  if (resolution.accessDenied || !resolution.effectiveRole) {
    return NO_AREA_PERMISSIONS;
  }
  return permissionsForArea(resolution.effectiveRole, area);
}

/** Whether the ladder grants the user project access at all. */
export function hasProjectAccess(resolution: EffectiveProjectAccess): boolean {
  if (!resolution.resolved) return false;
  return (
    resolution.isSystemAdmin ||
    resolution.isProjectAdmin ||
    (!resolution.accessDenied && resolution.effectiveRole !== null)
  );
}

/**
 * Whether the user administers the project. One ladder walk; see
 * `EffectiveProjectAccess.isProjectAdmin` for what qualifies.
 */
export async function isProjectAdminFor(
  userId: string,
  projectId: number,
  db: AreaPermissionDb = baseDb
): Promise<boolean> {
  const resolution = await resolveEffectiveProjectAccess(userId, projectId, db);
  return resolution.isProjectAdmin;
}

/**
 * Whether the user may see who has access to the project: its project admins,
 * and anyone who may change that access (the ProjectAccessControl area).
 */
export async function canViewProjectAccess(
  userId: string,
  projectId: number,
  db: AreaPermissionDb = baseDb
): Promise<boolean> {
  const resolution = await resolveEffectiveProjectAccess(userId, projectId, db);
  return (
    resolution.isProjectAdmin ||
    areaPermissionsFrom(resolution, ApplicationArea.ProjectAccessControl)
      .canAddEdit
  );
}

/**
 * The question most callers actually have. One ladder walk, then one bit.
 */
export async function userHasAreaPermission(
  userId: string,
  projectId: number,
  area: ApplicationArea,
  permission: AreaPermissionKey,
  db: AreaPermissionDb = baseDb
): Promise<boolean> {
  const resolution = await resolveEffectiveProjectAccess(userId, projectId, db);
  return areaPermissionsFrom(resolution, area)[permission];
}

/**
 * Every role carrying `permission` on `area`. The inverse direction, for
 * fanouts that need the set of users who could act rather than a yes/no about
 * one of them.
 */
export async function resolveEligibleRoleIds(
  area: ApplicationArea,
  permission: AreaPermissionKey,
  db: Pick<typeof baseDb, "rolePermission"> = baseDb
): Promise<Set<number>> {
  const rows = await db.rolePermission.findMany({
    where: { area, [permission]: true },
    select: { roleId: true },
  });
  return new Set(rows.map((r) => r.roleId));
}
