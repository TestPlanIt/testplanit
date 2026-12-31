import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";

import { baseDb } from "~/lib/db";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import {
  getTestRunSummary,
  TestRunNotFoundError,
} from "~/lib/services/testRunSummary";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

export type { TestRunSummaryData } from "~/lib/services/testRunSummary";

async function handleGET(
  req: NextRequest,
  { params }: { params: Promise<{ testRunId: string }> }
) {
  const { testRunId: testRunIdParam } = await params;
  const testRunId = Number(testRunIdParam);

  if (isNaN(testRunId)) {
    return NextResponse.json({ error: "Invalid test run ID" }, { status: 400 });
  }

  const searchParams = req.nextUrl.searchParams;
  const includeCaseDetails = searchParams.get("includeCaseDetails") === "true";

  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // A run in a project the caller cannot open answers like a missing run.
    const run = await baseDb.testRuns.findUnique({
      where: { id: testRunId },
      select: { projectId: true },
    });
    if (!run || !(await userHasProjectAccess(session.user, run.projectId))) {
      return NextResponse.json(
        { error: "Test run not found" },
        { status: 404 }
      );
    }

    const summary = await getTestRunSummary(testRunId, { includeCaseDetails });
    return NextResponse.json(summary);
  } catch (error) {
    if (error instanceof TestRunNotFoundError) {
      return NextResponse.json(
        { error: "Test run not found" },
        { status: 404 }
      );
    }
    console.error("Test run summary error:", error);
    return NextResponse.json(
      { error: "Failed to fetch test run summary" },
      { status: 500 }
    );
  }
}

export const GET = withRequestRouting(handleGET);
