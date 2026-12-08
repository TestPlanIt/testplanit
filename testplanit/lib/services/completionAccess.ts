import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { ApplicationArea } from "~/zenstack/models";

const AREA_BY_MODEL: Record<string, ApplicationArea | undefined> = {
  testRuns: ApplicationArea.TestRuns,
  sessions: ApplicationArea.Sessions,
  milestones: ApplicationArea.Milestones,
};

const CREATE_OPERATIONS = ["create", "createMany", "createManyAndReturn"];
const UPDATE_OPERATIONS = ["update", "updateMany", "updateManyAndReturn"];

/** More projects than this in one write are left unanswered, which means no. */
const MAX_PROJECTS = 50;

type ProjectRowReader = {
  findMany(args: {
    where: unknown;
    select: { projectId: true };
    distinct: ["projectId"];
    take: number;
  }): Promise<Array<{ projectId: number }>>;
};

function projectIdOf(data: any): number | null {
  const id = data?.projectId ?? data?.project?.connect?.id;
  return typeof id === "number" ? id : null;
}

/**
 * Whether the user may close runs, sessions or milestones in the projects a model API
 * write can complete or reopen them in, keyed `${area}:${projectId}`.
 *
 * writeGatePlugin makes the decision on the rows the write really changes,
 * but it runs while the write holds its database connection and cannot ask
 * the permission ladder from there. So the route asks here, before the
 * handler starts, for every project the request names; a project the plugin
 * meets that is not in the answer counts as no.
 *
 * `preSnapshot` is the row of a single-record update the route has already
 * loaded. Other updates are looked up through `callerRows`, the caller's own
 * client, because their `where` is the caller's.
 */
export async function resolveCanCloseForWrite(params: {
  model: string;
  operation: string;
  body: unknown;
  actorUserId: string;
  preSnapshot: { projectId?: unknown; isCompleted?: unknown } | null;
  callerRows: () => Promise<ProjectRowReader>;
}): Promise<Map<string, boolean>> {
  const { model, operation, actorUserId, preSnapshot, callerRows } = params;
  const answers = new Map<string, boolean>();
  const area = AREA_BY_MODEL[model];
  if (!area) return answers;

  const body = params.body as any;
  const projectIds = new Set<number>();

  const created =
    operation === "upsert"
      ? [body?.create]
      : CREATE_OPERATIONS.includes(operation)
        ? Array.isArray(body?.data)
          ? body.data
          : [body?.data]
        : [];
  for (const item of created) {
    if (item?.isCompleted !== true) continue;
    const projectId = projectIdOf(item);
    if (projectId !== null) projectIds.add(projectId);
  }

  const patch =
    operation === "upsert"
      ? body?.update
      : UPDATE_OPERATIONS.includes(operation)
        ? body?.data
        : undefined;
  if (typeof patch?.isCompleted === "boolean") {
    if (preSnapshot && typeof preSnapshot.projectId === "number") {
      if (preSnapshot.isCompleted !== patch.isCompleted) {
        projectIds.add(preSnapshot.projectId);
      }
    } else if (body?.where && typeof body.where === "object") {
      try {
        const rows = await (
          await callerRows()
        ).findMany({
          where: body.where,
          select: { projectId: true },
          distinct: ["projectId"],
          take: MAX_PROJECTS,
        });
        for (const row of rows) projectIds.add(row.projectId);
      } catch {
        // A filter the client rejects is the handler's to report.
      }
    }
  }

  for (const projectId of projectIds) {
    answers.set(
      `${area}:${projectId}`,
      await userHasAreaPermission(actorUserId, projectId, area, "canClose")
    );
  }
  return answers;
}
