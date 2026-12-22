import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { getEnhancedDb } from "~/lib/auth/utils";
import {
  computePreflight,
  readCardinalityThresholds,
} from "~/lib/services/iterationCardinality";
import {
  MAX_PREFLIGHT_CASES,
  resolvePreflightCaseInputs,
} from "~/lib/services/preflightCaseInputs";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

/**
 * POST /api/test-runs/preflight-cardinality
 *
 * Live cardinality preflight for the AddTestRunModal. Caller passes the
 * currently-selected case IDs and config IDs; server resolves dataset row
 * counts and returns the band classification.
 *
 * Used by the preflight chip in modal Step 1 (Task 7) — does NOT create
 * any TestRun rows. The actual fan-out lives in
 * POST /api/test-runs/[runId]/generate-iterations.
 *
 * Access enforcement: getEnhancedDb(session) means cases the caller cannot
 * read are silently dropped from the result (the caller can see the chip
 * count drop and infer they lack access). Cross-project case IDs are
 * filtered out by the explicit projectId WHERE clause.
 */

const requestSchema = z.object({
  caseIds: z.array(z.number().int().positive()).max(MAX_PREFLIGHT_CASES),
  configIds: z.array(z.number().int().positive()).max(1000).default([]),
  projectId: z.number().int().positive(),
});

async function handlePOST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json().catch(() => null);
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid request", details: z.flattenError(parsed.error) },
        { status: 400 }
      );
    }

    const { caseIds, configIds, projectId } = parsed.data;
    const thresholds = readCardinalityThresholds();

    // Empty selection → zero iterations, no DB round trip needed.
    if (caseIds.length === 0) {
      return NextResponse.json(
        computePreflight([], configIds.length, thresholds)
      );
    }

    // Cases the caller cannot read, and cases of another project, are left
    // out: DataSet @@deny does not block cross-project reads, so the project
    // filter is explicit.
    const db = await getEnhancedDb(session);
    const inputs = await resolvePreflightCaseInputs(db, { caseIds, projectId });

    const result = computePreflight(inputs, configIds.length, thresholds);
    return NextResponse.json(result);
  } catch (err) {
    console.error("[preflight-cardinality]", err);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}

export const POST = withRequestRouting(handlePOST);
