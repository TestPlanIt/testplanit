import { JsonNull } from "@zenstackhq/orm";
import type { JsonValue } from "@zenstackhq/orm";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";

import { getEnhancedDb } from "~/lib/auth/utils";
import { updateAuditContext } from "~/lib/auditContext";
import { auditedTransaction } from "~/lib/audit/auditedTransaction";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { baseDb } from "~/lib/db";
import {
  sensitiveNamesByRunCase,
  withSensitiveNames,
} from "~/lib/services/sensitiveColumns";
import {
  computeWorstOfStatus,
  type RollupStatus,
} from "~/lib/services/iterationRollup";
import { captureAuditEvent } from "~/lib/services/auditLog";
import {
  failsIssueOnFailureGate,
  hasMissingRequiredResultField,
  isOutcomeFlip,
  userCanMutateResults,
} from "~/lib/services/resultGuards";
import { moveRunInProgress } from "~/lib/services/runInProgress";
import { emitIterationResultRecorded } from "~/lib/webhooks/event-emitters/iterationEvents";
import { assertDependencyGateOpen } from "~/lib/services/dependencyGate";
import { isDependencyGateError, isReviewGateError } from "~/lib/utils/errors";
import {
  redactValues,
  type ParameterSchemaEntry,
} from "~/lib/services/parameterRedaction";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { completionStamp } from "~/utils/untestedStatus";

/**
 * Phase 3 Wave 5 (Task 13) — Bulk-apply-status endpoint for parameterized
 * test-run-case iterations.
 *
 * POST /api/repository/test-runs/[runId]/cases/[caseId]/iterations/bulk-skip
 *
 * (The route name is preserved for back-compat; the action is now
 * "apply any status" rather than the previously-hardcoded Skipped.)
 *
 * The caller picks the status to apply via `statusId` in the body. The
 * server validates that the status is a Test-Run-scoped status enabled
 * for the project; rejects otherwise. For each iteration:
 *   1. Writes a new TestRunResults row tied to that iteration with the
 *      chosen statusId.
 *   2. Updates the iteration's statusId / isCompleted / completedAt.
 *
 * After the per-iteration writes, recomputes the case-level rollup and
 * counters ONCE using the shared `lib/services/iterationRollup.ts` helper.
 * Emits an ITERATION_BULK_SKIPPED audit event per touched iteration after
 * commit (action name preserved for audit-log consumer compatibility).
 *
 * Atomicity: all writes happen inside a single `baseDb.$transaction`.
 */

const bodySchema = z.object({
  iterationIds: z.array(z.number().int().positive()).min(1).max(5000),
  statusId: z.number().int().positive(),
  reason: z.string().max(500).optional(),
  /** The state a run moves to with its first result. */
  inProgressStateId: z.number().int().positive().nullish(),
});

function parseAuditSchema(value: unknown): ParameterSchemaEntry[] {
  if (!Array.isArray(value)) return [];
  const out: ParameterSchemaEntry[] = [];
  for (const entry of value) {
    if (
      entry &&
      typeof entry === "object" &&
      !Array.isArray(entry) &&
      typeof (entry as Record<string, unknown>).name === "string"
    ) {
      const e = entry as Record<string, unknown>;
      out.push({
        name: String(e.name),
        sensitive: e.sensitive === true,
      });
    }
  }
  return out;
}

