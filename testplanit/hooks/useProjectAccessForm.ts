import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { useCallback } from "react";
import type {
  GroupProjectPermissionUpsertArgs,
  UserProjectPermissionUpsertArgs,
} from "~/zenstack/input";
import { ApplicationArea, ProjectAccessType } from "~/zenstack/models";
import { schema } from "~/zenstack/schema";

/**
 * One user's or group's access to a project as the editors hold it.
 * `accessType` is a ProjectAccessType or "PROJECT_DEFAULT" (no row of their
 * own); `roleId` is a role id as a string, or "NONE".
 */
export type ProjectAccessFormEntry = {
  accessType: string;
  roleId: string | null;
};

/** The part of a form the user and group access editors read and write. */
export type ProjectAccessFormData = {
  userPermissions?: Record<string, ProjectAccessFormEntry>;
  groupPermissions?: Record<string, ProjectAccessFormEntry>;
};

export type ProjectAccessFormState = {
  userPermissions: Record<string, ProjectAccessFormEntry>;
  groupPermissions: Record<string, ProjectAccessFormEntry>;
};

const PROJECT_DEFAULT = "PROJECT_DEFAULT";

/**
 * The editors' starting state: every assigned user and every group, each with
 * its own permission row or the project default.
 */
export function buildProjectAccessFormState({
  assignments,
  userPermissions,
  groupPermissions,
  groups,
}: {
  assignments: { userId: string }[];
  userPermissions: {
    userId: string;
    accessType: ProjectAccessType;
    roleId: number | null;
  }[];
  groupPermissions: {
    groupId: number;
    accessType: ProjectAccessType;
    roleId: number | null;
  }[];
  groups: { id: number }[];
}): ProjectAccessFormState {
  const userPermByUser = new Map(userPermissions.map((p) => [p.userId, p]));
  const users: Record<string, ProjectAccessFormEntry> = {};
  for (const assignment of assignments) {
    const perm = userPermByUser.get(assignment.userId);
    users[assignment.userId] = perm
      ? {
          accessType: perm.accessType,
          roleId: perm.roleId?.toString() ?? "NONE",
        }
      : { accessType: PROJECT_DEFAULT, roleId: "NONE" };
  }

  const groupPermByGroup = new Map(
    groupPermissions.map((p) => [p.groupId.toString(), p])
  );
  const groupEntries: Record<string, ProjectAccessFormEntry> = {};
  for (const group of groups) {
    const key = group.id.toString();
    const perm = groupPermByGroup.get(key);
    groupEntries[key] = perm
      ? {
          accessType: perm.accessType,
          roleId: perm.roleId?.toString() ?? "NONE",
        }
      : { accessType: PROJECT_DEFAULT, roleId: "NONE" };
  }

  return { userPermissions: users, groupPermissions: groupEntries };
}

/** What a viewer who is not a system admin may not do in the editors. */
export interface ProjectAccessEditRestrictions {
  /** Roles the viewer may not hand out. */
  restrictedRoleIds: ReadonlySet<number>;
  /** Users whose access the viewer may not add, change or remove. */
  lockedUserIds: ReadonlySet<string>;
  /** Users who may not be given their own global role. */
  noGlobalRoleUserIds: ReadonlySet<string>;
  /** Groups whose access the viewer may not change. */
  lockedGroupIds: ReadonlySet<string>;
  /** Groups that may not be given their members' own global roles. */
  noGlobalRoleGroupIds: ReadonlySet<string>;
}

/** The areas whose Add/Edit bit only a system admin hands out. */
const ADMIN_GRANTED_AREAS: readonly string[] = [
  ApplicationArea.Settings,
  ApplicationArea.ProjectAccessControl,
];

/**
 * Mirrors the write rules on ProjectAssignment, UserProjectPermission and
 * GroupProjectPermission for someone who is not a system admin, so the
 * editors do not offer what the server refuses:
 *
 * - no role that carries project administration or access control, a user's
 *   or a group member's own global role included;
 * - no change to a grant that carries one, or that came from a SCIM mapping;
 * - no adding or removing a system project admin.
 *
 * A system admin has no restrictions.
 */
