import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { z, ZodError } from "zod/v4";

import { auditedEnhancedTransaction } from "~/lib/audit/auditedTransaction";
import { parameterCreateSchema } from "~/lib/schemas/parameterSchema";
import {
  createParameterInTransaction,
  ParameterNameInUseError,
  reorderParametersInTransaction,
  UnknownParametersError,
} from "~/lib/services/parameterMutations";
import {
  SENSITIVE_FLAG_CODE,
  SENSITIVE_FLAG_MESSAGE,
  isSensitiveFlagRefusal,
} from "~/lib/services/parameterRedaction";
import { isAccessPolicyError, isNotFoundError } from "~/lib/utils/errors";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

/**
 * Phase 2 Plan 02-02 — POST /api/repository/cases/[caseId]/parameters
 *
 * Creates a TestCaseParameter for the case. Wraps the write inside a
 * `$transaction` and delegates to `createParameterInTransaction`, which:
 *   1. tx.testCaseParameter.create
 *   2. updateHasParameters(caseId, tx)             // Phase 1 carry-forward
 *   3. tx.repositoryCases.update({ currentVersion: { increment: 1 } })
 *   4. createTestCaseVersionInTransaction(tx, caseId, ...)  // PARAM-06
 *
 * Validation: parameterCreateSchema enforces SELECT XOR (allowedValuesJson
 * XOR lookupDataSetId) at the boundary; the schema's @@validate clause
 * provides server-side belt-and-suspenders.
 */
async function handlePOST(
  request: NextRequest,
  { params }: { params: Promise<{ caseId: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { caseId: caseIdParam } = await params;
    const caseId = parseInt(caseIdParam, 10);
    if (isNaN(caseId)) {
      return NextResponse.json({ error: "Invalid case id" }, { status: 400 });
    }

    const body = await request.json();
    const data = parameterCreateSchema.parse({ ...body, testCaseId: caseId });

    const result = await auditedEnhancedTransaction(session, async (tx) => {
      return createParameterInTransaction(tx, caseId, data, {
        id: session.user.id,
        name: session.user.name,
        email: session.user.email,
      });
    });

    return NextResponse.json({ success: true, parameter: result });
  } catch (err) {
    if (err instanceof ZodError) {
      return NextResponse.json(
        { error: "Validation failed", details: err.issues },
        { status: 400 }
      );
    }
    if (err instanceof ParameterNameInUseError) {
      return NextResponse.json(
        { error: err.message, code: "NAME_IN_USE" },
        { status: 409 }
      );
    }
    if (isSensitiveFlagRefusal(err)) {
      return NextResponse.json(
        { error: SENSITIVE_FLAG_MESSAGE, code: SENSITIVE_FLAG_CODE },
        { status: 403 }
      );
    }
    if (isAccessPolicyError(err) || isNotFoundError(err)) {
      return NextResponse.json(
        {
          error: "You do not have permission to edit this test case.",
          code: "FORBIDDEN",
        },
        { status: 403 }
      );
    }
    console.error("[parameters POST]", err);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}

export const POST = withRequestRouting(handlePOST);

const reorderBodySchema = z.object({
  parameterIds: z.array(z.number().int()).min(1),
});

/** Puts the case's parameters in the order sent, as one new case version. */
async function handlePUT(
  request: NextRequest,
  { params }: { params: Promise<{ caseId: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { caseId: caseIdParam } = await params;
    const caseId = parseInt(caseIdParam, 10);
    if (isNaN(caseId)) {
      return NextResponse.json({ error: "Invalid case id" }, { status: 400 });
    }

    const { parameterIds } = reorderBodySchema.parse(await request.json());
    await auditedEnhancedTransaction(session, (tx) =>
      reorderParametersInTransaction(tx, caseId, parameterIds, {
        id: session.user.id,
        name: session.user.name,
        email: session.user.email,
      })
    );
    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof ZodError) {
      return NextResponse.json(
        { error: "Validation failed", details: err.issues },
        { status: 400 }
      );
    }
    if (err instanceof UnknownParametersError) {
      return NextResponse.json(
        { error: "Parameter not found" },
        { status: 404 }
      );
    }
    if (isAccessPolicyError(err) || isNotFoundError(err)) {
      return NextResponse.json(
        {
          error: "You do not have permission to edit this test case.",
          code: "FORBIDDEN",
        },
        { status: 403 }
      );
    }
    console.error("[parameters PUT]", err);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}

export const PUT = withRequestRouting(handlePUT);
