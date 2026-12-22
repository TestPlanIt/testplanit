import { resolveProjectScopes } from "~/lib/authContext";
import { baseDb } from "~/lib/db";

/**
 * Whether a user may create a tag: a system administrator, or a user with
 * Add/Edit on Tags (by their role, or as a project administrator) in at least
 * one project they can open. Tags are shared by every project, so the right
 * to create one is not tied to a single project.
 *
 * This is the answer the Tags access rule gives through `auth().mayCreateTags`.
 * Server code that creates tags on a client without access rules asks here.
 */
export async function userMayCreateTags(userId: string): Promise<boolean> {
  const user = await baseDb.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      access: true,
      roleId: true,
      isActive: true,
      isDeleted: true,
    },
  });
  if (!user || user.isDeleted || !user.isActive || user.access === "NONE") {
    return false;
  }
  if (user.access === "ADMIN") return true;
  const scopes = await resolveProjectScopes({
    id: user.id,
    access: user.access,
    roleId: user.roleId,
    role: null,
  });
  return scopes.createsTags;
}
