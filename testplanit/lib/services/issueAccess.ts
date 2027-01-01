import { resolveAreaAddEditProjectIds } from "~/lib/authContext";
import { baseDb } from "~/lib/db";
import { issueOfAnotherProjectWhere } from "~/lib/issues/projectMembershipWhere";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { ApplicationArea } from "~/zenstack/models";

/**
 * Whether the user may create issues in a project and attach or detach them
 * there: Add/Edit on Issues, by their effective role or as an administrator
 * of the project.
 */
export async function userMayEditIssues(
  userId: string,
  projectId: number
): Promise<boolean> {
  return userHasAreaPermission(
    userId,
    projectId,
    ApplicationArea.Issues,
    "canAddEdit"
  );
}

/**
 * Whether the user may attach these issues to something in the project, or
 * detach them from it. It takes Add/Edit on Issues, except that a
 * requirement's links follow the permission of what they are attached to.
 * The caller checks that permission.
 */
export async function userMayLinkIssues(
  userId: string,
  projectId: number,
  issueIds: readonly number[]
): Promise<boolean> {
  const ids = [...new Set(issueIds)];
  if (ids.length === 0) return true;
  if (await userMayEditIssues(userId, projectId)) return true;
  const requirements = await baseDb.issue.count({
    where: { id: { in: ids }, isRequirement: true },
  });
  return requirements === ids.length;
}

/** The ids among `issueIds` that cannot be attached to a record of the project. */
export async function issuesOfOtherProjects(
  projectId: number,
  issueIds: readonly number[]
): Promise<number[]> {
  const ids = [...new Set(issueIds)].filter((id) => Number.isInteger(id));
  if (ids.length === 0) return [];
  const rows = await baseDb.issue.findMany({
    where: { id: { in: ids }, ...issueOfAnotherProjectWhere(projectId) },
    select: { id: true },
  });
  return rows.map((row) => row.id);
}

/** What the issue link routes can attach an issue to, as they name it. */
export type IssueLinkEntityType =
  | "testCase"
  | "session"
  | "sessionResult"
  | "testRun"
  | "testRunResult"
  | "testRunStepResult";

/**
 * The project of what an issue link route is asked to attach an issue to, or
 * null when there is no such record.
 */
export async function projectOfIssueLinkEntity(
  entityType: string,
  entityId: number
): Promise<number | null> {
  if (!Number.isInteger(entityId)) return null;
  switch (entityType as IssueLinkEntityType) {
    case "testCase":
      return (
        (
          await baseDb.repositoryCases.findUnique({
            where: { id: entityId },
            select: { projectId: true },
          })
        )?.projectId ?? null
      );
    case "session":
      return (
        (
          await baseDb.sessions.findUnique({
            where: { id: entityId },
            select: { projectId: true },
          })
        )?.projectId ?? null
      );
    case "sessionResult":
      return (
        (
          await baseDb.sessionResults.findUnique({
            where: { id: entityId },
            select: { session: { select: { projectId: true } } },
          })
        )?.session.projectId ?? null
      );
    case "testRun":
      return (
        (
          await baseDb.testRuns.findUnique({
            where: { id: entityId },
            select: { projectId: true },
          })
        )?.projectId ?? null
      );
    case "testRunResult":
      return (
        (
          await baseDb.testRunResults.findUnique({
            where: { id: entityId },
            select: { testRun: { select: { projectId: true } } },
          })
        )?.testRun.projectId ?? null
      );
    case "testRunStepResult":
      return (
        (
          await baseDb.testRunStepResults.findUnique({
            where: { id: entityId },
            select: {
              testRunResult: {
                select: { testRun: { select: { projectId: true } } },
              },
            },
          })
        )?.testRunResult.testRun.projectId ?? null
      );
    default:
      return null;
  }
}

/**
 * The projects where the user may add and edit issues, for writeGatePlugin:
 * it decides on the rows a write changes, while the write holds its
 * connection, and cannot ask the permission ladder then.
 */
export async function resolveIssueProjects(
  userId: string
): Promise<ReadonlySet<number>> {
  const user = await baseDb.user.findUnique({
    where: { id: userId },
    select: { id: true, access: true, roleId: true },
  });
  if (!user) return new Set();
  const byArea = await resolveAreaAddEditProjectIds(user, [
    ApplicationArea.Issues,
  ]);
  return byArea.get(ApplicationArea.Issues) ?? new Set();
}
