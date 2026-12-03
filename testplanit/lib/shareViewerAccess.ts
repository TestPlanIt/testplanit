import { userHasProjectAccess } from "~/lib/services/projectAccess";

/**
 * Whether a signed-in viewer reaches a share link's content as themselves: a
 * sign-in-only link lets them in, and a password-protected one skips the
 * password. A system admin always does. A saved report is its owner's. A
 * project share needs a viewer who can open the project; a share without a
 * project is a cross-project report, which needs a system admin.
 */
export async function viewerHasShareAccess(
  viewer: { id: string; access?: string | null },
  share: {
    entityType: string;
    createdById: string;
    projectId: number | null;
  }
): Promise<boolean> {
  if (viewer.access === "ADMIN") return true;
  if (share.entityType === "SAVED_REPORT") {
    return share.createdById === viewer.id;
  }
  if (share.projectId === null) return false;
  return userHasProjectAccess({ id: viewer.id }, share.projectId);
}
