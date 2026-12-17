import { parseDatasetCell } from "~/lib/schemas/datasetRowSchema";
import { REDACTION_SENTINEL } from "~/lib/services/parameterRedaction";

/** What the forms that add and edit a parameter hold. */
export interface ParameterDefinitionValues {
  type: "STRING" | "INTEGER" | "BOOLEAN" | "SELECT";
  /** As typed; empty for no default. */
  defaultValue: string;
  required: boolean;
  sensitive: boolean;
  selectSource: "inline" | "lookup";
  allowedValuesText: string;
  lookupDataSetId: number | null;
}

/** Message keys, from the root. */
export type ParameterDefinitionError =
  | "automation.settings.errors.paramValuesRequired"
  | "automation.settings.errors.paramDefaultNotInValues"
  | "parameters.assignSharedSelectDatasetFirst"
  | "parameters.cellErrorInteger"
  | "parameters.datasetSaveError";

/** The allowed values typed one per line, without blanks and repeats. */
export function allowedValuesFromText(text: string): string[] {
  return Array.from(
    new Set(
      text
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
    )
  );
}

/**
 * The parameter fields to store for a filled-in form, or why it cannot be
 * stored. A field that does not apply is null, which clears it on an edit.
 */
export function parameterDefinitionPayload(
  values: ParameterDefinitionValues
):
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; error: ParameterDefinitionError } {
  const isSelect = values.type === "SELECT";
  const isInline = isSelect && values.selectSource === "inline";
  const isLookup = isSelect && values.selectSource === "lookup";
  const allowedValues = isInline
    ? allowedValuesFromText(values.allowedValuesText)
    : null;

  if (isInline && allowedValues?.length === 0) {
    return {
      ok: false,
      error: "automation.settings.errors.paramValuesRequired",
    };
  }
  if (isLookup && values.lookupDataSetId === null) {
    return { ok: false, error: "parameters.assignSharedSelectDatasetFirst" };
  }

  let defaultValue: unknown = null;
  if (values.defaultValue === REDACTION_SENTINEL) {
    // Shown to someone who may not read it: sent back, it keeps what is stored.
    defaultValue = REDACTION_SENTINEL;
  } else if (values.defaultValue !== "") {
    const parsed = parseDatasetCell(
      {
        name: "default",
        type: values.type,
        required: false,
        allowedValuesJson: allowedValues,
      },
      values.defaultValue
    );
    if (!parsed.ok) {
      return {
        ok: false,
        error:
          parsed.problem === "select"
            ? "automation.settings.errors.paramDefaultNotInValues"
            : parsed.problem === "integer"
              ? "parameters.cellErrorInteger"
              : "parameters.datasetSaveError",
      };
    }
    defaultValue = parsed.value;
  }

  return {
    ok: true,
    payload: {
      type: values.type,
      required: values.required,
      sensitive: values.sensitive,
      defaultValue,
      allowedValuesJson: allowedValues,
      lookupDataSetId: isLookup ? values.lookupDataSetId : null,
    },
  };
}
