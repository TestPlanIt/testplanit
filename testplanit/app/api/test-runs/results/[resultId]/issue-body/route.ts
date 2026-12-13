import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";

import { getEnhancedDb } from "~/lib/auth/utils";
import { baseDb } from "~/lib/db";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { buildResultIssueBody } from "~/lib/services/resultIssueBodyBuilder";
import { userCanReadSensitiveInProject } from "~/lib/services/sensitiveValuesAccess";
import { authOptions } from "~/server/auth";

/**
 * GET /api/test-runs/results/[resultId]/issue-body
 *
 * The title and description the Create Issue form starts with when an issue
 * is reported from a recorded result, and the run's tracker milestone when it
 * has one. For a user who can read the result.
 *
 * The result is looked up through the access-controlled client, so a result
 * the caller cannot read answers 404. Sensitive parameter values of an
 * iteration are masked unless the caller may read them.
 */
async function handleGET(
  _request: NextRequest,
  context: { params: Promise<{ resultId: string }> }
) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { resultId: rawResultId } = await context.params;
  const resultId = Number(rawResultId);
  if (!Number.isInteger(resultId) || resultId <= 0) {
    return NextResponse.json({ error: "Invalid result id" }, { status: 400 });
  }

  const db = await getEnhancedDb(session);
  const result = await db.testRunResults.findFirst({
    where: { id: resultId, isDeleted: false },
    select: { id: true, testRun: { select: { projectId: true } } },
  });
  if (!result) {
    return NextResponse.json({ error: "Result not found" }, { status: 404 });
  }

  const [viewerCanReadSensitive, user] = await Promise.all([
    // Iteration values surface as run results, so the gate is Read Sensitive
    // on Test Run Result Restricted Fields, in the run's project.
    userCanReadSensitiveInProject({
      userId: session.user.id,
      projectId: result.testRun.projectId,
      area: "TestRunResultRestrictedFields",
    }),
    baseDb.user.findUnique({
      where: { id: session.user.id },
      select: { userPreferences: { select: { locale: true } } },
    }),
  ]);
  const locale = user?.userPreferences?.locale;

  try {
    const body = await buildResultIssueBody({
      resultId,
      viewerCanReadSensitive,
      locale: typeof locale === "string" && locale ? locale : "en_US",
    });
    return NextResponse.json(body);
  } catch (error) {
    console.error("buildResultIssueBody failed", error);
    return NextResponse.json(
      { error: "Failed to build issue body" },
      { status: 500 }
    );
  }
}

export const GET = withRequestRouting(handleGET);
