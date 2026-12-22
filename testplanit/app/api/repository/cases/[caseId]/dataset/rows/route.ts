import type { DbClient, TxClient } from "~/lib/zenstack";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { z, ZodError } from "zod/v4";

import { getEnhancedDb } from "~/lib/auth/utils";
import { isAccessPolicyError, isNotFoundError } from "~/lib/utils/errors";
import { withoutMaskedValues } from "~/lib/services/parameterRedaction";
import { userCanReadSensitiveInProject } from "~/lib/services/sensitiveValuesAccess";
import { isUniqueConstraintError } from "~/lib/utils/errors";
import {
  assertRowsFit,
  nextRowIndex,
  reorderRows,
  TooManyDatasetRowsError,
  UnknownDatasetRowsError,
} from "~/lib/services/datasetRows";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

/**
 * Phase 2 Plan 02-02 — Dataset row mutations (auto-save model).
 *
 * Each method scopes by the case's `projectId` (Phase 1 carry-forward
 * gap closure). Soft-delete only — never `dataSetRow.delete()`.
 *
 * Row mutations do NOT bump the test-case version (CONTEXT.md Decision 4:
 * dataset rows are not part of the schema invariant; only parameter
 * schema changes bump the version).
 */

/**
 * A user who may open the test case but not edit its dataset is told so. The
 * access rules refuse the write; without this the refusal would surface as an
 * unexplained server error.
 */
const DATASET_EDIT_FORBIDDEN =
  "You do not have permission to edit this dataset.";

/**
 * The access rules refuse a write in one of two ways: they reject it outright,
 * or, for an update or delete, they hide the row from the statement so it
 * reports nothing found. Each handler has already read the row it writes, so
 * a "not found" from the write itself is that refusal.
 */
const isWriteRefused = (err: unknown) =>
  isAccessPolicyError(err) || isNotFoundError(err);

const rowCreateBodySchema = z.object({
  label: z.string().nullable().optional(),
  rowIndex: z.number().int().optional(),
  valuesJson: z.record(z.string(), z.unknown()),
});

const rowPatchBodySchema = z.object({
  rowId: z.number().int(),
  label: z.string().nullable().optional(),
  rowIndex: z.number().int().optional(),
  valuesJson: z.record(z.string(), z.unknown()).optional(),
});

const rowReorderBodySchema = z.object({
  rowIds: z.array(z.number().int()).min(1),
});

const rowDeleteBodySchema = z.object({
  rowIds: z.array(z.number().int()).min(1),
});

async function resolveCaseAndDataset(
  db: DbClient,
  caseId: number
): Promise<{
  testCase: { id: number; projectId: number } | null;
  dataset: { id: number; projectId: number } | null;
}> {
  const testCase = await db.repositoryCases.findFirst({
    where: { id: caseId, isDeleted: false },
    select: { id: true, projectId: true },
  });
  if (!testCase) return { testCase: null, dataset: null };

  const dataset = await db.dataSet.findFirst({
    where: {
      ownerCaseId: caseId,
      projectId: testCase.projectId,
      isDeleted: false,
    },
    select: { id: true, projectId: true },
  });
  return { testCase, dataset };
}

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
    const data = rowCreateBodySchema.parse(body);

    const db = await getEnhancedDb(session);
    const { testCase, dataset } = await resolveCaseAndDataset(db, caseId);
    if (!testCase) {
      return NextResponse.json({ error: "Case not found" }, { status: 404 });
    }
    if (!dataset) {
      return NextResponse.json(
        { error: "Dataset not attached to case" },
        { status: 404 }
      );
    }

    const maySeeSensitive = await userCanReadSensitiveInProject({
      userId: session.user.id,
      projectId: dataset.projectId,
      area: "TestCaseRestrictedFields",
    });

    await assertRowsFit(db, dataset.id, 1);

    // Compute-then-insert with retry. Aggregate + create is not atomic,
    // so two concurrent POSTs (e.g. a rapid double-click on "Add row")
    // both observe the same `max.rowIndex` and race the unique
    // constraint `@@unique([dataSetId, rowIndex])`. When the constraint
    // fires (P2002), re-read max and try again with a fresh rowIndex.
    // A small bounded retry is enough — by the time we retry, the other
    // insert has committed and the new max reflects it. The caller can
    // still pass an explicit `rowIndex` to opt out of auto-assignment.
    let created: any = null;
    let lastErr: any = null;
    const RETRY_BUDGET = 5;
    for (let attempt = 0; attempt < RETRY_BUDGET; attempt++) {
      let rowIndex = data.rowIndex;
      if (rowIndex === undefined) {
        rowIndex = (await nextRowIndex(db, dataset.id)) + attempt;
      }

      try {
        created = await db.dataSetRow.create({
          data: {
            dataSetId: dataset.id,
            label: data.label ?? null,
            rowIndex,
            valuesJson: (maySeeSensitive
              ? data.valuesJson
              : withoutMaskedValues(data.valuesJson)) as never,
          },
        });
        lastErr = null;
        break;
      } catch (e: any) {
        // Caller-supplied rowIndex collisions are programmer errors —
        // surface them rather than silently retrying with a different
        // index than the caller asked for.
        if (data.rowIndex !== undefined) throw e;
        if (!isUniqueConstraintError(e)) throw e;
        lastErr = e;
        // fall through to retry with next attempt
      }
    }
    if (!created) {
      throw lastErr ?? new Error("Failed to insert dataset row");
    }
    return NextResponse.json({ row: created });
  } catch (err) {
    if (err instanceof TooManyDatasetRowsError) {
      return NextResponse.json({ error: err.message }, { status: 422 });
    }
    if (err instanceof ZodError) {
      return NextResponse.json(
        { error: "Validation failed", details: err.issues },
        { status: 400 }
      );
    }
    if (isWriteRefused(err)) {
      return NextResponse.json(
        { error: DATASET_EDIT_FORBIDDEN, code: "FORBIDDEN" },
        { status: 403 }
      );
    }
    console.error("[dataset rows POST]", err);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}

