"use server";

import { revalidatePath } from "next/cache";
import { withActionAuditContext } from "~/lib/auditContextWrappers";
import { ACTIVE_EXECUTION_STATUSES } from "~/lib/execution/types";
import {
  buildDistributionPlan,
  type AssignableUnit,
  type DistributePlan,
  type DistributeStatusFilter,
  type DistributeStrategy,
  type ReassignMode,
  type WeightBy,
} from "~/lib/services/distributeAssignments";
import { getEnhancedDb } from "~/lib/auth/utils";
import { getServerAuthSession } from "~/server/auth";
import { isUntestedStatus } from "~/utils/untestedStatus";
import { getProjectEffectiveMembers } from "./getProjectEffectiveMembers";

export interface DistributeAssignmentsInput {
  /** The sibling/config runs to distribute across (one entry for a single run). */
  runIds: number[];
  projectId: number;
  options: {
    userIds: string[];
    strategy: DistributeStrategy;
    groupBySections: boolean;
    reassignMode: ReassignMode;
    weightBy: WeightBy;
    /** The statuses a case may hold to be distributed. Omitted = any status. */
    statusFilter?: DistributeStatusFilter;
    /** Leave automated cases out. */
    onlyManual?: boolean;
  };
  /** When true, compute and return the plan without writing anything. */
  dryRun: boolean;
}

export interface DistributeStatusFacet {
  /** null is "pending": the case has no status yet. */
  id: number | null;
  name: string | null;
  color: string | null;
  /** The seeded Untested status: recorded as not tested, still work to do. */
  isUntested?: boolean;
  count: number;
}

/** What the runs hold, so the modal can offer the options that apply. */
export interface DistributeFacets {
  /**
   * Pending first, then by status order. Counts are every case in the runs,
   * whatever the options, so they agree with the run's own summary.
   */
  statuses: DistributeStatusFacet[];
  automatedCount: number;
  /** An automated execution of one of the runs has not finished yet. */
  executionInFlight: boolean;
}

export type DistributeAssignmentsResult =
  | {
      success: true;
      plan: DistributePlan;
      facets: DistributeFacets;
      committed: boolean;
    }
  | { success: false; error: string };

function sanitizeStatusFilter(
  filter: DistributeStatusFilter | undefined
): DistributeStatusFilter | undefined {
  if (!filter) return undefined;
  return {
    includePending: filter.includePending === true,
    statusIds: Array.isArray(filter.statusIds)
      ? filter.statusIds.filter((id) => Number.isSafeInteger(id))
      : [],
  };
}

/**
 * Distribute test-run-case assignments across the selected team members using
 * the pure `buildDistributionPlan` algorithm. The same code path serves the
 * modal's live preview (`dryRun: true`) and the commit, so what a user previews
 * is exactly what lands.
 *
 * Uses the enhanced (policy) client so ZenStack `@@allow('update')` and the
 * completed-run `@@deny` are enforced as backstops, and the side-effects plugin
 * still runs. (TestRunCases actor attribution rolls up under TestRuns via CDC,
 * matching the existing inline/bulk assign controls; a raw `withAuditGuc` write
 * would attribute per-row but would bypass policy — not worth the trade here.)
 */
