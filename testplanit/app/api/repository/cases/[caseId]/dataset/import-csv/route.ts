import type { TxClient } from "~/lib/zenstack";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { z, ZodError } from "zod/v4";

import { getEnhancedDb } from "~/lib/auth/utils";
import { baseDb } from "~/lib/db";
import { auditedEnhancedTransaction } from "~/lib/audit/auditedTransaction";
import {
  buildRowSchemaFromParameters,
  CSV_LABEL_TARGET,
  CSV_SKIP_TARGET,
  type ParameterShape,
} from "~/lib/schemas/datasetRowSchema";
import { captureAuditEvent } from "~/lib/services/auditLog";
import {
  assertRowsFit,
  nextRowIndex,
  TooManyDatasetRowsError,
} from "~/lib/services/datasetRows";
import { updateHasParameters } from "~/lib/services/parameterMaintenance";
import { userCanAddEditArea } from "~/lib/services/projectPermissions";
import { sensitiveColumnsByDataSet } from "~/lib/services/sensitiveColumns";
import { userCanReadSensitiveInProject } from "~/lib/services/sensitiveValuesAccess";
import { isAccessPolicyError } from "~/lib/utils/errors";
import { lookupColumn, lookupOptions } from "~/lib/utils/lookupOptions";
import { authOptions } from "~/server/auth";
import { ApplicationArea } from "~/zenstack/models";
import { withRequestRouting } from "~/lib/db/requestRouting";

/**
 * Phase 2 Plan 02-02 — CSV import wizard final commit.
 *
 * Atomicity contract (locked by RESEARCH.md HOW Q10):
 *   1. Build a per-row Zod schema from the case's parameter set (resolving
 *      SELECT lookup datasets cross-project-filtered).
 *   2. Apply the user's mapping (csvHeader -> paramName) to every CSV row.
 *   3. Validate every mapped row against the row schema BEFORE any DB write.
 *      If ANY row fails, return 400 with per-row error list — no commit.
 *   4. Open a single $transaction:
 *      - Resolve / create the dataset (via case.projectId scope).
 *      - Replace mode: soft-delete existing non-deleted rows.
 *      - Insert each validated row.
 *      - Invoke updateHasParameters(caseId, tx) to keep the helper-invocation
 *        invariant uniform across all dataset/parameter mutation paths
 *        (no-op for hasParameters since rows don't change parameter count,
 *        but enforces the call-site discipline going forward).
 */

const importCsvBodySchema = z.object({
  mode: z.enum(["replace", "append"]),
  mapping: z.record(z.string(), z.string()),
  rows: z.array(z.record(z.string(), z.unknown())),
});

