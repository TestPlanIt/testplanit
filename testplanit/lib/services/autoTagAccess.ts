import { baseDb } from "~/lib/db";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { ApplicationArea } from "~/zenstack/models";

export type AutoTagEntityType = "repositoryCase" | "testRun" | "session";

/** Tagging an item edits it, so it needs Add/Edit on the item's own area. */
export const AUTO_TAG_AREA: Record<AutoTagEntityType, ApplicationArea> = {
  repositoryCase: ApplicationArea.TestCaseRepository,
  testRun: ApplicationArea.TestRuns,
  session: ApplicationArea.Sessions,
};

/** Project of each requested item that exists outside the trash. */
async function liveItemProjects(
  entityType: AutoTagEntityType,
  ids: number[]
): Promise<Map<number, number>> {
  const where = {
    id: { in: ids },
    isDeleted: false,
    project: { isDeleted: false },
  };
  const select = { id: true, projectId: true } as const;
  const rows =
    entityType === "repositoryCase"
      ? await baseDb.repositoryCases.findMany({ where, select })
      : entityType === "testRun"
        ? await baseDb.testRuns.findMany({ where, select })
        : await baseDb.sessions.findMany({ where, select });
  return new Map(rows.map((row) => [row.id, row.projectId]));
}

/**
 * Whether `userId` may tag every item: each exists outside the trash (and,
 * with `projectId`, belongs to that project), and the user has Add/Edit on
 * the item's area in its project.
 */
export async function checkAutoTagAccess(
  userId: string,
  items: Array<{ entityType: AutoTagEntityType; entityId: number }>,
  projectId?: number
): Promise<"ok" | "not_found" | "forbidden"> {
  const needed = new Map<
    string,
    { projectId: number; area: ApplicationArea }
  >();
  const types = [...new Set(items.map((item) => item.entityType))];
  for (const entityType of types) {
    const ids = [
      ...new Set(
        items
          .filter((item) => item.entityType === entityType)
          .map((item) => item.entityId)
      ),
    ];
    const projects = await liveItemProjects(entityType, ids);
    for (const id of ids) {
      const itemProjectId = projects.get(id);
      if (
        itemProjectId === undefined ||
        (projectId !== undefined && itemProjectId !== projectId)
      ) {
        return "not_found";
      }
      const area = AUTO_TAG_AREA[entityType];
      needed.set(`${itemProjectId}:${area}`, {
        projectId: itemProjectId,
        area,
      });
    }
  }
  for (const { projectId: itemProjectId, area } of needed.values()) {
    if (
      !(await userHasAreaPermission(userId, itemProjectId, area, "canAddEdit"))
    ) {
      return "forbidden";
    }
  }
  return "ok";
}