const handlePOST = withAuditContext(
  async (
    req: NextRequest,
    {
      params,
    }: {
      params: Promise<{ runId: string; caseId: string }>;
    }
  ) => {
    try {
      const session = await getServerSession(authOptions);
      if (!session?.user) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }

      updateAuditContext({ userId: session.user.id });

      const { runId: runIdParam, caseId: caseIdParam } = await params;
      const runId = parseInt(runIdParam, 10);
      const caseId = parseInt(caseIdParam, 10);
      if (isNaN(runId) || isNaN(caseId)) {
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

      // Verify the run-case exists and the viewer can see it via enhanced DB.
      const runCase = await db.testRunCases.findFirst({
        where: {
          id: caseId,
          testRunId: runId,
          isDeleted: false,
          testRun: { isDeleted: false, project: { isDeleted: false } },
        },
        select: {
          id: true,
          repositoryCaseId: true,
          assignedToId: true,
          testRun: {
            select: {
              projectId: true,
              createdById: true,
              isCompleted: true,
              project: {
                select: {
                  enforceCaseDependencies: true,
                  requireResultFlipJustification: true,
                  requireIssueOnFailure: true,
                  projectIntegrations: {
                    where: { isActive: true },
                    select: { id: true },
                    take: 1,
                  },
                },
              },
            },
          },
          repositoryCase: {
            select: { currentVersion: true, templateId: true },
          },
        },
      });
      if (!runCase) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }

      // Skipping records results, so it needs what recording one needs.
      if (
        !(await userCanMutateResults(
          session.user.id,
          runCase.testRun.projectId,
          {
            testRunCreatedById: runCase.testRun.createdById,
            assignedToId: runCase.assignedToId,
          }
        ))
      ) {
        return NextResponse.json(
          { error: "Permission denied", code: "PERMISSION_DENIED" },
          { status: 403 }
        );
      }

      // A completed run is frozen. The writes below run on the raw client, so
      // enforce the same lock the ZenStack policy applies to model-API writes.
      if (runCase.testRun.isCompleted) {
        return NextResponse.json(
          {
            error: "This test run is completed and can no longer be modified",
            code: "RUN_COMPLETED",
          },
          { status: 409 }
        );
      }

      // Validate the chosen status is a Test-Run-scoped status enabled for
      // the project. Statuses are admin-configured per Workflow; we don't
      // hardcode any systemName here.
      const chosenStatus = await baseDb.status.findFirst({
        where: {
          id: parsed.data.statusId,
          isEnabled: true,
          isDeleted: false,
          projects: { some: { projectId: runCase.testRun.projectId } },
          scope: { some: { scope: { name: "Test Run" } } },
        },
        select: {
          id: true,
          systemName: true,
          isSuccess: true,
          isFailure: true,
          isCompleted: true,
        },
      });
      if (!chosenStatus) {
        return NextResponse.json(
          { error: "Status not available for this project" },
          { status: 422 }
        );
      }
      const appliedStatusId = chosenStatus.id;

      // The project's rules for results hold here too. This form has no
      // result fields and no issue picker, so where those are required the
      // results have to be added one by one.
      const { project } = runCase.testRun;
      if (
        await hasMissingRequiredResultField(
          baseDb,
          runCase.repositoryCase.templateId,
          undefined
        )
      ) {
        return NextResponse.json(
          {
            error:
              "This case's template has required result fields. Add the results one by one to fill them in.",
            code: "REQUIRED_FIELDS_MISSING",
          },
          { status: 400 }
        );
      }
      if (
        failsIssueOnFailureGate({
          requireIssueOnFailure: project.requireIssueOnFailure,
          hasIssueIntegration: project.projectIntegrations.length > 0,
          statusIsFailure: chosenStatus.isFailure,
          linkedIssueCount: 0,
        })
      ) {
        return NextResponse.json(
          {
            error:
              "A failed result needs a linked issue. Add the results one by one to link it.",
            code: "ISSUE_REQUIRED",
          },
          { status: 400 }
        );
      }
      if (
        project.requireResultFlipJustification &&
        !parsed.data.reason?.trim()
      ) {
        const current = await baseDb.testRunCaseIteration.findMany({
          where: {
            id: { in: parsed.data.iterationIds },
            testRunCaseId: caseId,
            isDeleted: false,
          },
          select: {
            status: {
              select: { isSuccess: true, isFailure: true, isCompleted: true },
            },
          },
        });
        if (
          current.some(
            ({ status }) => status && isOutcomeFlip(status, chosenStatus)
          )
        ) {
          return NextResponse.json(
            {
              error:
                "A justification is required when changing the result outcome",
              code: "JUSTIFICATION_REQUIRED",
            },
            { status: 400 }
          );
        }
      }

      // Pull the snapshot's parameter schema once so the audit metadata can
      // mask the sensitive values.
      const snapshot = await db.testRunCaseDataSetSnapshot.findFirst({
        where: { testRunCaseId: caseId, isDeleted: false },
        select: { parametersJson: true },
      });
      const sensitive = (
        await sensitiveNamesByRunCase(baseDb as never, [caseId])
      ).get(caseId);
      const auditSchema = withSensitiveNames(
        parseAuditSchema(snapshot?.parametersJson),
        sensitive ?? new Set()
      );

      // Carry executedById; the user is already validated by getEnhancedDb.
      const executedById = session.user.id;

      // Per-iteration audit payload collected inside the transaction; emitted
      // after commit (best-effort, never blocks the response).
      type AuditPayload = {
        iterationId: number;
        rowIndex: number;
        redactedValues: Record<string, unknown>;
      };
      const auditPayloads: AuditPayload[] = [];

      const skippedCount = await auditedTransaction(async (tx) => {
        // Dependency gate (opt-in per project), in the same position as in
        // submit-result: a blocked case gets no result rows, iteration or not.
        if (runCase.testRun.project.enforceCaseDependencies) {
          await assertDependencyGateOpen(tx, {
            testRunId: runId,
            repositoryCaseId: runCase.repositoryCaseId,
          });
        }

        // Load and validate ownership of every requested iteration.
        const iterations = await tx.testRunCaseIteration.findMany({
          where: {
            id: { in: parsed.data.iterationIds },
            testRunCaseId: caseId,
            isDeleted: false,
          },
          select: {
            id: true,
            rowIndex: true,
            valuesJson: true,
          },
        });
        if (iterations.length === 0) return 0;

        // 1. Per-iteration writes.
        const completion = completionStamp(chosenStatus);
        const newResultIds: number[] = [];
        for (const iter of iterations) {
          const created = await tx.testRunResults.create({
            data: {
              testRunId: runId,
              testRunCaseId: caseId,
              iterationId: iter.id,
              statusId: appliedStatusId,
              notes: parsed.data.reason
                ? (parsed.data.reason as unknown as JsonValue)
                : JsonNull,
              evidence: {},
              executedById,
              attempt: 1,
              testRunCaseVersion: runCase.repositoryCase.currentVersion,
            },
            select: { id: true },
          });
          newResultIds.push(created.id);

          await tx.testRunCaseIteration.update({
            where: { id: iter.id },
            data: { statusId: appliedStatusId, ...completion },
          });

          auditPayloads.push({
            iterationId: iter.id,
            rowIndex: iter.rowIndex,
            // Masked whoever skipped: the entry is read later by people
            // without the grant.
            redactedValues: redactValues(
              (iter.valuesJson as Record<string, unknown>) ?? {},
              auditSchema,
              false
            ),
          });
          await emitIterationResultRecorded(
            {
              iterationId: iter.id,
              testRunCaseId: caseId,
              testRunId: runId,
              statusId: appliedStatusId,
              projectId: runCase.testRun.projectId,
              rowIndex: iter.rowIndex,
              redactedValues:
                auditPayloads[auditPayloads.length - 1].redactedValues,
            },
            tx,
            { actorUserId: session.user.id }
          );
        }
        if (parsed.data.inProgressStateId) {
          await moveRunInProgress(tx, {
            testRunId: runId,
            stateId: parsed.data.inProgressStateId,
            newResultIds,
            userAccess: session.user.access,
          });
        }

        // 2. Rollup recompute ONCE for the case (after all per-iter writes).
        const allIterations = await tx.testRunCaseIteration.findMany({
          where: { testRunCaseId: caseId, isDeleted: false },
          select: {
            statusId: true,
            status: {
              select: {
                id: true,
                systemName: true,
                isSuccess: true,
                isFailure: true,
                isCompleted: true,
              },
            },
          },
        });
        const allStatuses = await tx.status.findMany({
          where: { isDeleted: false },
          select: {
            id: true,
            systemName: true,
            isSuccess: true,
            isFailure: true,
            isCompleted: true,
            order: true,
          },
        });
        const statusMap = new Map<number, RollupStatus>(
          allStatuses.map((s) => [
            s.id,
            {
              id: s.id,
              systemName: s.systemName,
              isSuccess: s.isSuccess,
              isFailure: s.isFailure,
              isCompleted: s.isCompleted,
              order: s.order,
            },
          ])
        );
        const rollupStatusId = computeWorstOfStatus(
          allIterations.map((it) => ({ statusId: it.statusId })),
          statusMap
        );

        const passedCount = allIterations.filter(
          (it) => it.status?.isSuccess === true
        ).length;
        const failedCount = allIterations.filter(
          (it) => it.status?.isFailure === true
        ).length;
        const skipped = allIterations.filter(
          ({ status }) =>
            status?.isCompleted && !status.isSuccess && !status.isFailure
        ).length;

        await tx.testRunCases.update({
          where: { id: caseId },
          data: {
            statusId: rollupStatusId ?? appliedStatusId,
            passedIterations: passedCount,
            failedIterations: failedCount,
            skippedIterations: skipped,
          },
        });

        return iterations.length;
      });

      // Post-commit audit emission — best-effort, never blocks the response.
      for (const payload of auditPayloads) {
        captureAuditEvent({
          action: "ITERATION_BULK_SKIPPED",
          entityType: "TestRunCaseIteration",
          entityId: String(payload.iterationId),
          projectId: runCase.testRun.projectId,
          userId: session.user.id,
          metadata: {
            rowIndex: payload.rowIndex,
            redactedValues: payload.redactedValues,
            reason: parsed.data.reason ?? null,
            testRunCaseId: caseId,
            testRunId: runId,
            statusId: appliedStatusId,
          },
        }).catch(() => {
          // Audit is best-effort.
        });
      }

      return NextResponse.json({ ok: true, skippedCount });
    } catch (err) {
      if (isDependencyGateError(err)) {
        return NextResponse.json(
          {
            error:
              "This test case is blocked until its prerequisites in this run have passed",
            code: err.code,
            blockedBy: err.blockedBy,
          },
          { status: 409 }
        );
      }
      if (isReviewGateError(err)) {
        return NextResponse.json(
          {
            error: "The run needs an approved review before it can start",
            code: err.code,
          },
          { status: 403 }
        );
      }
      console.error("[iteration bulk-skip POST]", err);
      return NextResponse.json({ error: "Internal error" }, { status: 500 });
    }
  }
);

export const POST = withRequestRouting(handlePOST);
