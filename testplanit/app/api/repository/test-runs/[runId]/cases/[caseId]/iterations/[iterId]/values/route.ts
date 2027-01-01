import type { JsonValue } from "@zenstackhq/orm";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";

import { getEnhancedDb } from "~/lib/auth/utils";
import { updateAuditContext } from "~/lib/auditContext";
import { auditedTransaction } from "~/lib/audit/auditedTransaction";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { baseDb } from "~/lib/db";
import { isRecordId } from "~/lib/recordKey";
import {
  sensitiveNamesByRunCase,
  withSensitiveNames,
} from "~/lib/services/sensitiveColumns";
import {
  buildIterationOverrideSchema,
  type OverrideParameterSchemaEntry,
} from "~/lib/schemas/iterationOverrideSchema";
import { captureAuditEvent } from "~/lib/services/auditLog";
import { userCanMutateResults } from "~/lib/services/resultGuards";
import {
  redactValues,
  withoutMaskedValues,
  type ParameterSchemaEntry,
} from "~/lib/services/parameterRedaction";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { userCanReadSensitiveInProject } from "~/lib/services/sensitiveValuesAccess";

/**
 * Phase 3 Wave 5 (Task 12) — Iteration values override endpoint.
 *
 * PATCH /api/repository/test-runs/[runId]/cases/[caseId]/iterations/[iterId]/values
 *
 * Updates `TestRunCaseIteration.valuesJson` for a single iteration. The
 * snapshot (`TestRunCaseDataSetSnapshot.rowsJson`) is NEVER modified — it
 * remains the immutable audit trail of the iteration's original input.
 *
 * Audit emission is post-commit, fire-and-forget. `before` (the values of
 * the snapshot row) and `after` (the new values) hold the mask for sensitive
 * values, whoever makes the change.
 */

const bodySchema = z.object({
  values: z.record(z.string(), z.unknown()),
});

/**
 * Resolves whether the viewer can read sensitive parameter values on this
 * iteration's redacted snapshot rows. Test-run-result restricted fields
 * live under the `TestRunResultRestrictedFields` ApplicationArea — gate the
 * `canReadSensitive` check on that area only so a role with the grant on,
 * for example, `TestCaseRestrictedFields` does not also unlock iteration
 * values. System admins always pass.
 */
async function resolveCanReadSensitive(
  userId: string,
  projectId: number
): Promise<boolean> {
  return userCanReadSensitiveInProject({
    userId,
    projectId,
    area: "TestRunResultRestrictedFields",
  });
}

const isValues = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseSnapshotParameters(
  value: unknown
): OverrideParameterSchemaEntry[] {
  if (!Array.isArray(value)) return [];
  const out: OverrideParameterSchemaEntry[] = [];
  for (const entry of value) {
    if (
      entry &&
      typeof entry === "object" &&
      !Array.isArray(entry) &&
      typeof (entry as Record<string, unknown>).name === "string"
    ) {
      const e = entry as Record<string, unknown>;
      const type = e.type;
      if (
        type !== "STRING" &&
        type !== "INTEGER" &&
        type !== "BOOLEAN" &&
        type !== "SELECT"
      ) {
        continue;
      }
      out.push({
        name: String(e.name),
        type,
        required: e.required !== false,
        sensitive: e.sensitive === true,
        allowedValues: Array.isArray(e.allowedValuesJson)
          ? (e.allowedValuesJson as unknown[])
              .filter((v) => typeof v === "string")
              .map((v) => v as string)
          : Array.isArray(e.allowedValues)
            ? (e.allowedValues as unknown[])
                .filter((v) => typeof v === "string")
                .map((v) => v as string)
            : null,
      });
    }
  }
  return out;
}

function toAuditSchema(
  entries: OverrideParameterSchemaEntry[]
): ParameterSchemaEntry[] {
  return entries.map((e) => ({
    name: e.name,
    sensitive: e.sensitive === true,
  }));
}

