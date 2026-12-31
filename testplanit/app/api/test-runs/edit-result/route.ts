import { ApplicationArea } from "~/zenstack/models";
import { JsonNull } from "@zenstackhq/orm";
import type { JsonValue } from "@zenstackhq/orm";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";

import { authenticateRequest } from "~/lib/api-token-auth";
import { updateAuditContext } from "~/lib/auditContext";
import { auditedTransaction } from "~/lib/audit/auditedTransaction";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { baseDb } from "~/lib/db";
import {
  findRefusedRestrictedResultField,
  restrictedResultFieldMessage,
  type RestrictedResultFieldReader,
} from "~/lib/restrictedFieldGuard";
import {
  assertResultEditWindowOpen,
  isEditWindowExpiredError,
} from "~/lib/services/editWindow";
import {
  failsIssueOnFailureGate,
  hasMissingRequiredResultField,
  isOutcomeFlip,
  userCanMutateResults,
} from "~/lib/services/resultGuards";
import { syncRunCaseStatusAfterResultEdit } from "~/lib/services/runCaseStatusSync";
import {
  findUnblockedDependants,
  type UnblockedDependant,
} from "~/lib/services/dependencyGate";
import { notifyUnblockedDependants } from "~/lib/services/dependencyHandoff";
import {
  ISSUE_OF_ANOTHER_PROJECT_MESSAGE,
  ISSUES_NOT_PERMITTED_MESSAGE,
  addedIssueIds,
  changedIssueIds,
} from "~/lib/issues/issuePermission";
import {
  issuesOfOtherProjects,
  userMayLinkIssues,
} from "~/lib/services/issueAccess";
import { isTiptapEmpty } from "~/lib/tiptap/isTiptapEmpty";
import { isNotFoundError } from "~/lib/utils/errors";
import {
  createStepResults,
  editedStepResultSchema,
  findInvalidNewStepResults,
  findMissingStatus,
  MAX_STEP_RESULTS,
  stepResultIssueCount,
  stepResultKey,
  updateStepResults,
  type EditedStepResultInput,
} from "~/lib/services/stepResultWrites";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

/**
 * Edits an existing manual test-run result under the same governance as
 * recording one (`submit-result`): the edit window, required result fields,
 * and flip justification are all enforced server-side, atomically with the
 * result + field-value writes, and a before/after audit event is emitted.
 *
 * The flip comparison uses the result's *current* status as the prior — an
 * edit that changes one completed outcome to a different completed outcome is
 * the flip. Attachments are handled by the caller via their own writes; this
 * endpoint owns the result row, its field values, its step results, and the
 * gates so API/MCP/UI edits can't bypass them.
 *
 * It also owns the resulting run-case status: `TestRunCases.statusId` is
 * denormalized (see `lib/services/runCaseStatusSync.ts`) and every run-level
 * view reads it, so the edit re-derives it in the same transaction.
 */
const editResultSchema = z.object({
  resultId: z.number().int().positive(),
  statusId: z.number().int().positive(),
  notes: z.unknown().optional(),
  evidence: z.unknown().optional(),
  elapsed: z.number().int().nonnegative().nullable().optional(),
  testRunCaseVersion: z.number().int().positive().optional(),
  issueIds: z.array(z.number().int().positive()).optional(),
  // Step results to update (with `id`) or add, written with the result.
  stepResults: z.array(editedStepResultSchema).max(MAX_STEP_RESULTS).optional(),
  // Without `stepResults`: the count of step / shared-step issues linked for
  // this result after the edit, for the require-issue-on-failure gate.
  // Omitted, the result's current step-issue count is used.
  stepIssueCount: z.number().int().nonnegative().optional(),
  fieldValues: z
    .array(
      z.object({
        fieldId: z.number().int().positive(),
        // `.optional()` is load-bearing on z.unknown(): JSON.stringify drops
        // undefined-valued keys, and zod 4.4+ rejects a MISSING key on a
        // bare z.unknown() property.
        value: z.unknown().optional(),
      })
    )
    .optional(),
});

