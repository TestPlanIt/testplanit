/**
 * Pure helpers for the AddCase inline parameters/dataset flow. Extracted
 * from `AddCase.tsx` so the gate logic (when to show the Configure
 * Parameters button, what to forward on submit) has unit-test coverage
 * without having to mock react-hook-form, ZenStack hooks, and next-intl.
 *
 * Three concerns live here:
 *   1. `templateHasStepsField` — drives whether the AddCase form renders
 *      the Configure Parameters button at all. Parameters reference each
 *      other via `@chip` tokens inside TipTap step content; without a
 *      Steps field, the chips have nowhere to live and the editor would
 *      be empty UX friction. Per the project memory rule
 *      `feedback_addcase_params_steps_field_gated`.
 *
 *   2. `pickInlinePayload` — decides what to forward on submit. Returns
 *      `undefined` for both arrays when no parameters were authored so
 *      the import action's non-parameterized branch fires and we don't
 *      ship orphan dataset rows or empty-name parameters.
 *
 *   3. `inlineParameterChips` — what the step editors offer for `@` while
 *      the case, and so its parameters, are not saved yet.
 */

import type {
  InlineDatasetRow,
  InlineParameter,
} from "@/components/parameters/InlineDatasetEditor";
import { allowedValuesFromText } from "@/components/parameters/parameterDefinition";
import type { ParameterChipMeta } from "~/lib/tiptap/parameterMentionExtension";

interface TemplateCaseFieldLike {
  caseField?: {
    displayName?: string | null;
  } | null;
}

interface TemplateLike {
  caseFields?: TemplateCaseFieldLike[] | null;
}

const STEPS_FIELD_NAME = "Steps";

/**
 * Returns `true` when the given template includes a Steps field. Defensive
 * about partial inputs so callers can pass the raw template record without
 * pre-null-checking; missing template, missing caseFields, missing
 * displayName all coerce to `false`.
 */
export function templateHasStepsField(
  template: TemplateLike | null | undefined
): boolean {
  if (!template?.caseFields) return false;
  return template.caseFields.some(
    (cf) => cf?.caseField?.displayName === STEPS_FIELD_NAME
  );
}

export interface InlinePayloadPick {
  parameters:
    | (Omit<InlineParameter, "allowedValuesText"> & {
        allowedValuesJson?: string[];
      })[]
    | undefined;
  datasetRows: InlineDatasetRow[] | undefined;
}

/**
 * Computes the `{ parameters, datasetRows }` slice of the import payload
 * the AddCase modal should forward.
 *
 *   - When no parameters were authored, both fields are `undefined` so the
 *     import action's non-parameterized branch fires.
 *   - When at least one parameter has a non-empty trimmed name, the
 *     named parameters, their names trimmed as in the step references, is forwarded alongside the rows. Empty-name
 *     drafts are silently dropped — the user added a row to the table
 *     and hasn't named it yet; the server-side Zod schema would reject
 *     it with a less-actionable error.
 *   - When parameters exist but all have empty names, nothing is
 *     forwarded (degenerate input).
 */
export function pickInlinePayload(
  parameters: InlineParameter[],
  rows: InlineDatasetRow[]
): InlinePayloadPick {
  if (!parameters.length) {
    return { parameters: undefined, datasetRows: undefined };
  }
  const named = parameters
    .filter((p) => p.name.trim().length > 0)
    .map(({ allowedValuesText, ...p }) => ({
      ...p,
      name: p.name.trim(),
      ...(p.type === "SELECT"
        ? { allowedValuesJson: allowedValuesFromText(allowedValuesText ?? "") }
        : {}),
    }));
  if (!named.length) {
    return { parameters: undefined, datasetRows: undefined };
  }
  return {
    parameters: named,
    datasetRows: rows.map((row) => ({
      ...row,
      values: Object.fromEntries(
        Object.entries(row.values).map(([name, value]) => [name.trim(), value])
      ),
    })),
  };
}

/** Whether a named SELECT has no values to choose from yet. */
export function lacksAllowedValues(parameter: InlineParameter): boolean {
  return (
    parameter.type === "SELECT" &&
    parameter.name.trim() !== "" &&
    allowedValuesFromText(parameter.allowedValuesText ?? "").length === 0
  );
}

/**
 * The authored parameters as the step editors take them. Unnamed drafts and
 * repeated names are left out, as a reference could not tell them apart. The
 * ids are negative because the parameters have none until the case is saved.
 */
export function inlineParameterChips(
  parameters: InlineParameter[]
): ParameterChipMeta[] {
  const chips = new Map<string, ParameterChipMeta>();
  parameters.forEach((parameter, index) => {
    const name = parameter.name.trim();
    if (!name || chips.has(name)) return;
    chips.set(name, {
      id: -(index + 1),
      name,
      type: parameter.type,
      defaultValue: null,
      sensitive: parameter.sensitive,
    });
  });
  return Array.from(chips.values());
}
