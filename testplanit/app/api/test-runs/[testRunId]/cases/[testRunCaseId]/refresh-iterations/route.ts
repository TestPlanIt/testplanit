import type { Session } from "next-auth";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";

import { authenticateRequest } from "~/lib/api-token-auth";
import { auditedTransaction } from "~/lib/audit/auditedTransaction";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { getEnhancedDb } from "~/lib/auth/utils";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { isRecordId } from "~/lib/recordKey";
import { captureAuditEvent } from "~/lib/services/auditLog";
import { userCanAddEditArea } from "~/lib/services/projectPermissions";
import { updateRunCaseData } from "~/lib/services/runCaseDataChanges";
import { authOptions } from "~/server/auth";
import { ApplicationArea } from "~/zenstack/models";

/**
 * POST /api/test-runs/[testRunId]/cases/[testRunCaseId]/refresh-iterations
 *
 * Gives one parameterized case of a run the parameters and data rows its test
 * case has now, in place of the copy the run took earlier. Takes Add/Edit on
 * Test Runs, as adding the case to the run does; a browser session or an API
 * token.
 *
 * Refused with 409 once anything was recorded on the case in this run
 * (`CASE_HAS_RESULTS`), while the run's cases are locked (`RUN_LOCKED`), and
 * on a completed run (`RUN_COMPLETED`). Refused with 422
 * (`TOO_MANY_ITERATIONS`) when the test case has more rows than a run takes.
 */

const REFUSALS = {
  completed: {
    error: "A completed test run's cases cannot be changed",
    code: "RUN_COMPLETED",
  },
  locked: { error: "This test run's cases are locked", code: "RUN_LOCKED" },
  hasResults: {
    error:
      "This test case has results in this run. Reset them before updating its iterations.",
    code: "CASE_HAS_RESULTS",
  },
} as const;

const handlePOST = withAuditContext(
  async (
    request: NextRequest,
    {
      params,
    }: { params: Promise<{ testRunId: string; testRunCaseId: string }> }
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

      const ids = await params;
      const testRunId = Number(ids.testRunId);
      const testRunCaseId = Number(ids.testRunCaseId);
      if (!isRecordId(testRunId) || !isRecordId(testRunCaseId)) {
        return NextResponse.json(
          { error: "Invalid path parameter" },
          { status: 400 }
        );
      }

      // 404 for a run the caller cannot read, as for one that does not exist.
      const db = await getEnhancedDb({ user: { id: userId } } as Session);
      const run = await db.testRuns.findFirst({
        where: {
          id: testRunId,
          isDeleted: false,
          project: { isDeleted: false },
        },
        select: { id: true, projectId: true },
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

      const result = await auditedTransaction((tx) =>
        updateRunCaseData(testRunId, testRunCaseId, tx)
      );
      if (result.outcome === "notFound") {
        return NextResponse.json(
          { error: "Test run case not found" },
          { status: 404 }
        );
      }
      if (result.outcome === "tooManyRows") {
        return NextResponse.json(
          {
            error: "This test case has more dataset rows than a test run takes",
            code: "TOO_MANY_ITERATIONS",
            iterationCount: result.iterationCount,
            cap: result.cap,
          },
          { status: 422 }
        );
      }
      if (result.outcome !== "updated") {
        return NextResponse.json(REFUSALS[result.outcome], { status: 409 });
      }

      const { iterationCount, difference } = result;
      void captureAuditEvent({
        action: "BULK_UPDATE",
        entityType: "TestRunCaseIteration",
        entityId: String(testRunCaseId),
        projectId: run.projectId,
        metadata: { testRunId, testRunCaseId, iterationCount, ...difference },
      }).catch(() => {
        // Audit is best-effort.
      });

      return NextResponse.json({ ok: true, iterationCount });
    } catch (err) {
      console.error("[refresh-iterations]", err);
      return NextResponse.json({ error: "Internal error" }, { status: 500 });
    }
  }
);

export const POST = withRequestRouting(handlePOST);
