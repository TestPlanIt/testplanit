import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";

import { authenticateRequest } from "~/lib/api-token-auth";
import { updateAuditContext } from "~/lib/auditContext";
import { auditedTransaction } from "~/lib/audit/auditedTransaction";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { baseDb } from "~/lib/db";
import {
  assertResultEditWindowOpen,
  isEditWindowExpiredError,
} from "~/lib/services/editWindow";
import { userCanDeleteResults } from "~/lib/services/resultGuards";
import { syncRunCaseStatusAfterResultRemoval } from "~/lib/services/runCaseStatusSync";
import { isNotFoundError } from "~/lib/utils/errors";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

/**
 * Soft-deletes a manual test-run result and re-derives the owning run-case's
 * status in the same transaction.
 *
 * Deleting used to go straight through the ZenStack model API
 * (`testRunResults.update({ isDeleted: true })`), which flipped the flag and
 * nothing else. `TestRunCases.statusId` is denormalized (see
 * `lib/services/runCaseStatusSync.ts`) and every run-level view reads it, so
 * removing the newest result left the run reporting an outcome whose result
 * row was gone from the history — the same divergence the edit path had.
 *
 * Routing it through here also gives deletes the permission check and
 * completed-run lock the other result mutations enforce, instead of relying on
 * the schema policy alone.
 *
 * Given `iterationId` instead of `resultId`, it removes every live result a
 * tester recorded on that iteration ("Reset iteration result"), so the
 * iteration returns to Pending. The results go to the trash like any other.
 */
const deleteResultSchema = z.union([
  z.object({ resultId: z.number().int().positive() }),
  z.object({ iterationId: z.number().int().positive() }),
]);

const TARGET_RUN_CASE_SELECT = {
  assignedToId: true,
  testRun: {
    select: {
      name: true,
      createdById: true,
      projectId: true,
      isCompleted: true,
    },
  },
} as const;

const handlePOST = withAuditContext(async (req: NextRequest) => {
  try {
    const session = await getServerSession(authOptions);
    const auth = await authenticateRequest(req, session);
    if (!auth.authenticated) {
      return NextResponse.json(
        { error: auth.error, code: auth.errorCode },
        { status: auth.status }
      );
    }
    const authenticatedUserId = auth.user.userId;
    updateAuditContext({ userId: authenticatedUserId });

    const body = await req.json();
    const parsed = deleteResultSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid input", details: z.treeifyError(parsed.error) },
        { status: 400 }
      );
    }
    const input = parsed.data;

    const user = await baseDb.user.findUnique({
      where: { id: authenticatedUserId },
      select: {
        id: true,
        access: true,
      },
    });
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const existing =
      "resultId" in input
        ? await baseDb.testRunResults.findFirst({
            where: {
              id: input.resultId,
              isDeleted: false,
              testRun: { isDeleted: false, project: { isDeleted: false } },
              testRunCase: { isDeleted: false },
            },
            select: {
              testRunCaseId: true,
              iterationId: true,
              testRunCase: { select: TARGET_RUN_CASE_SELECT },
            },
          })
        : await baseDb.testRunCaseIteration
            .findFirst({
              where: {
                id: input.iterationId,
                isDeleted: false,
                testRunCase: {
                  isDeleted: false,
                  testRun: { isDeleted: false, project: { isDeleted: false } },
                },
              },
              select: {
                id: true,
                testRunCaseId: true,
                testRunCase: { select: TARGET_RUN_CASE_SELECT },
              },
            })
            .then((iteration) =>
              iteration ? { ...iteration, iterationId: iteration.id } : null
            );

    if (!existing) {
      return "resultId" in input
        ? NextResponse.json(
            { error: "Test run result not found", code: "RESULT_NOT_FOUND" },
            { status: 404 }
          )
        : NextResponse.json(
            { error: "Iteration not found", code: "ITERATION_NOT_FOUND" },
            { status: 404 }
          );
    }

    if (
      !(await userCanDeleteResults(
        user.id,
        existing.testRunCase.testRun.projectId,
        {
          testRunCreatedById: existing.testRunCase.testRun.createdById,
          assignedToId: existing.testRunCase.assignedToId,
        }
      ))
    ) {
      return NextResponse.json(
        { error: "Permission denied", code: "PERMISSION_DENIED" },
        { status: 403 }
      );
    }

    // A completed run is frozen: results can no longer be removed.
    if (existing.testRunCase.testRun.isCompleted) {
      return NextResponse.json(
        {
          error: "This test run is completed and can no longer be modified",
          code: "RUN_COMPLETED",
        },
        { status: 409 }
      );
    }

    // A result whose edit window has closed can no longer be deleted either;
    // system admins bypass, as for edits. Resetting an iteration deletes every
    // live result on it, so each of them has to be in its window.
    const resultIds =
      "resultId" in input
        ? [input.resultId]
        : (
            await baseDb.testRunResults.findMany({
              where: { iterationId: input.iterationId, isDeleted: false },
              select: { id: true },
            })
          ).map((result) => result.id);
    try {
      for (const resultId of resultIds) {
        await assertResultEditWindowOpen(baseDb, resultId, user.access);
      }
    } catch (error) {
      if (isEditWindowExpiredError(error)) {
        return NextResponse.json(
          { error: error.message, code: "EDIT_WINDOW_EXPIRED" },
          { status: 403 }
        );
      }
      throw error;
    }

    // The delete writes the result + run-case rows but not the owning TestRuns
    // row, so stamp the run's name + project onto the audit frame for
    // lookup-free attribution (same as submit-result / edit-result).
    updateAuditContext({
      subjectEntityName: existing.testRunCase.testRun.name ?? undefined,
      subjectProjectId: existing.testRunCase.testRun.projectId,
    });

    await auditedTransaction(async (tx) => {
      // `deletedAt` is stamped by the tpl_stamp_deleted_at_testrunresults
      // BEFORE trigger, so the flag is all this needs to set.
      if ("resultId" in input) {
        await tx.testRunResults.update({
          where: { id: input.resultId },
          data: { isDeleted: true },
        });
      } else {
        await tx.testRunResults.updateMany({
          where: { iterationId: input.iterationId, isDeleted: false },
          data: { isDeleted: true },
        });
      }

      await syncRunCaseStatusAfterResultRemoval(tx, {
        testRunCaseId: existing.testRunCaseId,
        iterationId: existing.iterationId,
      });
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    if (isNotFoundError(error)) {
      return NextResponse.json(
        { error: "Test run result not found", code: "RESULT_NOT_FOUND" },
        { status: 404 }
      );
    }
    console.error("Error deleting test run result:", error);
    return NextResponse.json(
      { error: "Failed to delete result", code: "DELETE_RESULT_FAILED" },
      { status: 500 }
    );
  }
});

export const POST = withRequestRouting(handlePOST);