const handlePATCH = withAuditContext(
  async (
    req: NextRequest,
    {
      params,
    }: {
      params: Promise<{ runId: string; caseId: string; iterId: string }>;
    }
  ) => {
    try {
      const session = await getServerSession(authOptions);
      if (!session?.user) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }

      updateAuditContext({ userId: session.user.id });

      const {
        runId: runIdParam,
        caseId: caseIdParam,
        iterId: iterIdParam,
      } = await params;
      const runId = Number(runIdParam);
      const caseId = Number(caseIdParam);
      const iterationId = Number(iterIdParam);
      if (![runId, caseId, iterationId].every(isRecordId)) {
        return NextResponse.json(
          { error: "Invalid path parameter" },
          { status: 400 }
        );
      }

      const body = await req.json().catch(() => null);
      const parsed = bodySchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json(
          { error: "Invalid input", details: z.treeifyError(parsed.error) },
          { status: 400 }
        );
      }

      const db = await getEnhancedDb(session);

      // Access control: enhanced DB enforces the project-level read policy on
      // TestRunCaseIteration. We additionally verify the iteration belongs to
      // the path's caseId + runId — a leak across cases would return 404, not
      // a wrong-iteration update.
      const iteration = await db.testRunCaseIteration.findFirst({
        where: {
          id: iterationId,
          testRunCaseId: caseId,
          isDeleted: false,
          testRunCase: {
            testRunId: runId,
            isDeleted: false,
            testRun: { isDeleted: false, project: { isDeleted: false } },
          },
        },
        select: {
          id: true,
          rowIndex: true,
          valuesJson: true,
          statusId: true,
          dataSetSnapshotId: true,
          testRunCase: {
            select: {
              assignedToId: true,
              testRun: {
                select: {
                  projectId: true,
                  createdById: true,
                  isCompleted: true,
                },
              },
            },
          },
        },
      });
      if (!iteration) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }

      // The values decide what a result stands for, so changing them takes
      // what recording one takes.
      const { testRun, assignedToId } = iteration.testRunCase;
      if (
        !(await userCanMutateResults(session.user.id, testRun.projectId, {
          testRunCreatedById: testRun.createdById,
          assignedToId,
        }))
      ) {
        return NextResponse.json(
          { error: "Permission denied", code: "PERMISSION_DENIED" },
          { status: 403 }
        );
      }

      // A completed run is frozen: the values a row was executed with are
      // part of its results. This route writes through the unrestricted
      // client, so the lock in the access rules does not reach it.
      if (iteration.testRunCase.testRun.isCompleted) {
        return NextResponse.json(
          {
            error: "This test run is completed and can no longer be modified",
            code: "RUN_COMPLETED",
          },
          { status: 409 }
        );
      }

      // The same goes for a row that has a result: its history shows these
      // values as the ones the result was recorded with.
      if (iteration.statusId !== null) {
        return NextResponse.json(
          {
            error:
              "This iteration has a result. Reset the result before overriding its values.",
            code: "ITERATION_HAS_RESULT",
          },
          { status: 409 }
        );
      }

      // Resolve the snapshot — parametersJson defines the validation contract.
      // Snapshot is required: an iteration without a snapshot can't validate.
      const snapshot = iteration.dataSetSnapshotId
        ? await db.testRunCaseDataSetSnapshot.findFirst({
            where: { id: iteration.dataSetSnapshotId, isDeleted: false },
            select: { parametersJson: true, rowsJson: true, snapshotAt: true },
          })
        : null;
      if (!snapshot) {
        return NextResponse.json(
          { error: "Iteration snapshot missing" },
          { status: 422 }
        );
      }

      const paramSchema = parseSnapshotParameters(snapshot.parametersJson);
      const zodSchema = buildIterationOverrideSchema(paramSchema);
      const valuesParsed = zodSchema.safeParse(parsed.data.values);
      if (!valuesParsed.success) {
        return NextResponse.json(
          {
            error: "Invalid values",
            details: z.treeifyError(valuesParsed.error),
          },
          { status: 400 }
        );
      }

      const viewerCanReadSensitive = await resolveCanReadSensitive(
        session.user.id,
        iteration.testRunCase.testRun.projectId
      );
      const snapshotRows = Array.isArray(snapshot.rowsJson)
        ? (snapshot.rowsJson as Array<Record<string, unknown>>)
        : [];
      const snapshotRow = snapshotRows[iteration.rowIndex] ?? {};

      // A viewer who was shown the mask sends it back for the values they
      // did not change; those keep what is stored.
      const entered = viewerCanReadSensitive
        ? valuesParsed.data
        : withoutMaskedValues(valuesParsed.data as Record<string, unknown>);

      // Locked and read again, without a viewer's mask: the row may have got
      // a result, or other values, since the checks above.
      const afterValues = await auditedTransaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "TestRunCaseIteration" WHERE id = ${iterationId} FOR UPDATE`;
        const current = await tx.testRunCaseIteration.findUnique({
          where: { id: iterationId },
          select: {
            valuesJson: true,
            isDeleted: true,
            statusId: true,
            dataSetSnapshot: { select: { snapshotAt: true } },
          },
        });
        if (
          !current ||
          current.isDeleted ||
          current.statusId !== null ||
          current.dataSetSnapshot?.snapshotAt.getTime() !==
            snapshot.snapshotAt.getTime()
        ) {
          return null;
        }
        // Merge: preserve any keys not in the payload (defensive against
        // partial updates from older clients).
        const next: Record<string, unknown> = {
          ...((current.valuesJson as Record<string, unknown> | null) ?? {}),
          ...entered,
        };
        await tx.testRunCaseIteration.update({
          where: { id: iterationId },
          data: { valuesJson: next as unknown as JsonValue },
        });
        // PARAM-07: snapshot is immutable. Never touch
        // TestRunCaseDataSetSnapshot.rowsJson here.
        return next;
      });
      if (!afterValues) {
        return NextResponse.json(
          {
            error:
              "This iteration changed while its values were being saved. Reload it and try again.",
            code: "ITERATION_CHANGED",
          },
          { status: 409 }
        );
      }

      // Post-commit audit emission. Best-effort — never block the response.
      // Sensitive values are masked in the audit entry whoever made the
      // change: the entry is read later by people without the grant.
      const sensitive = (
        await sensitiveNamesByRunCase(baseDb as never, [caseId])
      ).get(caseId);
      const auditSchema = withSensitiveNames(
        toAuditSchema(paramSchema),
        sensitive ?? new Set()
      );
      captureAuditEvent({
        action: "ITERATION_VALUES_OVERRIDDEN",
        entityType: "TestRunCaseIteration",
        entityId: String(iterationId),
        projectId: iteration.testRunCase.testRun.projectId,
        userId: session.user.id,
        metadata: {
          rowIndex: iteration.rowIndex,
          before: redactValues(
            isValues(snapshotRow.valuesJson)
              ? snapshotRow.valuesJson
              : snapshotRow,
            auditSchema,
            false
          ),
          after: redactValues(afterValues, auditSchema, false),
          testRunCaseId: caseId,
          testRunId: runId,
        },
      }).catch(() => {
        // Audit is best-effort.
      });

      return NextResponse.json({
        ok: true,
        iteration: {
          id: iterationId,
          valuesJson: redactValues(
            afterValues,
            auditSchema,
            viewerCanReadSensitive
          ),
        },
      });
    } catch (err) {
      console.error("[iteration values PATCH]", err);
      return NextResponse.json({ error: "Internal error" }, { status: 500 });
    }
  }
);

export const PATCH = withRequestRouting(handlePATCH);
