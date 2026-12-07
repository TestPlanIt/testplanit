import type { DbClient, TxClient } from "~/lib/zenstack";

import {
  areaPermissionsFrom,
  resolveEffectiveProjectAccess,
} from "~/lib/services/areaPermission";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { isTiptapEmpty } from "~/lib/tiptap/isTiptapEmpty";
import { ApplicationArea } from "~/zenstack/models";

/**
 * Shared guard helpers for human result mutations (recording via
 * `submit-result` and editing via `edit-result`). Centralizes the permission
 * check and the two governance gates — flip justification and required result
 * fields — so both server entry points enforce them identically.
 */

export type OutcomeFlags = {
  isSuccess: boolean;
  isFailure: boolean;
  isCompleted: boolean;
};

/**
 * Whether moving from `prior` to `next` is an outcome flip that requires a
 * justification. Only a change between two *completed* judgments counts —
 * recording the first completed result (prior not completed) or clearing
 * back to an untested/blocked status (next not completed) is not a flip and
 * never demands a note.
 */
export function isOutcomeFlip(
  prior: OutcomeFlags,
  next: OutcomeFlags
): boolean {
  if (!prior.isCompleted || !next.isCompleted) {
    return false;
  }
  return (
    prior.isSuccess !== next.isSuccess || prior.isFailure !== next.isFailure
  );
}

/**
 * Whether `userId` may record or edit a result on a run case. The
 * result screens show those actions on Add/Edit for Test Run Results, so this
 * asks the same ladder (lib/services/areaPermission.ts). The run's creator and
 * the case's assignee may also record results, as long as they can still open
 * the project.
 */
export async function userCanMutateResults(
  userId: string,
  projectId: number,
  {
    testRunCreatedById,
    assignedToId,
  }: { testRunCreatedById: string; assignedToId: string | null }
): Promise<boolean> {
  const resolution = await resolveEffectiveProjectAccess(userId, projectId);
  if (
    areaPermissionsFrom(resolution, ApplicationArea.TestRunResults).canAddEdit
  ) {
    return true;
  }
  if (testRunCreatedById !== userId && assignedToId !== userId) return false;
  return userHasProjectAccess({ id: userId }, projectId);
}

/**
 * Whether `userId` may delete a result on a run case: they must be able to
 * change results at all, and their role must carry Delete for Test Run
 * Results, which is what shows Delete in the Edit Result dialog.
 */
export async function userCanDeleteResults(
  userId: string,
  projectId: number,
  context: { testRunCreatedById: string; assignedToId: string | null }
): Promise<boolean> {
  const resolution = await resolveEffectiveProjectAccess(userId, projectId);
  if (
    !areaPermissionsFrom(resolution, ApplicationArea.TestRunResults).canDelete
  ) {
    return false;
  }
  return userCanMutateResults(userId, projectId, context);
}

/**
 * Returns true when the template marks a result field required but the
 * submission omits it or supplies an empty value. Emptiness uses the shared
 * TipTap check so rich-text and whitespace-only values count as missing.
 * Returns false (nothing missing) when the template has no required fields.
 * Accepts either the base client or a transaction client.
 */
export async function hasMissingRequiredResultField(
  client: DbClient | TxClient,
  templateId: number | null,
  fieldValues: Array<{ fieldId: number; value?: unknown }> | undefined
): Promise<boolean> {
  if (templateId == null) {
    return false;
  }
  const requiredFieldAssignments =
    await client.templateResultAssignment.findMany({
      where: {
        templateId,
        resultField: { isRequired: true, isEnabled: true, isDeleted: false },
      },
      select: { resultFieldId: true },
    });
  if (requiredFieldAssignments.length === 0) {
    return false;
  }
  const submittedValues = new Map(
    (fieldValues ?? []).map((fv) => [fv.fieldId, fv.value])
  );
  return requiredFieldAssignments.some(
    ({ resultFieldId }) =>
      !submittedValues.has(resultFieldId) ||
      isTiptapEmpty(submittedValues.get(resultFieldId))
  );
}

/**
 * True when the project requires a linked Issue on failure, the submitted
 * status is failure-class (its `isFailure` flag is set, not a hardcoded
 * status name), and no Issue is linked. The caller resolves the status flag
 * and the linked-issue count.
 *
 * The gate is inert unless the project has an active issue integration: with
 * no integration the result UI can't link an issue, so enforcing the rule
 * would block submissions the tester can't satisfy. A stored `true` therefore
 * does nothing until an integration is attached (no destructive reset needed).
 */
export function failsIssueOnFailureGate(args: {
  requireIssueOnFailure: boolean;
  hasIssueIntegration: boolean;
  statusIsFailure: boolean;
  linkedIssueCount: number;
}): boolean {
  return (
    args.requireIssueOnFailure &&
    args.hasIssueIntegration &&
    args.statusIsFailure &&
    args.linkedIssueCount === 0
  );
}
