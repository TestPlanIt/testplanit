import { isProjectAdminFor } from "~/lib/services/areaPermission";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { getServerAuthSession } from "~/server/auth";

/**
 * Server actions take whatever the caller sends, signed in or not, so each one
 * checks its caller itself. These answer the common cases.
 */

export interface ActionUser {
  id: string;
  access?: string | null;
}

/** The signed-in user, or null. */
export async function actionUser(): Promise<ActionUser | null> {
  const session = await getServerAuthSession();
  return session?.user?.id ? session.user : null;
}

/** The signed-in user when they can open `projectId`, else null. */
export async function actionUserInProject(
  projectId: unknown
): Promise<ActionUser | null> {
  if (typeof projectId !== "number" || !Number.isInteger(projectId)) {
    return null;
  }
  const user = await actionUser();
  if (!user) return null;
  return (await userHasProjectAccess(user, projectId)) ? user : null;
}

/** The signed-in user when they administer `projectId`, else null. */
export async function actionUserAdministering(
  projectId: unknown
): Promise<ActionUser | null> {
  if (typeof projectId !== "number" || !Number.isInteger(projectId)) {
    return null;
  }
  const user = await actionUser();
  if (!user) return null;
  if (user.access === "ADMIN") return user;
  return (await isProjectAdminFor(user.id, projectId)) ? user : null;
}
