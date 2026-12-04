import { getUserWithRole } from "~/lib/auth/utils";
import { baseDb } from "~/lib/db";
import { getAuthDb } from "~/lib/zenstack";

/**
 * Whether a user can open a project. It asks the project access rules in
 * schema.zmodel, so the answer is the one the project list and every project
 * page get: the user's own role, group grants, the project default, project
 * admin authority, and a "No access" entry all count the same way.
 *
 * A system admin reaches every project that is not deleted. A user whose
 * system access is None, or who no longer exists, reaches none.
 */
export async function userHasProjectAccess(
  user: { id: string },
  projectId: number
): Promise<boolean> {
  const fullUser = await getUserWithRole(user.id);
  if (!fullUser || fullUser.access === "NONE") return false;

  if (fullUser.access === "ADMIN") {
    const project = await baseDb.projects.findFirst({
      where: { id: projectId, isDeleted: false },
      select: { id: true },
    });
    return project !== null;
  }

  const authDb = await getAuthDb(fullUser);
  const project = await authDb.projects.findFirst({
    where: { id: projectId, isDeleted: false },
    select: { id: true },
  });
  return project !== null;
}

/**
 * The ids among `issueIds` that the user may read, by the Issue access rules
 * in schema.zmodel. For callers that go on to read those issues with an
 * unrestricted client.
 */
export async function readableIssueIds(
  user: { id: string },
  issueIds: number[]
): Promise<number[]> {
  if (issueIds.length === 0) return [];
  const fullUser = await getUserWithRole(user.id);
  if (!fullUser || fullUser.access === "NONE") return [];

  const authDb = await getAuthDb(fullUser);
  const issues = await authDb.issue.findMany({
    where: { id: { in: issueIds } },
    select: { id: true },
  });
  return issues.map((issue) => issue.id);
}