const MAX_BODY_BYTES = 5 * 1024 * 1024;
const INSERT_BATCH = 500;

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

    // Defensive 5 MB cap on serialized body. Next.js's default body limit
    // is enforced by the runtime; this is the application-layer guard.
    const serialized = JSON.stringify(body);
    if (serialized.length > MAX_BODY_BYTES) {
      return NextResponse.json(
        { error: "Payload too large (5 MB cap)" },
        { status: 413 }
      );
    }

    const data = importCsvBodySchema.parse(body);

    const db = await getEnhancedDb(session);

    const testCase = await db.repositoryCases.findFirst({
      where: { id: caseId, isDeleted: false },
      select: { id: true, projectId: true, name: true },
    });
    if (!testCase) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    // The answer names the cells that do not fit: only for a dataset editor.
    if (
      !(await userCanAddEditArea(
        session.user.id,
        testCase.projectId,
        ApplicationArea.Datasets
      ))
    ) {
      return NextResponse.json(
        {
          error: "You do not have permission to edit this dataset.",
          code: "FORBIDDEN",
        },
        { status: 403 }
      );
    }
    const maySeeSensitive = await userCanReadSensitiveInProject({
      userId: session.user.id,
      projectId: testCase.projectId,
      area: "TestCaseRestrictedFields",
    });

    const parameters = await db.testCaseParameter.findMany({
      where: { testCaseId: caseId, isDeleted: false },
      select: {
        name: true,
        type: true,
        required: true,
        allowedValuesJson: true,
        lookupDataSetId: true,
      },
    });

    // Reject up front if any required parameter is missing from the mapping.
    const mappedTargets = new Set(
      Object.values(data.mapping).filter(
        (v) => v !== CSV_SKIP_TARGET && v !== CSV_LABEL_TARGET
      )
    );
    const missingRequired = parameters
      .filter((p: { name: string; required: boolean }) => p.required)
      .map((p: { name: string }) => p.name)
      .filter((n: string) => !mappedTargets.has(n));
    if (missingRequired.length > 0) {
      return NextResponse.json(
        {
          error: "Required parameters missing from mapping",
          missing: missingRequired,
        },
        { status: 400 }
      );
    }

    // Resolve lookup-dataset SELECT options (cross-project filter applies).
    const enrichedParams: ParameterShape[] = await Promise.all(
      parameters.map(
        async (p: {
          name: string;
          type: "STRING" | "INTEGER" | "BOOLEAN" | "SELECT";
          required: boolean;
          allowedValuesJson: unknown;
          lookupDataSetId: number | null;
        }) => {
          if (p.type === "SELECT" && p.lookupDataSetId) {
            const lookup = await db.dataSet.findFirst({
              where: {
                id: p.lookupDataSetId,
                projectId: testCase.projectId,
                isDeleted: false,
              },
              select: { id: true },
            });
            // The option values, read without the mask a viewer's own read
            // of the rows may carry: they are compared with the imported
            // cells, not shown.
            const source = lookup && {
              rows: await baseDb.dataSetRow.findMany({
                where: { dataSetId: lookup.id, isDeleted: false },
                orderBy: { rowIndex: "asc" },
                select: { valuesJson: true },
              }),
              versions: await baseDb.dataSetVersion.findMany({
                where: { dataSetId: lookup.id },
                orderBy: { version: "desc" },
                take: 1,
                select: { parametersJson: true },
              }),
            };
            // Not compared with a sensitive column the caller is not shown.
            const column = lookupColumn(p.name, source);
            const hidden =
              !maySeeSensitive &&
              lookup !== null &&
              column !== undefined &&
              (await sensitiveColumnsByDataSet(baseDb as never, [lookup.id]))
                .get(lookup.id)
                ?.has(column) === true;
            const lookupAllowedValues = hidden
              ? []
              : lookupOptions(p.name, source);
            return {
              name: p.name,
              type: p.type,
              required: p.required,
              lookupAllowedValues,
            };
          }
          return {
            name: p.name,
            type: p.type,
            required: p.required,
            allowedValuesJson: p.allowedValuesJson,
          };
        }
      )
    );

    const rowSchema = buildRowSchemaFromParameters(enrichedParams);

    // A cell that is not one of a lookup dataset's values is reported
    // without the list of values: the validator's own message names every
    // allowed value, and those are rows the caller may not be able to read.
    const lookupBacked = new Set(
      enrichedParams
        .filter((p) => Array.isArray(p.lookupAllowedValues))
        .map((p) => p.name)
    );
    const reportable = (issues: readonly { path: PropertyKey[] }[]) =>
      issues.map((issue) =>
        lookupBacked.has(String(issue.path[0]))
          ? {
              code: "invalid_value",
              path: issue.path,
              message: "Not one of the lookup dataset's values",
            }
          : issue
      );

    // Validate every row BEFORE the transaction.
    const errors: { rowIndex: number; issues: unknown[] }[] = [];
    const validatedRows: {
      label: string | null;
      values: Record<string, unknown>;
    }[] = [];
    const labelHeader = Object.keys(data.mapping).find(
      (header) => data.mapping[header] === CSV_LABEL_TARGET
    );

    data.rows.forEach((csvRow, idx) => {
      const mapped: Record<string, unknown> = {};
      for (const [csvHeader, target] of Object.entries(data.mapping)) {
        if (target === CSV_SKIP_TARGET || target === CSV_LABEL_TARGET) continue;
        mapped[target] = csvRow[csvHeader];
      }
      const result = rowSchema.safeParse(mapped);
      if (!result.success) {
        errors.push({ rowIndex: idx, issues: reportable(result.error.issues) });
      } else {
        const label =
          labelHeader === undefined
            ? ""
            : String(csvRow[labelHeader] ?? "").trim();
        validatedRows.push({
          label: label || null,
          values: result.data as Record<string, unknown>,
        });
      }
    });

    if (errors.length > 0) {
      return NextResponse.json(
        { error: "Validation failed", errors },
        { status: 400 }
      );
    }

    // Atomic commit.
    const result = await auditedEnhancedTransaction(
      session,
      async (tx: TxClient) => {
        let dataset = await tx.dataSet.findFirst({
          where: {
            ownerCaseId: caseId,
            projectId: testCase.projectId,
            isDeleted: false,
          },
        });
        if (!dataset) {
          dataset = await tx.dataSet.create({
            data: {
              name: `${testCase.name} dataset`,
              ownerCaseId: caseId,
              projectId: testCase.projectId,
              isShared: false,
              createdById: session.user.id,
            },
          });

          captureAuditEvent({
            action: "CREATE",
            entityType: "DataSet",
            entityId: String(dataset.id),
            entityName: dataset.name,
            projectId: testCase.projectId,
            userId: session.user.id,
            metadata: {
              isShared: false,
              ownerCaseId: caseId,
              source: "csv-import",
            },
          }).catch(() => {
            // Audit is best-effort.
          });
        }

        if (data.mode === "replace") {
          await tx.dataSetRow.updateMany({
            where: { dataSetId: dataset.id, isDeleted: false },
            data: { isDeleted: true },
          });
        }
        await assertRowsFit(tx, dataset.id, validatedRows.length);
        const startIndex = await nextRowIndex(tx, dataset.id);

        const dataSetId = dataset.id;
        for (let from = 0; from < validatedRows.length; from += INSERT_BATCH) {
          await tx.dataSetRow.createMany({
            data: validatedRows
              .slice(from, from + INSERT_BATCH)
              .map((row, i) => ({
                dataSetId,
                label: row.label,
                rowIndex: startIndex + from + i,
                valuesJson: row.values as never,
              })),
          });
        }

        // Helper-invocation invariant: even though dataset row writes do not
        // change `hasParameters`, calling the helper here keeps the discipline
        // uniform across every parameter/dataset mutation path.
        await updateHasParameters(caseId, tx);

        return { datasetId: dataset.id, created: validatedRows.length };
      }
    );

    return NextResponse.json({ success: true, ...result });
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
    if (isAccessPolicyError(err)) {
      return NextResponse.json(
        {
          error: "You do not have permission to edit this dataset.",
          code: "FORBIDDEN",
        },
        { status: 403 }
      );
    }
    console.error("[dataset import-csv POST]", err);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}

export const POST = withRequestRouting(handlePOST);