export function computeProjectAccessEditRestrictions({
  isSystemAdmin,
  roles,
  users,
  groups,
  userPermissions,
  groupPermissions,
}: {
  isSystemAdmin: boolean;
  roles: {
    id: number;
    rolePermissions: { area: string; canAddEdit: boolean }[];
  }[];
  users: { id: string; access: string; roleId: number | null }[];
  groups: { id: number; assignedUsers: { userId: string }[] }[];
  userPermissions: {
    userId: string;
    accessType: ProjectAccessType;
    roleId: number | null;
  }[];
  groupPermissions: {
    groupId: number;
    accessType: ProjectAccessType;
    roleId: number | null;
    derivedFromMapping: boolean;
  }[];
}): ProjectAccessEditRestrictions {
  const restrictedRoleIds = new Set<number>();
  const lockedUserIds = new Set<string>();
  const noGlobalRoleUserIds = new Set<string>();
  const lockedGroupIds = new Set<string>();
  const noGlobalRoleGroupIds = new Set<string>();
  const restrictions = {
    restrictedRoleIds,
    lockedUserIds,
    noGlobalRoleUserIds,
    lockedGroupIds,
    noGlobalRoleGroupIds,
  };
  if (isSystemAdmin) return restrictions;

  for (const role of roles) {
    if (
      role.rolePermissions.some(
        (p) => p.canAddEdit && ADMIN_GRANTED_AREAS.includes(p.area)
      )
    ) {
      restrictedRoleIds.add(role.id);
    }
  }

  for (const user of users) {
    if (user.roleId !== null && restrictedRoleIds.has(user.roleId)) {
      noGlobalRoleUserIds.add(user.id);
    }
    if (user.access === "PROJECTADMIN") lockedUserIds.add(user.id);
  }
  for (const perm of userPermissions) {
    if (
      (perm.roleId !== null && restrictedRoleIds.has(perm.roleId)) ||
      (perm.accessType === ProjectAccessType.GLOBAL_ROLE &&
        noGlobalRoleUserIds.has(perm.userId))
    ) {
      lockedUserIds.add(perm.userId);
    }
  }

  for (const group of groups) {
    if (group.assignedUsers.some((m) => noGlobalRoleUserIds.has(m.userId))) {
      noGlobalRoleGroupIds.add(group.id.toString());
    }
  }
  for (const perm of groupPermissions) {
    const key = perm.groupId.toString();
    if (
      perm.derivedFromMapping ||
      (perm.roleId !== null && restrictedRoleIds.has(perm.roleId)) ||
      (perm.accessType === ProjectAccessType.GLOBAL_ROLE &&
        noGlobalRoleGroupIds.has(key))
    ) {
      lockedGroupIds.add(key);
    }
  }

  return restrictions;
}

function sameEntry(
  a: ProjectAccessFormEntry | undefined,
  b: ProjectAccessFormEntry
): boolean {
  return (
    a !== undefined &&
    a.accessType === b.accessType &&
    parseRoleId(a.roleId) === parseRoleId(b.roleId)
  );
}

function parseRoleId(roleId: string | null): number | null {
  return roleId === "NONE" || roleId === null ? null : parseInt(roleId, 10);
}

/**
 * Saves what the user and group access editors hold for one project: project
 * membership (ProjectAssignment), then each user's and each group's own
 * permission row. Compares against `initial` so only what changed is written.
 * Resolves to false when any write failed; the others are still attempted.
 */
