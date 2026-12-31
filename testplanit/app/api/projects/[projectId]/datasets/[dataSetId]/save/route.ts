import type { TxClient } from "~/lib/zenstack";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod/v4";

import { getEnhancedDb } from "~/lib/auth/utils";
import { isAccessPolicyError, isNotFoundError } from "~/lib/utils/errors";
import { baseDb } from "~/lib/db";
import {
  SENSITIVE_FLAG_CODE,
  SENSITIVE_FLAG_MESSAGE,
  hasMaskedValue,
} from "~/lib/services/parameterRedaction";
import { sensitiveColumnsByDataSet } from "~/lib/services/sensitiveColumns";
import { userCanReadSensitiveInProject } from "~/lib/services/sensitiveValuesAccess";
import {
  sharedDatasetSaveSchema,
  type SharedDatasetParameter,
} from "~/lib/schemas/sharedDatasetSaveSchema";
import { captureAuditEvent } from "~/lib/services/auditLog";
import {
  cleanSharedRows,
  columnsFromRows,
  DatasetChangedError,
  lockForSave,
  renameMappedColumns,
  replaceLiveRows,
} from "~/lib/services/sharedDatasetSave";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

/**
 * Saves a shared dataset: writes an immutable `DataSetVersion`, points the
 * dataset at it, and makes the live rows match it.
 *
 * A dataset without versions first gets a version 1 that holds its rows as
 * they were, so the first save writes versions 1 and 2. A save based on a
 * version that is no longer the newest is refused with 409.
 *
 * The dataset of a single case is not versioned; its rows are edited in place.
 */