// Scalar fields captured before and after the update so the audit event
// records an accurate field-level diff (calculateDiff skips timestamps/ids it
// doesn't care about and masks sensitive values).
const handlePOST = withAuditContext(async (req: NextRequest) => {
  try {
    const session = await getServerSession(authOptions);
    const auth = await authenticateRequest(req, session);
    if (!auth.authenticated) {
      return NextResponse.json(
        { error: auth.error, code: auth.errorCode },
        { status: auth.status }
      );
    }
    const authenticatedUserId = auth.user.userId;
    // Stamp the actor onto the audit-context frame so the result update's
    // $extends audit row carries userId. The cookie path is also enriched
    // with name/email by the NextAuth session callback; this covers
    // API-token / MCP callers, where that callback never runs.
    updateAuditContext({ userId: authenticatedUserId });

    const body = await req.json();
    const parsed = editResultSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid input", details: z.treeifyError(parsed.error) },
        { status: 400 }
      );
    }
    const input = parsed.data;

    const user = await baseDb.user.findUnique({
      where: { id: authenticatedUserId },
      select: {
        id: true,
        access: true,
      },
    });
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Load the result with its run-case + project (permission fields filtered
    // to this user, mirroring submit-result), plus the prior status, template,
    // and existing field-value rows for the upsert.
    const existing = await baseDb.testRunResults.findFirst({
      where: {
        id: input.resultId,
        isDeleted: false,
        testRun: { isDeleted: false, project: { isDeleted: false } },
        testRunCase: { isDeleted: false },
      },
      select: {
        id: true,
        statusId: true,
        testRunCaseId: true,
        // Drives the run-case status sync below: an iteration-scoped result
        // rolls up through its iteration, a null one is the legacy path.
        iterationId: true,
        resultFieldValues: { select: { id: true, fieldId: true, value: true } },
        issues: { select: { id: true } },
        stepResults: {
          where: { isDeleted: false },
          select: {
            id: true,
            stepId: true,
            sharedStepItemId: true,
            issues: { select: { id: true } },
            _count: { select: { issues: true } },
          },
        },
        testRunCase: {
          select: {
            assignedToId: true,
            repositoryCaseId: true,
            // Pre-edit pass state: the dependency handoff fires only on a
            // not-passed → passed transition.
            status: { select: { isSuccess: true } },
            repositoryCase: { select: { templateId: true, name: true } },
            testRun: {
              select: {
                id: true,
                name: true,
                createdById: true,
                projectId: true,
                isCompleted: true,
                project: {
                  select: {
                    name: true,
                    enforceCaseDependencies: true,
                    requireResultFlipJustification: true,
                    requireIssueOnFailure: true,
                    projectIntegrations: {
                      where: {
                        isActive: true,
                        integration: { status: "ACTIVE" },
                      },
                      select: { id: true },
                      take: 1,
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!existing) {
      return NextResponse.json(
        { error: "Test run result not found", code: "RESULT_NOT_FOUND" },
        { status: 404 }
      );
    }

    const project = existing.testRunCase.testRun.project;

    if (
      !(await userCanMutateResults(
        user.id,
        existing.testRunCase.testRun.projectId,
        {
          testRunCreatedById: existing.testRunCase.testRun.createdById,
          assignedToId: existing.testRunCase.assignedToId,
        }
      ))
    ) {
      return NextResponse.json(
        { error: "Permission denied", code: "PERMISSION_DENIED" },
        { status: 403 }
      );
    }

    // A completed run is frozen: results can no longer be edited. This route
    // uses the raw client, so it enforces the same lock the ZenStack policy
    // applies to model-API writes.
    if (existing.testRunCase.testRun.isCompleted) {
      return NextResponse.json(
        {
          error: "This test run is completed and can no longer be modified",
          code: "RUN_COMPLETED",
        },
        { status: 409 }
      );
    }

    // Edit window — same guard as the model route, system admins bypass.
    try {
      await assertResultEditWindowOpen(baseDb, input.resultId, user.access);
    } catch (error) {
      if (isEditWindowExpiredError(error)) {
        return NextResponse.json(
          { error: error.message, code: "EDIT_WINDOW_EXPIRED" },
          { status: 403 }
        );
      }
      throw error;
    }

    const stepUpdates = (input.stepResults ?? []).filter(
      (entry): entry is EditedStepResultInput & { id: number } =>
        entry.id !== undefined
    );
    const stepCreates = (input.stepResults ?? []).filter(
      (entry) => entry.id === undefined
    );
    const existingStepIds = new Set(existing.stepResults.map((sr) => sr.id));
    const invalidStepResults =
      stepUpdates.some((entry) => !existingStepIds.has(entry.id)) ||
      new Set(stepUpdates.map((entry) => entry.id)).size !== stepUpdates.length
        ? "A step result does not belong to this result"
        : ((await findMissingStatus(baseDb, stepUpdates)) ??
          (await findInvalidNewStepResults(
            baseDb,
            existing.testRunCase.repositoryCaseId,
            stepCreates,
            new Set(existing.stepResults.map(stepResultKey))
          )));
    if (invalidStepResults) {
      return NextResponse.json(
        { error: invalidStepResults, code: "INVALID_STEP_RESULTS" },
        { status: 400 }
      );
    }

    // Restricted result fields take their own permission; a value the edit
    // leaves as stored passes.
    const refusedRestrictedField = await findRefusedRestrictedResultField({
      reader: baseDb as unknown as RestrictedResultFieldReader,
      actor: { id: user.id, access: user.access },
      projectId: existing.testRunCase.testRun.projectId,
      area: ApplicationArea.TestRunResultRestrictedFields,
      submitted: input.fieldValues ?? [],
      stored: new Map(
        existing.resultFieldValues.map((fv) => [fv.fieldId, fv.value])
      ),
    });
    if (refusedRestrictedField) {
      return NextResponse.json(
        {
          error: restrictedResultFieldMessage(refusedRestrictedField),
          code: "RESTRICTED_FIELD",
        },
        { status: 403 }
      );
    }

    // Attaching or detaching an issue, on the result or on one of its steps,
    // takes Add/Edit on Issues; links the edit leaves as stored pass.
    const stepIssues = new Map(
      existing.stepResults.map((sr) => [
        sr.id,
        sr.issues.map((issue) => issue.id),
      ])
    );
    const linksIssues = await userMayLinkIssues(
      user.id,
      existing.testRunCase.testRun.projectId,
      [
        ...changedIssueIds(
          existing.issues.map((issue) => issue.id),
          input.issueIds
        ),
        ...stepUpdates.flatMap((entry) =>
          changedIssueIds(stepIssues.get(entry.id) ?? [], entry.issueIds)
        ),
        ...stepCreates.flatMap((entry) => entry.issueIds ?? []),
      ]
    );
    if (!linksIssues) {
      return NextResponse.json(
        { error: ISSUES_NOT_PERMITTED_MESSAGE, code: "ISSUES_NOT_PERMITTED" },
        { status: 403 }
      );
    }
    // An issue the edit attaches is not one written for another project;
    // links it leaves or removes are not asked about.
    const attachedIssueIds = [
      ...addedIssueIds(
        existing.issues.map((issue) => issue.id),
        input.issueIds
      ),
      ...stepUpdates.flatMap((entry) =>
        addedIssueIds(stepIssues.get(entry.id) ?? [], entry.issueIds)
      ),
      ...stepCreates.flatMap((entry) => entry.issueIds ?? []),
    ];
    if (
      user.access !== "ADMIN" &&
      (
        await issuesOfOtherProjects(
          existing.testRunCase.testRun.projectId,
          attachedIssueIds
        )
      ).length > 0
    ) {
      return NextResponse.json(
        {
          error: ISSUE_OF_ANOTHER_PROJECT_MESSAGE,
          code: "ISSUE_OF_ANOTHER_PROJECT",
        },
        { status: 403 }
      );
    }

    // Required result fields.
    const missingRequiredField = await hasMissingRequiredResultField(
      baseDb,
      existing.testRunCase.repositoryCase.templateId,
      input.fieldValues
    );
    if (missingRequiredField) {
      return NextResponse.json(
        {
          error: "A required result field is missing a value",
          code: "REQUIRED_FIELDS_MISSING",
        },
        { status: 400 }
      );
    }

    // Mandatory defect link on failure (opt-in per project), mirroring
    // submit-result. Counts result-level and step/shared issues. When a count
    // is omitted the edit leaves those links untouched, so fall back to the
    // result's current counts.
    if (project.requireIssueOnFailure) {
      const submittedStatus = await baseDb.status.findUnique({
        where: { id: input.statusId },
        select: { isFailure: true },
      });
      const mainIssueCount =
        input.issueIds !== undefined
          ? input.issueIds.length
          : existing.issues.length;
      const updatesById = new Map(
        stepUpdates.map((entry) => [entry.id, entry])
      );
      const stepIssueCount = input.stepResults
        ? existing.stepResults.reduce(
            (sum, sr) =>
              sum +
              (updatesById.get(sr.id)?.issueIds?.length ?? sr._count.issues),
            0
          ) + stepResultIssueCount(stepCreates)
        : (input.stepIssueCount ??
          existing.stepResults.reduce((sum, sr) => sum + sr._count.issues, 0));
      if (
        failsIssueOnFailureGate({
          requireIssueOnFailure: true,
          hasIssueIntegration: project.projectIntegrations.length > 0,
          statusIsFailure: submittedStatus?.isFailure ?? false,
          linkedIssueCount: mainIssueCount + stepIssueCount,
        })
      ) {
        return NextResponse.json(
          {
            error: "A linked issue is required when the result is a failure",
            code: "ISSUE_REQUIRED_ON_FAILURE",
          },
          { status: 400 }
        );
      }
    }

    // Flip justification — compare the new status to the result's current one.
    if (
      project.requireResultFlipJustification &&
      input.statusId !== existing.statusId &&
      isTiptapEmpty(input.notes)
    ) {
      const statuses = await baseDb.status.findMany({
        where: { id: { in: [existing.statusId, input.statusId] } },
        select: {
          id: true,
          isSuccess: true,
          isFailure: true,
          isCompleted: true,
        },
      });
      const priorStatus = statuses.find((s) => s.id === existing.statusId);
      const nextStatus = statuses.find((s) => s.id === input.statusId);
      if (priorStatus && nextStatus && isOutcomeFlip(priorStatus, nextStatus)) {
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

    const notesInput: JsonValue | typeof JsonNull | undefined =
      input.notes === undefined
        ? undefined
        : input.notes === null
          ? JsonNull
          : (input.notes as JsonValue);

    const evidenceInput: JsonValue | undefined =
      input.evidence === undefined
        ? undefined
        : input.evidence === null
          ? {}
          : (input.evidence as JsonValue);

    const existingFieldValueByFieldId = new Map(
      existing.resultFieldValues.map((fv) => [fv.fieldId, fv.id])
    );

    // Editing a result writes the result/child rows but not the owning TestRuns
    // row, so stamp the run's name + project onto the audit frame (as they are
    // now) for an immutable, lookup-free attribution.
    updateAuditContext({
      subjectEntityName: existing.testRunCase.testRun.name ?? undefined,
      subjectProjectId: existing.testRunCase.testRun.projectId,
    });

    const { updated: result, unblockedDependants } = await auditedTransaction(
      async (tx) => {
        const updated = await tx.testRunResults.update({
          where: { id: input.resultId },
          data: {
            statusId: input.statusId,
            notes: notesInput,
            evidence: evidenceInput,
            elapsed: input.elapsed ?? null,
            editedById: user.id,
            editedAt: new Date(),
            ...(input.testRunCaseVersion !== undefined
              ? { testRunCaseVersion: input.testRunCaseVersion }
              : {}),
            ...(input.issueIds !== undefined
              ? { issues: { set: input.issueIds.map((id) => ({ id })) } }
              : {}),
          },
        });

        // Upsert custom field values: update rows that already exist on this
        // result, create the rest. Values arrive already client-encoded.
        for (const fv of input.fieldValues ?? []) {
          const value = (fv.value ?? JsonNull) as JsonValue;
          const existingId = existingFieldValueByFieldId.get(fv.fieldId);
          if (existingId !== undefined) {
            await tx.resultFieldValues.update({
              where: { id: existingId },
              data: { value },
            });
          } else {
            await tx.resultFieldValues.create({
              data: {
                fieldId: fv.fieldId,
                value,
                testRunResultsId: input.resultId,
              },
            });
          }
        }

        await updateStepResults(tx, stepUpdates);
        await createStepResults(
          tx,
          input.resultId,
          stepCreates as Array<EditedStepResultInput & { statusId: number }>
        );

        // Re-derive the owning run-case's denormalized status from the edited
        // result. Everything run-level (donut counts, the per-case status chip,
        // exports) reads `TestRunCases.statusId`, which `submit-result` writes on
        // every submission; without this an edit updated only the result row, so
        // the Test Result History showed the new outcome while the run kept
        // reporting the old one. In-tx so status and result commit together.
        await syncRunCaseStatusAfterResultEdit(tx, {
          testRunCaseId: existing.testRunCaseId,
          resultId: input.resultId,
          iterationId: existing.iterationId,
          statusId: input.statusId,
        });

        // Dependency handoff (opt-in per project): an edit that moves the
        // case from not-passed to passed opens its dependants' gates exactly
        // like a new result would. The reverse edit re-blocks them on read;
        // nothing to do here.
        let unblockedDependants: UnblockedDependant[] = [];
        if (
          project.enforceCaseDependencies === true &&
          existing.testRunCase.status?.isSuccess !== true
        ) {
          const now = await tx.testRunCases.findUnique({
            where: { id: existing.testRunCaseId },
            select: { status: { select: { isSuccess: true } } },
          });
          if (now?.status?.isSuccess === true) {
            unblockedDependants = await findUnblockedDependants(tx, {
              testRunId: existing.testRunCase.testRun.id,
              repositoryCaseId: existing.testRunCase.repositoryCaseId,
            });
          }
        }

        return { updated, unblockedDependants };
      }
    );

    if (unblockedDependants.length > 0) {
      void notifyUnblockedDependants({
        dependants: unblockedDependants,
        actorUserId: user.id,
        testRunId: existing.testRunCase.testRun.id,
        testRunName: existing.testRunCase.testRun.name,
        projectId: existing.testRunCase.testRun.projectId,
        projectName: project.name,
        prerequisiteCaseName: existing.testRunCase.repositoryCase.name,
      });
    }

    // The result UPDATE is audited by the shared TestRunResults $extends hook
    // (lib/baseDb.ts), which scopes and names the row from its parents. The
    // hook fires on the tx.testRunResults.update above, so no explicit capture
    // is made here — that previously double-logged every edit.

    return NextResponse.json({ result });
  } catch (error) {
    if (isNotFoundError(error)) {
      return NextResponse.json(
        { error: "Test run result not found", code: "RESULT_NOT_FOUND" },
        { status: 404 }
      );
    }
    console.error("Error editing test run result:", error);
    return NextResponse.json(
      { error: "Failed to edit result", code: "EDIT_RESULT_FAILED" },
      { status: 500 }
    );
  }
});

export const POST = withRequestRouting(handlePOST);