export function useSaveProjectAccess(projectId: number) {
  const queries = useClientQueries(schema);
  const { mutateAsync: createAssignments } =
    queries.projectAssignment.useCreateMany();
  const { mutateAsync: deleteAssignments } =
    queries.projectAssignment.useDeleteMany();
  const { mutateAsync: upsertUserPermission } =
    queries.userProjectPermission.useUpsert();
  const { mutateAsync: deleteUserPermissions } =
    queries.userProjectPermission.useDeleteMany();
  const { mutateAsync: upsertGroupPermission } =
    queries.groupProjectPermission.useUpsert();
  const { mutateAsync: deleteGroupPermissions } =
    queries.groupProjectPermission.useDeleteMany();

  return useCallback(
    async ({
      initial,
      submitted,
      assignedUserIds,
    }: {
      initial: ProjectAccessFormState;
      submitted: ProjectAccessFormData;
      /** Users holding a ProjectAssignment before the edit. */
      assignedUserIds: string[];
    }): Promise<boolean> => {
      let failed = false;
      const submittedUsers = submitted.userPermissions ?? {};
      const submittedGroups = submitted.groupPermissions ?? {};

      // Membership.
      const initiallyAssigned = new Set(assignedUserIds);
      const assignmentsToCreate = Object.keys(submittedUsers)
        .filter((userId) => !initiallyAssigned.has(userId))
        .map((userId) => ({ userId, projectId }));
      const assignmentsToDelete = assignedUserIds
        .filter((userId) => !(userId in submittedUsers))
        .map((userId) => ({ userId, projectId }));

      if (assignmentsToCreate.length > 0) {
        try {
          await createAssignments({ data: assignmentsToCreate });
        } catch (err) {
          console.error("Failed to create project assignments:", err);
          failed = true;
        }
      }
      if (assignmentsToDelete.length > 0) {
        try {
          await deleteAssignments({ where: { OR: assignmentsToDelete } });
        } catch (err) {
          console.error("Failed to delete project assignments:", err);
          failed = true;
        }
      }

      // Each user's own permission row. Back to the project default, or
      // removed from the list, means the row goes.
      const userUpserts: UserProjectPermissionUpsertArgs[] = [];
      const userDeletes: { userId: string; projectId: number }[] = [];
      for (const [userId, entry] of Object.entries(submittedUsers)) {
        if (entry.accessType === PROJECT_DEFAULT) {
          const before = initial.userPermissions[userId];
          if (before && before.accessType !== PROJECT_DEFAULT) {
            userDeletes.push({ userId, projectId });
          }
          continue;
        }
        // Left as it was: nothing to write, and it may be a grant the
        // viewer is not allowed to touch.
        if (sameEntry(initial.userPermissions[userId], entry)) continue;
        const roleId = parseRoleId(entry.roleId);
        if (
          entry.accessType === ProjectAccessType.SPECIFIC_ROLE &&
          roleId === null
        ) {
          console.error(
            `Invalid state: SPECIFIC_ROLE requires a Role ID for user ${userId}`
          );
          continue;
        }
        const accessType = entry.accessType as ProjectAccessType;
        userUpserts.push({
          where: { userId_projectId: { userId, projectId } },
          create: { userId, projectId, accessType, roleId },
          update: { accessType, roleId },
        });
      }
      for (const [userId, before] of Object.entries(initial.userPermissions)) {
        if (
          before.accessType !== PROJECT_DEFAULT &&
          !(userId in submittedUsers)
        ) {
          userDeletes.push({ userId, projectId });
        }
      }

      if (userDeletes.length > 0) {
        try {
          await deleteUserPermissions({ where: { OR: userDeletes } });
        } catch (err) {
          console.error("Failed to delete user permissions:", err);
          failed = true;
        }
      }
      for (const upsert of userUpserts) {
        try {
          await upsertUserPermission(upsert);
        } catch (err) {
          console.error(
            `Failed to upsert permission for user ${upsert.where.userId_projectId!.userId}:`,
            err
          );
          failed = true;
        }
      }

      // Each group's own permission row, the same way.
      const groupUpserts: GroupProjectPermissionUpsertArgs[] = [];
      const groupDeletes: { groupId: number; projectId: number }[] = [];
      for (const [groupKey, entry] of Object.entries(submittedGroups)) {
        const groupId = parseInt(groupKey, 10);
        if (entry.accessType === PROJECT_DEFAULT) {
          const before = initial.groupPermissions[groupKey];
          if (before && before.accessType !== PROJECT_DEFAULT) {
            groupDeletes.push({ groupId, projectId });
          }
          continue;
        }
        if (sameEntry(initial.groupPermissions[groupKey], entry)) continue;
        const roleId = parseRoleId(entry.roleId);
        if (
          entry.accessType === ProjectAccessType.SPECIFIC_ROLE &&
          roleId === null
        ) {
          console.error(
            `Invalid state: SPECIFIC_ROLE requires a Role ID for group ${groupKey}`
          );
          continue;
        }
        const accessType = entry.accessType as ProjectAccessType;
        groupUpserts.push({
          where: { groupId_projectId: { groupId, projectId } },
          create: { groupId, projectId, accessType, roleId },
          update: { accessType, roleId },
        });
      }
      for (const [groupKey, before] of Object.entries(
        initial.groupPermissions
      )) {
        if (
          before.accessType !== PROJECT_DEFAULT &&
          !(groupKey in submittedGroups)
        ) {
          groupDeletes.push({ groupId: parseInt(groupKey, 10), projectId });
        }
      }

      if (groupDeletes.length > 0) {
        try {
          await deleteGroupPermissions({ where: { OR: groupDeletes } });
        } catch (err) {
          console.error("Failed to delete group permissions:", err);
          failed = true;
        }
      }
      for (const upsert of groupUpserts) {
        try {
          await upsertGroupPermission(upsert);
        } catch (err) {
          console.error(
            `Failed to upsert permission for group ${upsert.where.groupId_projectId!.groupId}:`,
            err
          );
          failed = true;
        }
      }

      return !failed;
    },
    [
      projectId,
      createAssignments,
      deleteAssignments,
      upsertUserPermission,
      deleteUserPermissions,
      upsertGroupPermission,
      deleteGroupPermissions,
    ]
  );
}