export const distributeRunCaseAssignments = withActionAuditContext(
  async (
    input: DistributeAssignmentsInput
  ): Promise<DistributeAssignmentsResult> => {
    const session = await getServerAuthSession();
    if (!session?.user?.id) {
      return { success: false, error: "unauthorized" };
    }

    const { runIds, projectId, options, dryRun } = input;
    const uniqueRunIds = [...new Set(runIds)];
    if (uniqueRunIds.length === 0) {
      return { success: false, error: "runNotFound" };
    }

    try {
      const db = await getEnhancedDb(session);

      // 1. Runs must all be readable, in this project, and not completed.
      const runs = await db.testRuns.findMany({
        where: { id: { in: uniqueRunIds }, isDeleted: false },
        select: { id: true, isCompleted: true, projectId: true },
      });
      if (runs.length !== uniqueRunIds.length) {
        return { success: false, error: "runNotFound" };
      }
      if (runs.some((r) => r.projectId !== projectId)) {
        return { success: false, error: "projectMismatch" };
      }
      if (runs.some((r) => r.isCompleted)) {
        return { success: false, error: "runCompleted" };
      }

      // 2. Only distribute to real project members. A preview may run before
      //    anyone is picked: it still reports what the runs hold.
      const memberIds = new Set(await getProjectEffectiveMembers(projectId));
      const userIds = options.userIds.filter((id) => memberIds.has(id));
      if (userIds.length === 0 && (!dryRun || options.userIds.length > 0)) {
        return { success: false, error: "needUsers" };
      }

      // 3. Read the run cases with the fields the algorithm needs.
      const cases = await db.testRunCases.findMany({
        where: { testRunId: { in: uniqueRunIds }, isDeleted: false },
        select: {
          id: true,
          testRunId: true,
          repositoryCaseId: true,
          assignedToId: true,
          statusId: true,
          status: {
            select: {
              id: true,
              name: true,
              order: true,
              systemName: true,
              color: { select: { value: true } },
            },
          },
          repositoryCase: {
            select: {
              folderId: true,
              order: true,
              estimate: true,
              repositoryId: true,
              automated: true,
              caseTags: { select: { tagId: true } },
            },
          },
        },
      });
      if (cases.length === 0) {
        return { success: false, error: "noAssignable" };
      }

      // 4. Build folderId → root→leaf order path (prefixed with repositoryId).
      const repositoryIds = [
        ...new Set(cases.map((c) => c.repositoryCase.repositoryId)),
      ];
      const folders = await db.repositoryFolders.findMany({
        where: { repositoryId: { in: repositoryIds }, isDeleted: false },
        select: { id: true, parentId: true, order: true, repositoryId: true },
      });
      const folderById = new Map(folders.map((f) => [f.id, f]));
      const pathCache = new Map<number, number[]>();
      const folderOrderPath = (folderId: number): number[] => {
        const cached = pathCache.get(folderId);
        if (cached) return cached;
        const chain: number[] = [];
        let cursor: number | null = folderId;
        const seen = new Set<number>();
        let repositoryId = 0;
        while (cursor != null && !seen.has(cursor)) {
          seen.add(cursor);
          const folder = folderById.get(cursor);
          if (!folder) break;
          chain.unshift(folder.order);
          repositoryId = folder.repositoryId;
          cursor = folder.parentId;
        }
        const path = [repositoryId, ...chain];
        pathCache.set(folderId, path);
        return path;
      };

      const units: AssignableUnit[] = cases.map((c) => ({
        testRunCaseId: c.id,
        repositoryCaseId: c.repositoryCaseId,
        runId: c.testRunId,
        folderId: c.repositoryCase.folderId,
        folderOrderPath: folderOrderPath(c.repositoryCase.folderId),
        caseOrder: c.repositoryCase.order,
        estimate: c.repositoryCase.estimate,
        tagIds: c.repositoryCase.caseTags.map((t) => t.tagId),
        statusId: c.statusId,
        isAutomated: c.repositoryCase.automated,
        currentAssigneeId: c.assignedToId,
      }));

      const onlyManual = options.onlyManual === true;
      const plan = buildDistributionPlan(units, {
        userIds,
        strategy: options.strategy,
        groupBySections: options.groupBySections,
        reassignMode: options.reassignMode,
        statusFilter: sanitizeStatusFilter(options.statusFilter),
        onlyManual,
        weightBy: options.weightBy,
      });

      // 5. Facets for the modal's options.
      const statusFacets = new Map<number, DistributeStatusFacet>();
      const statusOrder = new Map<number, number>();
      let pendingCount = 0;
      let automatedCount = 0;
      for (const c of cases) {
        if (c.repositoryCase.automated) automatedCount++;
        if (c.statusId == null) {
          pendingCount++;
          continue;
        }
        const facet = statusFacets.get(c.statusId);
        if (facet) {
          facet.count++;
        } else {
          statusFacets.set(c.statusId, {
            id: c.statusId,
            name: c.status?.name ?? null,
            color: c.status?.color?.value ?? null,
            ...(c.status && isUntestedStatus(c.status)
              ? { isUntested: true }
              : {}),
            count: 1,
          });
          statusOrder.set(c.statusId, c.status?.order ?? 0);
        }
      }
      const executionInFlight =
        automatedCount > 0 &&
        (await db.testRunExecution.count({
          where: {
            testRunId: { in: uniqueRunIds },
            status: { in: ACTIVE_EXECUTION_STATUSES },
          },
        })) > 0;
      const facets: DistributeFacets = {
        statuses: [
          { id: null, name: null, color: null, count: pendingCount },
          ...[...statusFacets.values()].sort(
            (a, b) =>
              (statusOrder.get(a.id as number) ?? 0) -
                (statusOrder.get(b.id as number) ?? 0) ||
              (a.id as number) - (b.id as number)
          ),
        ],
        automatedCount,
        executionInFlight,
      };

      if (dryRun) {
        return { success: true, plan, facets, committed: false };
      }

      // 6. Commit — one updateMany per target user, skipping no-ops.
      const currentAssignee = new Map(cases.map((c) => [c.id, c.assignedToId]));
      const idsByUser = new Map<string, number[]>();
      for (const a of plan.assignments) {
        if (currentAssignee.get(a.testRunCaseId) === a.assignedToId) continue;
        const list = idsByUser.get(a.assignedToId);
        if (list) list.push(a.testRunCaseId);
        else idsByUser.set(a.assignedToId, [a.testRunCaseId]);
      }

      for (const [userId, ids] of idsByUser) {
        await db.testRunCases.updateMany({
          where: { id: { in: ids } },
          data: { assignedToId: userId },
        });
      }

      // The write hook notifies each assignee.

      for (const runId of uniqueRunIds) {
        revalidatePath(`/projects/runs/${projectId}/${runId}`);
      }

      return { success: true, plan, facets, committed: true };
    } catch (error) {
      console.error("Error distributing run case assignments:", error);
      return { success: false, error: "internalError" };
    }
  }
);
