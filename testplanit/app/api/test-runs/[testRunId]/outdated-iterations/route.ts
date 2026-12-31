import type { Session } from "next-auth";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";

import { authenticateRequest } from "~/lib/api-token-auth";
import { getEnhancedDb } from "~/lib/auth/utils";
import { baseDb } from "~/lib/db";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { isRecordId } from "~/lib/recordKey";
import { findRunCaseDataChanges } from "~/lib/services/runCaseDataChanges";
import { userCanReadSensitiveInProject } from "~/lib/services/sensitiveValuesAccess";
import { authOptions } from "~/server/auth";

/**
 * GET /api/test-runs/[testRunId]/outdated-iterations
 *
 * The run's parameterized cases whose parameters or data rows were changed on
 * the test case after the run took its copy, with what changed: parameter
 * names and row counts, never values. `?testRunCaseId=` asks about one case.
 * Open to everyone who can read the run; a browser session or an API token.
 * A change in a sensitive value or default is reported only to a caller with
 * Read Sensitive on both Restricted Fields areas of the run's project.
 */

const SENSITIVE_AREAS = [
  "TestRunResultRestrictedFields",
  "TestCaseRestrictedFields",
] as const;

async function handleGET(
  request: NextRequest,
  { params }: { params: Promise<{ testRunId: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    const auth = await authenticateRequest(request, session);
    if (!auth.authenticated) {
      return NextResponse.json(
        { error: auth.error, code: auth.errorCode },
        { status: auth.status }
      );
    }

    const testRunId = Number((await params).testRunId);
    if (!isRecordId(testRunId)) {
      return NextResponse.json(
        { error: "Invalid test run id" },
        { status: 400 }
      );
    }

    // 404 for a run the caller cannot read, as for one that does not exist.
    const db = await getEnhancedDb({
      user: { id: auth.user.userId },
    } as Session);
    const run = await db.testRuns.findFirst({
      where: {
        id: testRunId,
        isDeleted: false,
        project: { isDeleted: false },
      },
      select: { id: true, projectId: true, isCompleted: true },
    });
    if (!run) {
      return NextResponse.json(
        { error: "Test run not found" },
        { status: 404 }
      );
    }

    const only = request.nextUrl.searchParams.get("testRunCaseId");
    const testRunCaseId = only === null ? undefined : Number(only);
    if (testRunCaseId !== undefined && !isRecordId(testRunCaseId)) {
      return NextResponse.json(
        { error: "Invalid test run case id" },
        { status: 400 }
      );
    }

    const mayReadSensitive = await Promise.all(
      SENSITIVE_AREAS.map((area) =>
        userCanReadSensitiveInProject({
          userId: auth.user.userId,
          projectId: run.projectId,
          area,
        })
      )
    );

    // Compared on the stored values, which the caller's own client masks.
    return NextResponse.json({
      cases: await findRunCaseDataChanges(run, baseDb, {
        testRunCaseId,
        withSensitiveValues: mayReadSensitive.every(Boolean),
      }),
    });
  } catch (err) {
    console.error("[outdated-iterations]", err);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}

export const GET = withRequestRouting(handleGET);
