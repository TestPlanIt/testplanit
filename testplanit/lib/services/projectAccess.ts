import { getUserWithRole } from "~/lib/auth/utils";
import { baseDb } from "~/lib/db";
import {
  configuredExternalProject,
  configuredLinks,
  type ExternalProjectScope,
  type LinkedExternalProject,
  reachableExternalProject,
  scopeOfLinkedProjects,
} from "~/lib/integrations/externalProjectScope";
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
  // Callers pass ids from request bodies: anything but one project id, a
  // filter object included, is no project.
  if (typeof user?.id !== "string" || !Number.isInteger(projectId)) {
    return false;
  }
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

const EVERY_EXTERNAL_PROJECT: ExternalProjectScope = {
  unrestricted: true,
  refs: new Set(),
  defaultRef: null,
};

type AuthDb = Awaited<ReturnType<typeof getAuthDb>>;

/** The scope of a user who is not a system admin, by the access rules. */
async function linkedExternalProjects(
  authDb: AuthDb,
  integrationId: number
): Promise<ExternalProjectScope | null> {
  const projectIntegrations = await authDb.projectIntegration.findMany({
    where: { integrationId, isActive: true, project: { isDeleted: false } },
    orderBy: { createdAt: "asc" },
    select: {
      config: true,
      integrationProjects: {
        where: { isActive: true },
        select: { externalProjectId: true, externalProjectKey: true },
      },
    },
  });
  if (projectIntegrations.length === 0) return null;

  const links: LinkedExternalProject[] = [];
  let defaultRef: string | null = null;
  for (const projectIntegration of projectIntegrations) {
    defaultRef ??=
      configuredExternalProject(projectIntegration.config)[0] ?? null;
    links.push(...configuredLinks(projectIntegration.config));
    for (const linked of projectIntegration.integrationProjects) {
      links.push({
        id: linked.externalProjectId,
        key: linked.externalProjectKey,
      });
    }
  }
  return scopeOfLinkedProjects(links, defaultRef);
}

/**
 * The external projects a user may look up over an integration's connection,
 * or null when they may not use the integration at all. Lookups run on
 * credentials that are not the user's own, so they are for people who can
 * open a project that uses the integration, and they reach only the external
 * projects those projects link. A system admin may use any.
 */
export async function externalProjectScope(
  user: { id: string },
  integrationId: number
): Promise<ExternalProjectScope | null> {
  const fullUser = await getUserWithRole(user.id);
  if (!fullUser || fullUser.access === "NONE") return null;

  if (fullUser.access === "ADMIN") {
    const projectIntegration = await baseDb.projectIntegration.findFirst({
      where: { integrationId, isActive: true },
      select: { config: true },
    });
    return {
      ...EVERY_EXTERNAL_PROJECT,
      defaultRef:
        configuredExternalProject(projectIntegration?.config)[0] ?? null,
    };
  }

  return linkedExternalProjects(await getAuthDb(fullUser), integrationId);
}

/**
 * The external project a request names, by the names to ask the tracker for,
 * when a TestPlanIt project links it through an integration: an active link,
 * or the one its older configuration names. A request may name the external
 * project by key and by id; null unless every name it gives is a linked one.
 * A repository named without its owner comes back as the linked `owner/name`.
 */
export async function linkedExternalProjectNames(
  projectId: number,
  integrationId: number,
  externalProjects: string[]
): Promise<string[] | null> {
  const projectIntegration = await baseDb.projectIntegration.findFirst({
    where: { projectId, integrationId, isActive: true },
    select: {
      config: true,
      integrationProjects: {
        where: { isActive: true },
        select: { externalProjectId: true, externalProjectKey: true },
      },
    },
  });
  if (!projectIntegration || externalProjects.length === 0) return null;

  const scope = scopeOfLinkedProjects([
    ...configuredLinks(projectIntegration.config),
    ...projectIntegration.integrationProjects.map((linked) => ({
      id: linked.externalProjectId,
      key: linked.externalProjectKey,
    })),
  ]);
  const names: string[] = [];
  for (const externalProject of externalProjects) {
    const name = reachableExternalProject(scope, externalProject);
    if (name === null) return null;
    names.push(name);
  }
  return names;
}

/**
 * How far a user may read one issue live from its tracker, which is done
 * with the integration's stored credentials, or null when not at all.
 * Unrestricted for an issue TestPlanIt already holds and the Issue access
 * rules let them read, and for a system admin. Anyone else who can open a
 * project that uses the integration reads the issue only when it belongs to
 * an external project their projects link, which the caller checks on the
 * issue the tracker returns.
 */
export async function trackerIssueReadScope(
  user: { id: string },
  integrationId: number,
  issueKey: string
): Promise<ExternalProjectScope | null> {
  const fullUser = await getUserWithRole(user.id);
  if (!fullUser || fullUser.access === "NONE") return null;
  if (fullUser.access === "ADMIN") return EVERY_EXTERNAL_PROJECT;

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
  if (stored) return EVERY_EXTERNAL_PROJECT;

  return linkedExternalProjects(authDb, integrationId);
}