export const POST = withRequestRouting(handlePOST);

async function handlePATCH(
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
    const data = rowPatchBodySchema.parse(body);

    const db = await getEnhancedDb(session);
    const { testCase, dataset } = await resolveCaseAndDataset(db, caseId);
    if (!testCase || !dataset) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    // Confirm row belongs to this dataset (cross-project leak prevention).
    const existing = await db.dataSetRow.findFirst({
      where: {
        id: data.rowId,
        dataSetId: dataset.id,
        isDeleted: false,
      },
    });
    if (!existing) {
      return NextResponse.json({ error: "Row not found" }, { status: 404 });
    }

    const maySeeSensitive =
      data.valuesJson !== undefined &&
      (await userCanReadSensitiveInProject({
        userId: session.user.id,
        projectId: dataset.projectId,
        area: "TestCaseRestrictedFields",
      }));

    const updated = await db.$transaction(async (tx: TxClient) => {
      const updateData: Record<string, unknown> = {};
      if (data.label !== undefined) updateData.label = data.label;
      if (data.rowIndex !== undefined) updateData.rowIndex = data.rowIndex;
      if (data.valuesJson !== undefined) {
        // Partial-merge so editing one cell does not erase the others. The
        // row is locked for it: two cells saved at the same moment would
        // otherwise both start from the values without the other's change.
        // Raw SQL also reads the stored values without the mask this viewer's
        // own read of the row may carry, and a mask sent back for a cell the
        // viewer did not change leaves that cell as stored.
        const [stored] = await tx.$queryRaw<Array<{ valuesJson: unknown }>>`
          SELECT "valuesJson" FROM "DataSetRow"
           WHERE id = ${existing.id}
             FOR UPDATE
        `;
        updateData.valuesJson = {
          ...((stored?.valuesJson ?? {}) as Record<string, unknown>),
          ...(maySeeSensitive
            ? data.valuesJson
            : withoutMaskedValues(data.valuesJson)),
        };
      }
      return tx.dataSetRow.update({
        where: { id: data.rowId },
        data: updateData,
      });
    });
    return NextResponse.json({ row: updated });
  } catch (err) {
    if (err instanceof ZodError) {
      return NextResponse.json(
        { error: "Validation failed", details: err.issues },
        { status: 400 }
      );
    }
    if (isWriteRefused(err)) {
      return NextResponse.json(
        { error: DATASET_EDIT_FORBIDDEN, code: "FORBIDDEN" },
        { status: 403 }
      );
    }
    console.error("[dataset rows PATCH]", err);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}

export const PATCH = withRequestRouting(handlePATCH);

/** Puts the rows sent in the order sent, in one transaction. */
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

    const { rowIds } = rowReorderBodySchema.parse(await request.json());

    const db = await getEnhancedDb(session);
    const { testCase, dataset } = await resolveCaseAndDataset(db, caseId);
    if (!testCase || !dataset) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    await db.$transaction((tx: TxClient) =>
      reorderRows(tx, dataset.id, rowIds)
    );
    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof ZodError) {
      return NextResponse.json(
        { error: "Validation failed", details: err.issues },
        { status: 400 }
      );
    }
    if (err instanceof UnknownDatasetRowsError) {
      return NextResponse.json({ error: "Row not found" }, { status: 404 });
    }
    if (isWriteRefused(err)) {
      return NextResponse.json(
        { error: DATASET_EDIT_FORBIDDEN, code: "FORBIDDEN" },
        { status: 403 }
      );
    }
    console.error("[dataset rows PUT]", err);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}

export const PUT = withRequestRouting(handlePUT);

async function handleDELETE(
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
    const data = rowDeleteBodySchema.parse(body);

    const db = await getEnhancedDb(session);
    const { testCase, dataset } = await resolveCaseAndDataset(db, caseId);
    if (!testCase || !dataset) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const live = {
      id: { in: data.rowIds },
      dataSetId: dataset.id,
      isDeleted: false,
    };
    const deleted = await db.$transaction(async (tx: TxClient) =>
      // Soft-delete only — feedback_soft_delete invariant.
      tx.dataSetRow.updateMany({ where: live, data: { isDeleted: true } })
    );

    // The access rules hide rows the user may not edit from an updateMany,
    // which then changes nothing and raises no error. Rows this user can
    // still read after it were refused, not already gone.
    if (deleted.count === 0) {
      const refused = await db.dataSetRow.findFirst({
        where: live,
        select: { id: true },
      });
      if (refused) {
        return NextResponse.json(
          { error: DATASET_EDIT_FORBIDDEN, code: "FORBIDDEN" },
          { status: 403 }
        );
      }
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof ZodError) {
      return NextResponse.json(
        { error: "Validation failed", details: err.issues },
        { status: 400 }
      );
    }
    if (isWriteRefused(err)) {
      return NextResponse.json(
        { error: DATASET_EDIT_FORBIDDEN, code: "FORBIDDEN" },
        { status: 403 }
      );
    }
    console.error("[dataset rows DELETE]", err);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}

export const DELETE = withRequestRouting(handleDELETE);
