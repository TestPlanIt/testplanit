import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod/v4";

import { auditedEnhancedTransaction } from "~/lib/audit/auditedTransaction";
import { parameterUpdateSchema } from "~/lib/schemas/parameterSchema";
import {
  ParameterNameInUseError,
  softDeleteParameterInTransaction,
  updateParameterInTransaction,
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
 * Phase 2 Plan 02-02 — PATCH /api/repository/cases/[caseId]/parameters/[paramId]
 *
 * Updates a TestCaseParameter (partial). When the `name` field changes,
 * `updateParameterInTransaction` invokes `rewriteParameterReferences` to
 * atomically rewrite every Tiptap step JSON reference and DataSet row key
 * inside the same `$transaction` (PARAM-05 atomic rename).
 */
async function handlePATCH(
  request: NextRequest,
  { params }: { params: Promise<{ caseId: string; paramId: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { caseId: caseIdParam, paramId: paramIdParam } = await params;
    const caseId = parseInt(caseIdParam, 10);
    const paramId = parseInt(paramIdParam, 10);
    if (isNaN(caseId) || isNaN(paramId)) {
      return NextResponse.json({ error: "Invalid id" }, { status: 400 });
    }

    const body = await request.json();
    const data = parameterUpdateSchema.parse(body);

    const result = await auditedEnhancedTransaction(session, async (tx) => {
      return updateParameterInTransaction(tx, caseId, paramId, data, {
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
    console.error("[parameters PATCH]", err);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}

export const PATCH = withRequestRouting(handlePATCH);

/**
 * Phase 2 Plan 02-02 — DELETE /api/repository/cases/[caseId]/parameters/[paramId]
 *
 * Soft-deletes the parameter. Per `feedback_soft_delete`, NEVER hard delete.
 * The helper bumps version + updates hasParameters (which recomputes false
 * if this was the last non-deleted param).
 */
async function handleDELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ caseId: string; paramId: string }> }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { caseId: caseIdParam, paramId: paramIdParam } = await params;
    const caseId = parseInt(caseIdParam, 10);
    const paramId = parseInt(paramIdParam, 10);
    if (isNaN(caseId) || isNaN(paramId)) {
      return NextResponse.json({ error: "Invalid id" }, { status: 400 });
    }

    await auditedEnhancedTransaction(session, async (tx) => {
      await softDeleteParameterInTransaction(tx, caseId, paramId, {
        id: session.user.id,
        name: session.user.name,
        email: session.user.email,
      });
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    if (isAccessPolicyError(err) || isNotFoundError(err)) {
      return NextResponse.json(
        {
          error: "You do not have permission to edit this test case.",
          code: "FORBIDDEN",
        },
        { status: 403 }
      );
    }
    console.error("[parameters DELETE]", err);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}

export const DELETE = withRequestRouting(handleDELETE);
