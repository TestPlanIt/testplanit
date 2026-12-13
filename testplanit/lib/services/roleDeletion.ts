// lib/services/roleDeletion.ts
import type { TxClient } from "~/lib/zenstack";

/** Where a role is still assigned, by kind. */
export interface RoleAssignmentCounts {
  /** Users whose global role it is. */
  users: number;
  /** Per-project roles of users. */
  userProjectPermissions: number;
  /** Per-project roles of groups. */
  groupProjectPermissions: number;
  /** Projects whose default role it is. */
  projectDefaults: number;
  /** Open review requests assigned to it. */
  pendingReviewRequests: number;
}

export type DeleteRoleOutcome =
  | { status: "deleted"; moved: RoleAssignmentCounts }
  | { status: "not_found" }
  | { status: "is_default" }
  | { status: "replacement_required"; assignments: RoleAssignmentCounts }
  | { status: "invalid_replacement" };

export function isRoleAssigned(counts: RoleAssignmentCounts): boolean {
  return Object.values(counts).some((count) => count > 0);
}

export async function countRoleAssignments(
  client: TxClient,
  roleId: number
): Promise<RoleAssignmentCounts> {
  const [
    users,
    userProjectPermissions,
    groupProjectPermissions,
    projectDefaults,
    pendingReviewRequests,
  ] = await Promise.all([
    client.user.count({ where: { roleId } }),
    client.userProjectPermission.count({ where: { roleId } }),
    client.groupProjectPermission.count({ where: { roleId } }),
    client.projects.count({ where: { defaultRoleId: roleId } }),
    client.reviewRequest.count({
      where: { assigneeRoleId: roleId, status: "PENDING" },
    }),
  ]);
  return {
    users,
    userProjectPermissions,
    groupProjectPermissions,
    projectDefaults,
    pendingReviewRequests,
  };
}

/**
 * Soft-delete a role. Everything still assigned to it moves to the
 * replacement role first, so no assignment is left pointing at a deleted role.
 * A role that is assigned anywhere is not deleted without a replacement.
 *
 * Decided review requests keep the role they were assigned to.
 *
 * Run inside a transaction.
 */
export async function deleteRoleWithReassignment(
  tx: TxClient,
  roleId: number,
  replacementRoleId: number | null
): Promise<DeleteRoleOutcome> {
  const role = await tx.roles.findUnique({
    where: { id: roleId },
    select: { id: true, isDefault: true, isDeleted: true },
  });
  if (!role || role.isDeleted) return { status: "not_found" };
  if (role.isDefault) return { status: "is_default" };

  const assignments = await countRoleAssignments(tx, roleId);
  if (isRoleAssigned(assignments)) {
    if (replacementRoleId === null) {
      return { status: "replacement_required", assignments };
    }
    if (replacementRoleId === roleId) return { status: "invalid_replacement" };
    const replacement = await tx.roles.findUnique({
      where: { id: replacementRoleId },
      select: { isDeleted: true },
    });
    if (!replacement || replacement.isDeleted) {
      return { status: "invalid_replacement" };
    }

    await tx.user.updateMany({
      where: { roleId },
      data: { roleId: replacementRoleId },
    });
    await tx.userProjectPermission.updateMany({
      where: { roleId },
      data: { roleId: replacementRoleId },
    });
    await tx.groupProjectPermission.updateMany({
      where: { roleId },
      data: { roleId: replacementRoleId },
    });
    await tx.projects.updateMany({
      where: { defaultRoleId: roleId },
      data: { defaultRoleId: replacementRoleId },
    });
    await tx.reviewRequest.updateMany({
      where: { assigneeRoleId: roleId, status: "PENDING" },
      data: { assigneeRoleId: replacementRoleId },
    });
  }

  await tx.roles.update({
    where: { id: roleId },
    data: { isDeleted: true },
  });
  return { status: "deleted", moved: assignments };
}
