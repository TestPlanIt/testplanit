import { ORMError, ORMErrorReason } from "@zenstackhq/orm";
import type { Session } from "next-auth";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";

import { authenticateRequest } from "~/lib/api-token-auth";
import {
  auditedEnhancedTransaction,
  auditedTransaction,
} from "~/lib/audit/auditedTransaction";
import { refreshIterations } from "~/lib/services/iterationFanOut";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { getEnhancedDb } from "~/lib/auth/utils";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { MAX_RUN_CASES_PER_REQUEST } from "~/lib/runs/addCasesToRun";
import { userCanAddEditArea } from "~/lib/services/projectPermissions";
import { authOptions } from "~/server/auth";
import { ApplicationArea } from "~/zenstack/models";

/**
 * POST /api/test-runs/[testRunId]/cases
 *
 * Adds repository cases to a run in bulk: one insert for the cases that are
 * new to the run and one update for the ones that were removed from it
 * earlier, where the run page used to send a nested upsert per case inside a
 * single run update. Ten thousand of those took minutes and outlived the
 * gateway's timeout.
 *
 * Every write goes through the caller's access-controlled client, so the
 * completion lock, the composition lock and the role checks apply as they do
 * to any other run-case write, and the run-case hooks (eligibility, restore
 * reset, forecast, ready check) run as usual.
 *
 * A request carries at most MAX_RUN_CASES_PER_REQUEST ids; a longer list is sent
 * as several requests. Repeating a request is safe: a case already in the run
 * is left alone.
 */

const requestSchema = z.object({
  caseIds: z
    .array(z.number().int().positive())
    .min(1)
    .max(MAX_RUN_CASES_PER_REQUEST),
  /** Assignee per case id, for the cases this request creates. */
  assignments: z.record(z.string(), z.string().min(1)).optional(),
});

const handlePOST = withAuditContext(
  async (
    request: NextRequest,
    { params }: { params: Promise<{ testRunId: string }> }
  ) => {
    try {
      const session = await getServerSession(authOptions);
      const auth = await authenticateRequest(request, session);
      if (!auth.authenticated) {
        return NextResponse.json(
          { error: auth.error, code: auth.errorCode },
          { status: auth.status }
        );
      }
      const userId = auth.user.userId;

      const { testRunId: runIdParam } = await params;
      const testRunId = Number(runIdParam);
      if (!Number.isInteger(testRunId) || testRunId <= 0) {
        return NextResponse.json(
          { error: "Invalid test run id" },
          { status: 400 }
        );
      }

      const parsed = requestSchema.safeParse(await request.json());
      if (!parsed.success) {
        return NextResponse.json(
          { error: "Invalid request body", issues: parsed.error.issues },
          { status: 400 }
        );
      }
      const caseIds = Array.from(new Set(parsed.data.caseIds));
      const assignments = parsed.data.assignments ?? {};

      const userSession = { user: { id: userId } } as Session;
      const db = await getEnhancedDb(userSession);

      // 404 for a run the caller cannot read, as for one that does not exist.
      const run = await db.testRuns.findFirst({
        where: { id: testRunId, isDeleted: false },
        select: {
          id: true,
          projectId: true,
          isCompleted: true,
          compositionLockedAt: true,
        },
      });
      if (!run) {
        return NextResponse.json(
          { error: "Test run not found" },
          { status: 404 }
        );
      }
      if (
        !(await userCanAddEditArea(
          userId,
          run.projectId,
          ApplicationArea.TestRuns,
          auth.user.access
        ))
      ) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      if (run.isCompleted) {
        return NextResponse.json(
          { error: "A completed test run's cases cannot be changed" },
          { status: 409 }
        );
      }
      if (run.compositionLockedAt) {
        return NextResponse.json(
          { error: "This test run's cases are locked" },
          { status: 409 }
        );
      }

      const result = await auditedEnhancedTransaction(
        userSession,
        async (tx) => {
          // Only cases of the run's own project that the caller can read.
          const readable = await tx.repositoryCases.findMany({
            where: {
              id: { in: caseIds },
              projectId: run.projectId,
              isDeleted: false,
            },
            select: { id: true },
          });
          const readableIds = new Set(readable.map((row) => row.id));

          const existing = await tx.testRunCases.findMany({
            where: { testRunId, repositoryCaseId: { in: caseIds } },
            select: { id: true, repositoryCaseId: true, isDeleted: true },
          });
          const existingByCase = new Map(
            existing.map((row) => [row.repositoryCaseId, row])
          );

          // New and restored cases go after the cases the run already lists,
          // in the order the request names them.
          const last = await tx.testRunCases.aggregate({
            where: { testRunId, isDeleted: false },
            _max: { order: true },
          });
          let nextOrder = (last._max.order ?? -1) + 1;

          const toCreate: Array<{
            testRunId: number;
            repositoryCaseId: number;
            order: number;
            assignedToId?: string;
          }> = [];
          const restoreIds: number[] = [];
          const restoreOrders: number[] = [];
          let alreadyInRun = 0;
          for (const caseId of caseIds) {
            if (!readableIds.has(caseId)) continue;
            const row = existingByCase.get(caseId);
            if (!row) {
              const assignedToId = assignments[String(caseId)];
              toCreate.push({
                testRunId,
                repositoryCaseId: caseId,
                order: nextOrder++,
                ...(assignedToId ? { assignedToId } : {}),
              });
            } else if (row.isDeleted) {
              restoreIds.push(row.id);
              restoreOrders.push(nextOrder++);
            } else {
              alreadyInRun++;
            }
          }

          let added = 0;
          if (toCreate.length > 0) {
            const created = await tx.testRunCases.createMany({
              data: toCreate,
              skipDuplicates: true,
            });
            added = created.count;
          }

          let restored = 0;
          if (restoreIds.length > 0) {
            const updated = await tx.testRunCases.updateMany({
              where: { id: { in: restoreIds }, testRunId, isDeleted: true },
              data: { isDeleted: false },
            });
            restored = updated.count;
            // One statement for every row's position: the update above has
            // already been allowed for these rows, and an `updateMany` cannot
            // give each row its own value.
            await tx.$executeRaw`
              UPDATE "TestRunCases" AS trc
              SET "order" = positions.position
              FROM (
                SELECT
                  unnest(${restoreIds}::int[]) AS id,
                  unnest(${restoreOrders}::int[]) AS position
              ) AS positions
              WHERE trc.id = positions.id
                AND trc."testRunId" = ${testRunId}
                AND trc."isDeleted" = false
            `;
          }

          return {
            added,
            restored,
            alreadyInRun,
            skipped: caseIds.length - added - restored - alreadyInRun,
            restoreIds,
          };
        }
      );

      // A restored case takes the rows its dataset has now.
      const { restoreIds, ...counts } = result;
      if (restoreIds.length > 0) {
        await auditedTransaction((tx) =>
          refreshIterations(testRunId, restoreIds, tx)
        );
      }

      return NextResponse.json(counts);
    } catch (err) {
      // The access-controlled client refuses a write the caller's role or the
      // run's state does not allow.
      if (
        err instanceof ORMError &&
        err.reason === ORMErrorReason.REJECTED_BY_POLICY
      ) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      console.error("[test-runs/cases] add failed:", err);
      return NextResponse.json({ error: "Internal error" }, { status: 500 });
    }
  }
);

export const POST = withRequestRouting(handlePOST);
