import { JsonNull } from "@zenstackhq/orm";
import type { JsonValue } from "@zenstackhq/orm";
import { z } from "zod/v4";

import type { DbClient, TxClient } from "~/lib/zenstack";

/**
 * Step results recorded or edited together with their result, by
 * `submit-result` and `edit-result`. The model API refuses step-result
 * writes once the result's edit window has closed, so they travel with the
 * result and are written in its transaction.
 */

const stepResultFields = {
  stepId: z.number().int().positive(),
  sharedStepItemId: z.number().int().positive().nullable().optional(),
  // `.optional()` on z.unknown(): JSON.stringify drops undefined keys.
  notes: z.unknown().optional(),
  evidence: z.unknown().optional(),
  elapsed: z.number().int().nonnegative().nullable().optional(),
  issueIds: z.array(z.number().int().positive()).optional(),
};

export const MAX_STEP_RESULTS = 1000;

export const newStepResultSchema = z.object({
  ...stepResultFields,
  statusId: z.number().int().positive(),
});

/** An entry with `id` updates that step result; one without creates it. */
export const editedStepResultSchema = z.object({
  ...stepResultFields,
  id: z.number().int().positive().optional(),
  statusId: z.number().int().positive().optional(),
});

export type NewStepResultInput = z.infer<typeof newStepResultSchema>;
export type EditedStepResultInput = z.infer<typeof editedStepResultSchema>;

type Reader = Pick<DbClient, "steps" | "sharedStepItem" | "status">;

export function stepResultKey(entry: {
  stepId: number;
  sharedStepItemId?: number | null;
}): string {
  return `${entry.stepId}:${entry.sharedStepItemId ?? ""}`;
}

/**
 * Why the new step results cannot be written, or null when they can: each
 * names a step of the case (and, for a shared step, an item of its group)
 * at most once, with a status that exists. `taken` holds the keys of step
 * results the result already has.
 */
export async function findInvalidNewStepResults(
  client: Reader,
  repositoryCaseId: number,
  entries: Array<{
    stepId: number;
    sharedStepItemId?: number | null;
    statusId?: number;
  }>,
  taken: Set<string> = new Set()
): Promise<string | null> {
  if (entries.length === 0) return null;
  const seen = new Set(taken);
  for (const entry of entries) {
    const key = stepResultKey(entry);
    if (seen.has(key)) return "A step has more than one result";
    seen.add(key);
    if (entry.statusId === undefined) return "A new step result needs a status";
  }

  const stepIds = [...new Set(entries.map((entry) => entry.stepId))];
  const steps = await client.steps.findMany({
    where: { id: { in: stepIds }, testCaseId: repositoryCaseId },
    select: { id: true, sharedStepGroupId: true },
  });
  const groupByStep = new Map(steps.map((s) => [s.id, s.sharedStepGroupId]));
  if (stepIds.some((id) => !groupByStep.has(id))) {
    return "A step result names a step that is not part of this case";
  }

  const itemIds = [
    ...new Set(
      entries
        .map((entry) => entry.sharedStepItemId)
        .filter((id): id is number => typeof id === "number")
    ),
  ];
  if (itemIds.length > 0) {
    const items = await client.sharedStepItem.findMany({
      where: { id: { in: itemIds } },
      select: { id: true, sharedStepGroupId: true },
    });
    const groupByItem = new Map(items.map((i) => [i.id, i.sharedStepGroupId]));
    for (const entry of entries) {
      if (entry.sharedStepItemId == null) continue;
      const group = groupByStep.get(entry.stepId);
      if (group == null || groupByItem.get(entry.sharedStepItemId) !== group) {
        return "A step result names a shared step item that is not part of its step";
      }
    }
  }

  return findMissingStatus(client, entries);
}

/** Why the statuses cannot be used, or null when every one exists. */
export async function findMissingStatus(
  client: Pick<DbClient, "status">,
  entries: Array<{ statusId?: number }>
): Promise<string | null> {
  const statusIds = [
    ...new Set(
      entries
        .map((entry) => entry.statusId)
        .filter((id): id is number => typeof id === "number")
    ),
  ];
  if (statusIds.length === 0) return null;
  const found = await client.status.count({
    where: { id: { in: statusIds } },
  });
  return found === statusIds.length
    ? null
    : "A step result names an unknown status";
}

function jsonOrNull(value: unknown): JsonValue | typeof JsonNull {
  return value === undefined || value === null
    ? JsonNull
    : (value as JsonValue);
}

export async function createStepResults(
  tx: TxClient,
  testRunResultId: number,
  entries: Array<EditedStepResultInput & { statusId: number }>
): Promise<void> {
  const executedAt = new Date();
  for (const entry of entries) {
    await tx.testRunStepResults.create({
      data: {
        testRunResultId,
        stepId: entry.stepId,
        sharedStepItemId: entry.sharedStepItemId ?? null,
        statusId: entry.statusId,
        notes: jsonOrNull(entry.notes),
        evidence: (entry.evidence ?? {}) as JsonValue,
        elapsed: entry.elapsed ?? null,
        executedAt,
        ...(entry.issueIds && entry.issueIds.length > 0
          ? { issues: { connect: entry.issueIds.map((id) => ({ id })) } }
          : {}),
      },
    });
  }
}

/** Updates step results that belong to the result; the caller checks that. */
export async function updateStepResults(
  tx: TxClient,
  entries: Array<EditedStepResultInput & { id: number }>
): Promise<void> {
  for (const entry of entries) {
    await tx.testRunStepResults.update({
      where: { id: entry.id },
      data: {
        ...(entry.statusId !== undefined ? { statusId: entry.statusId } : {}),
        ...(entry.notes !== undefined
          ? { notes: jsonOrNull(entry.notes) }
          : {}),
        ...(entry.evidence !== undefined
          ? { evidence: (entry.evidence ?? {}) as JsonValue }
          : {}),
        ...(entry.elapsed !== undefined ? { elapsed: entry.elapsed } : {}),
        ...(entry.issueIds !== undefined
          ? { issues: { set: entry.issueIds.map((id) => ({ id })) } }
          : {}),
      },
    });
  }
}

/** Issues the step results link, for the require-issue-on-failure gate. */
export function stepResultIssueCount(
  entries: Array<{ issueIds?: number[] }>
): number {
  return entries.reduce((sum, entry) => sum + (entry.issueIds?.length ?? 0), 0);
}
