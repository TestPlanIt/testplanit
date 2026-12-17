/**
 * Phase 3 Wave 5 (Task 12) — Zod factory for iteration value overrides.
 *
 * Both the override dialog (`OverrideValuesDialog.tsx`) and the PATCH route
 * (`/api/repository/test-runs/[runId]/cases/[caseId]/iterations/[iterId]/values`)
 * consume this builder so client-side validation matches server-side
 * validation exactly. The shape is keyed by parameter name with a type-aware
 * validator per entry.
 *
 * SELECT validators are populated from the snapshot's `allowedValuesJson`
 * (caller resolves that from `parametersJson` before invoking). The snapshot
 * is authoritative — live `TestCaseParameter.allowedValuesJson` may have
 * changed since run-creation and must not be trusted at override time.
 */

import { z } from "zod/v4";

export interface OverrideParameterSchemaEntry {
  name: string;
  type: "STRING" | "INTEGER" | "BOOLEAN" | "SELECT";
  required?: boolean;
  sensitive?: boolean;
  allowedValues?: string[] | null;
}

const emptyToNull = (value: unknown) =>
  value === "" || value === undefined ? null : value;

/**
 * Validators for the values of an override, by parameter name. Only the
 * values that are changed are sent, so a name that is left out is fine; one
 * that is sent has to fit, and cannot be empty when its parameter is required.
 *
 * `parametersSchema` is the run's snapshot of the parameters.
 */
export function buildIterationOverrideSchema(
  parametersSchema: OverrideParameterSchemaEntry[]
): z.ZodObject<Record<string, z.ZodType>> {
  const shape: Record<string, z.ZodType> = {};
  for (const p of parametersSchema) {
    const value = valueSchema(p);
    shape[p.name] = z
      .preprocess(emptyToNull, p.required !== false ? value : value.nullable())
      .optional();
  }
  return z.object(shape);
}

function valueSchema(p: OverrideParameterSchemaEntry): z.ZodType {
  switch (p.type) {
    case "STRING":
      return z.string().max(2048);
    case "INTEGER":
      return z.preprocess(
        (value) => (typeof value === "string" ? Number(value) : value),
        z.number().int()
      );
    case "BOOLEAN":
      return z.preprocess(
        (value) =>
          value === "true" ? true : value === "false" ? false : value,
        z.boolean()
      );
    case "SELECT":
      // A run created before its options were recorded takes any text.
      return p.allowedValues && p.allowedValues.length > 0
        ? z.enum(p.allowedValues as [string, ...string[]])
        : z.string();
    default:
      return z.unknown();
  }
}
