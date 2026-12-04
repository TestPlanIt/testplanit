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

/**
 * Whether the user may read from a tracker over an integration's connection:
 * search its issues, list its users, sprints or fields. Those reads run on
 * credentials that are not the user's own, so they are for people who can
 * open a project that uses the integration. A system admin may use any.
 */
export async function userCanUseIntegration(
  user: { id: string },
  integrationId: number
): Promise<boolean> {
  const fullUser = await getUserWithRole(user.id);
  if (!fullUser || fullUser.access === "NONE") return false;
  if (fullUser.access === "ADMIN") return true;

  const authDb = await getAuthDb(fullUser);
  return opensProjectUsingIntegration(authDb, integrationId);
}

async function opensProjectUsingIntegration(
  authDb: Awaited<ReturnType<typeof getAuthDb>>,
  integrationId: number
): Promise<boolean> {
  const project = await authDb.projects.findFirst({
    where: {
      isDeleted: false,
      projectIntegrations: { some: { integrationId, isActive: true } },
    },
    select: { id: true },
  });
  return project !== null;
}

/**
 * Whether the user may read one issue live from its tracker, which is done
 * with the integration's stored credentials. Yes for an issue TestPlanIt
 * already holds and the Issue access rules let them read, and for anyone who
 * can open a project that uses the integration: they could find the same
 * issue there by searching. A system admin reads any.
 */
export async function userCanReadTrackerIssue(
  user: { id: string },
  integrationId: number,
  issueKey: string
): Promise<boolean> {
  const fullUser = await getUserWithRole(user.id);
  if (!fullUser || fullUser.access === "NONE") return false;
  if (fullUser.access === "ADMIN") return true;

  // Not filtered on `isDeleted`: an issue that was unlinked and linked again
  // keeps the flag while it is shown on the record it is linked to.
  const authDb = await getAuthDb(fullUser);
  const stored = await authDb.issue.findFirst({
    where: {
      integrationId,
      OR: [
        { name: issueKey },
        { externalId: issueKey },
        { externalKey: issueKey },
      ],
    },
    select: { id: true },
  });
  if (stored) return true;

  return opensProjectUsingIntegration(authDb, integrationId);
}
