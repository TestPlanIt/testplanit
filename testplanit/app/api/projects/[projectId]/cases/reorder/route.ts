import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";

import { auditedTransaction } from "~/lib/audit/auditedTransaction";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { baseDb } from "~/lib/db";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { userCanAddEditArea } from "~/lib/services/projectPermissions";
import { authOptions } from "~/server/auth";
import { ApplicationArea } from "~/zenstack/models";

/**
 * POST /api/projects/[projectId]/cases/reorder
 *
 * Saves the positions a drag-reorder changed, in one statement. The case
 * table used to send one update request per row whose position moved, and
 * moving a row a long way moves every row it passes: dragging the 5,000th
 * case to the top was 5,000 requests.
 *
 * Two lists share the route because they share the gesture:
 *   - the repository list, where `id` is a case id and the position is
 *     `RepositoryCases.order`;
 *   - a run's case list (`testRunId` present), where `id` is a run case id
 *     and the position is `TestRunCases.order`.
 *
 * The write goes through the base client, so what a single update meets is
 * checked here: Add/Edit on the repository or on test runs, and for a run
 * that it is neither completed nor composition-locked. Rows outside the
 * project, or outside the run, are left alone.
 *
 * A position is bookkeeping: it is not in the search index, and a case
 * update that changes nothing else sends no `case.updated` event.
 */

/** The most rows one request may reposition. */
const MAX_ROWS = 50000;

const requestSchema = z.object({
  /** Present for a run's case list; the ids below are then run case ids. */
  testRunId: z.number().int().positive().optional(),
  positions: z
    .array(
      z.object({
        id: z.number().int().positive(),
        order: z.number().int().min(0),
      })
    )
    .min(1)
    .max(MAX_ROWS),
});

const handlePOST = withAuditContext(
  async (
    request: NextRequest,
    { params }: { params: Promise<{ projectId: string }> }
  ) => {
    try {
      const session = await getServerSession(authOptions);
      if (!session?.user?.id) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }

      const { projectId: projectIdParam } = await params;
      const projectId = Number(projectIdParam);
      if (!Number.isInteger(projectId) || projectId <= 0) {
        return NextResponse.json(
          { error: "Invalid project ID" },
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
      const { testRunId } = parsed.data;

      // The last position named for a row wins.
      const orderById = new Map<number, number>();
      for (const { id, order } of parsed.data.positions) {
        orderById.set(id, order);
      }
      const ids = Array.from(orderById.keys());
      const orders = ids.map((id) => orderById.get(id)!);

      const canEdit = await userCanAddEditArea(
        session.user.id,
        projectId,
        testRunId === undefined
          ? ApplicationArea.TestCaseRepository
          : ApplicationArea.TestRuns,
        session.user.access
      );
      if (!canEdit) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }

      if (testRunId !== undefined) {
        const run = await baseDb.testRuns.findFirst({
          where: { id: testRunId, projectId, isDeleted: false },
          select: { isCompleted: true, compositionLockedAt: true },
        });
        if (!run) {
          return NextResponse.json(
            { error: "Test run not found" },
            { status: 404 }
          );
        }
        if (run.isCompleted) {
          return NextResponse.json(
            { error: "A completed test run's cases cannot be reordered" },
            { status: 409 }
          );
        }
        if (run.compositionLockedAt) {
          return NextResponse.json(
            { error: "This test run's cases are locked" },
            { status: 409 }
          );
        }
      }

      const updated = await auditedTransaction((tx) =>
        testRunId === undefined
          ? tx.$executeRaw`
              UPDATE "RepositoryCases" AS rc
              SET "order" = positions.position
              FROM (
                SELECT
                  unnest(${ids}::int[]) AS id,
                  unnest(${orders}::int[]) AS position
              ) AS positions
              WHERE rc.id = positions.id
                AND rc."projectId" = ${projectId}
                AND rc."isDeleted" = false
                AND rc."order" IS DISTINCT FROM positions.position
            `
          : tx.$executeRaw`
              UPDATE "TestRunCases" AS trc
              SET "order" = positions.position
              FROM (
                SELECT
                  unnest(${ids}::int[]) AS id,
                  unnest(${orders}::int[]) AS position
              ) AS positions
              WHERE trc.id = positions.id
                AND trc."testRunId" = ${testRunId}
                AND trc."isDeleted" = false
                AND trc."order" IS DISTINCT FROM positions.position
            `
      );

      return NextResponse.json({ updated: Number(updated) });
    } catch (err) {
      console.error("[cases/reorder] failed:", err);
      return NextResponse.json({ error: "Internal error" }, { status: 500 });
    }
  }
);

export const POST = withRequestRouting(handlePOST);