async function handlePOST(
  request: NextRequest,
  {
    params,
  }: {
    params: Promise<{ projectId: string; dataSetId: string }>;
  }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { projectId: projectIdParam, dataSetId: dataSetIdParam } =
      await params;
    const projectId = parseInt(projectIdParam, 10);
    const dataSetId = parseInt(dataSetIdParam, 10);
    if (isNaN(projectId) || isNaN(dataSetId)) {
      return NextResponse.json(
        { error: "Invalid project or dataset id" },
        { status: 400 }
      );
    }

    const body = await request.json();
    const payload = sharedDatasetSaveSchema.parse(body);

    const db = await getEnhancedDb(session);

    // Verify the dataset exists, belongs to the project, and is shared.
    // The enhanced client enforces SharedSteps canAddEdit / canDelete
    // for the write inside the transaction; this read happens through
    // the same enhanced client so cross-project reads are denied first.
    const dataset = await db.dataSet.findFirst({
      where: { id: dataSetId, projectId, isDeleted: false },
      select: { id: true, isShared: true },
    });
    if (!dataset) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    if (!dataset.isShared) {
      return NextResponse.json(
        {
          error:
            "Owner datasets are not versioned through this endpoint; use the inline-edit path.",
        },
        { status: 422 }
      );
    }

    // A viewer without the read-sensitive grant is shown the mask in place
    // of sensitive values. Rows of a version carry no identity to match a
    // returned mask to the value it stands for, so a payload that still
    // holds one is refused instead of saved.
    const maySeeSensitive = await userCanReadSensitiveInProject({
      userId: session.user.id,
      projectId,
      area: "TestCaseRestrictedFields",
    });
    if (
      !maySeeSensitive &&
      payload.rowsJson.some((row) => hasMaskedValue(row.valuesJson))
    ) {
      return NextResponse.json(
        {
          error:
            "This dataset has sensitive values you are not permitted to read, so they are masked and cannot be saved. Enter the values, or ask someone who can read them to save the change.",
          code: "SENSITIVE_VALUES_MASKED",
        },
        { status: 422 }
      );
    }

    // A column stops being sensitive, under its own name or a new one, only
    // through a save by someone who is shown its values.
    if (!maySeeSensitive && payload.parametersJson) {
      const flagged =
        (await sensitiveColumnsByDataSet(baseDb as never, [dataSetId])).get(
          dataSetId
        ) ?? new Set<string>();
      const unmasks = payload.parametersJson.some(
        (column) =>
          column.sensitive !== true &&
          (flagged.has(column.name) ||
            (column.renamedFrom !== undefined &&
              flagged.has(column.renamedFrom)))
      );
      if (unmasks) {
        return NextResponse.json(
          { error: SENSITIVE_FLAG_MESSAGE, code: SENSITIVE_FLAG_CODE },
          { status: 403 }
        );
      }
    }

    const { rows: cleanedRows, errors } = cleanSharedRows(
      payload.parametersJson ?? [],
      payload.rowsJson
    );
    if (payload.parametersJson && errors.length > 0) {
      return NextResponse.json(
        { error: "Validation failed", code: "INVALID_ROWS", errors },
        { status: 422 }
      );
    }

    const result = await db.$transaction(async (tx: TxClient) => {
      const current = await lockForSave(tx, dataSetId, payload.baseVersion);
      const latest =
        current === null
          ? null
          : await tx.dataSetVersion.findFirst({
              where: { dataSetId, version: current },
              select: { parametersJson: true },
            });
      const latestColumns = Array.isArray(latest?.parametersJson)
        ? (latest.parametersJson as unknown as SharedDatasetParameter[])
        : null;

      if (current === null) {
        // The state before the first save becomes version 1. Read without the
        // mask: it has to hold the real values whoever saves first.
        const liveRows = await baseDb.dataSetRow.findMany({
          where: { dataSetId, isDeleted: false },
          orderBy: { rowIndex: "asc" },
          select: { label: true, valuesJson: true },
        });
        await tx.dataSetVersion.create({
          data: {
            dataSetId,
            version: 1,
            parametersJson: columnsFromRows(liveRows) as never,
            rowsJson: liveRows.map((row) => ({
              label: row.label,
              valuesJson: row.valuesJson ?? {},
            })) as never,
            rowCount: liveRows.length,
            createdById: session.user.id,
          },
        });
      }
      const nextVersion = (current ?? 1) + 1;

      const renames = new Map<string, string>();
      const columns = (
        payload.parametersJson ??
        latestColumns ??
        columnsFromRows(payload.rowsJson)
      ).map(({ renamedFrom, ...column }) => {
        if (renamedFrom !== undefined && renamedFrom !== column.name) {
          renames.set(renamedFrom, column.name);
        }
        return column;
      });
      const rows = payload.parametersJson ? cleanedRows : payload.rowsJson;

      const newVersion = await tx.dataSetVersion.create({
        data: {
          dataSetId,
          version: nextVersion,
          parametersJson: columns as never,
          rowsJson: rows.map((row) => ({
            label: row.label ?? null,
            valuesJson: row.valuesJson,
          })) as never,
          rowCount: rows.length,
          createdById: session.user.id,
        },
        select: { id: true, version: true, rowCount: true },
      });

      await tx.dataSet.update({
        where: { id: dataSetId },
        data: { version: nextVersion },
      });
      await replaceLiveRows(tx, dataSetId, rows);
      await renameMappedColumns(tx, dataSetId, renames);

      return {
        dataSetVersionId: newVersion.id,
        version: newVersion.version,
        rowCount: newVersion.rowCount,
        backfilledV1: current === null,
      };
    });

    captureAuditEvent({
      action: "UPDATE",
      entityType: "DataSet",
      entityId: String(dataSetId),
      projectId,
      userId: session.user.id,
      metadata: {
        newVersion: result.version,
        rowCount: result.rowCount,
        branchedFromVersionId: payload.branchedFromVersionId ?? null,
        backfilledV1: result.backfilledV1,
      },
    }).catch(() => {
      // Audit is best-effort.
    });

    return NextResponse.json({
      ok: true,
      version: result.version,
      dataSetVersionId: result.dataSetVersionId,
      rowCount: result.rowCount,
    });
  } catch (err) {
    if (err instanceof DatasetChangedError) {
      return NextResponse.json(
        { error: err.message, code: "VERSION_CONFLICT", version: err.version },
        { status: 409 }
      );
    }
    if (err instanceof ZodError) {
      return NextResponse.json(
        { error: "Validation failed", details: err.issues },
        { status: 422 }
      );
    }
    // The access rules refuse the write for a user who may open the dataset
    // but not edit it, by rejecting it or by hiding the rows from the
    // statement (which then finds nothing); say so, not "Internal error".
    if (isAccessPolicyError(err) || isNotFoundError(err)) {
      return NextResponse.json(
        {
          error: "You do not have permission to edit this dataset.",
          code: "FORBIDDEN",
        },
        { status: 403 }
      );
    }
    console.error("[shared-dataset save POST]", err);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}

export const POST = withRequestRouting(handlePOST);
