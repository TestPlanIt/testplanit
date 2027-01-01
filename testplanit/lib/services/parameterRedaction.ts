/**
 * Schema entry for a single parameter declared on a test case.
 *
 * Only the fields the redaction helper needs are required. The full row in
 * the database has many more columns (id, type, defaultValue, ...), but the
 * helper is intentionally narrow so callers can construct fixtures cheaply
 * (audit-log, webhook payload, iteration drill-down UI all consume this
 * primitive in later phases).
 */
export interface ParameterSchemaEntry {
  name: string;
  sensitive: boolean;
}

/**
 * The redaction sentinel string. Matches the existing audit-log convention
 * in lib/services/auditLog.ts so downstream consumers (audit rows, webhook
 * payloads, UI redacted-value badges) all render the same token.
 */
export const REDACTION_SENTINEL = "[REDACTED]";

/**
 * The refusal given to a query that filters, sorts or groups on stored values
 * by a caller who may not read sensitive values everywhere it reaches. The
 * model API route recognises the message and answers with the code.
 */
export const SENSITIVE_VALUE_FILTER_CODE = "SENSITIVE_VALUE_FILTER";
export const SENSITIVE_VALUE_FILTER_MESSAGE =
  "Filtering, sorting or grouping on stored values needs the Read Sensitive permission in every project the query can reach.";

/**
 * The refusal of a write that takes stored sensitive values out of the mask:
 * the setting turned off, or the parameter renamed or deleted for good.
 */
export const SENSITIVE_FLAG_CODE = "SENSITIVE_FLAG";
export const SENSITIVE_FLAG_MESSAGE =
  "This change would show sensitive values in clear. It needs the Read Sensitive permission on Test Case Restricted Fields.";

/** Whether `error` is that refusal, also when another error carries it. */
export function isSensitiveFlagRefusal(error: unknown): boolean {
  for (let at = error, depth = 0; at && depth < 5; depth += 1) {
    if ((at as { code?: unknown }).code === SENSITIVE_FLAG_CODE) return true;
    at = (at as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Returns a copy of `values` with sensitive parameter values replaced by
 * "[REDACTED]" when the viewer lacks the read-sensitive permission.
 *
 * Behavior:
 * - viewerCanReadSensitive === true  -> all entries pass through unchanged.
 * - viewerCanReadSensitive === false -> for each (key, value) in values:
 *     * If a matching schema entry has sensitive === true, the value is
 *       replaced by "[REDACTED]".
 *     * If a matching schema entry has sensitive === false, the original
 *       value is preserved.
 *     * If no matching schema entry exists (unknown parameter name), the
 *       original value is preserved (defensive fall-through per RESEARCH.md
 *       Q5; Phase 3 schema validation guards against unknowns reaching
 *       audit metadata in the first place).
 *
 * The function is pure: it does not perform I/O, mutate its inputs, or
 * import Prisma / ZenStack / React. This keeps it consumable from workers,
 * server actions, and the Edge runtime alike.
 *
 * Used by:
 * - Phase 3 audit-log integration (call before captureAuditEvent)
 * - Phase 3 iteration drill-down UI
 * - Phase 6 webhook payload generation
 *
 * @param values                   Iteration values map (e.g., the snapshot
 *                                 stored in TestRunCaseIteration.valuesJson).
 * @param paramSchema              Per-case parameter schema (name + sensitive).
 * @param viewerCanReadSensitive   Whether the viewer is permitted to see
 *                                 plaintext for sensitive entries.
 * @returns                        A new values map with sensitive entries
 *                                 redacted as appropriate. The input is
 *                                 never mutated.
 */
export function redactValues(
  values: Record<string, unknown>,
  paramSchema: ParameterSchemaEntry[],
  viewerCanReadSensitive: boolean
): Record<string, unknown> {
  if (viewerCanReadSensitive) {
    return { ...values };
  }
  const sensitiveSet = new Set(
    paramSchema.filter((p) => p.sensitive).map((p) => p.name)
  );
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values)) {
    out[k] = sensitiveSet.has(k) ? REDACTION_SENTINEL : v;
  }
  return out;
}

/**
 * The two permission areas that carry the read-sensitive grant for dataset
 * values: the repository side (a dataset's rows and versions) and the run side
 * (the values a run's iterations were executed with).
 */
export type SensitiveValuesArea =
  "TestCaseRestrictedFields" | "TestRunResultRestrictedFields";

/** The part of a signed-in user the read-sensitive check needs. */
export interface SensitiveValuesViewer {
  access?: string | null;
  role?: {
    rolePermissions?: Array<{
      area?: string;
      canReadSensitive?: boolean;
    }> | null;
  } | null;
}

/**
 * Whether the viewer may see sensitive dataset values in the given area: a
 * system administrator, or a role with the read-sensitive grant on it.
 */
export function canReadSensitiveValues(
  viewer: SensitiveValuesViewer | null | undefined,
  area: SensitiveValuesArea
): boolean {
  if (!viewer) return false;
  if (viewer.access === "ADMIN") return true;
  return (viewer.role?.rolePermissions ?? []).some(
    (permission) =>
      permission?.area === area && permission?.canReadSensitive === true
  );
}

/** True when a values map holds the mask in place of a value. */
export function hasMaskedValue(values: unknown): boolean {
  return (
    values !== null &&
    typeof values === "object" &&
    !Array.isArray(values) &&
    Object.values(values as Record<string, unknown>).includes(
      REDACTION_SENTINEL
    )
  );
}

/**
 * A copy of `values` without the entries that hold the mask. A viewer who was
 * shown the mask sends it back when saving the row; dropping those entries
 * leaves the stored value in place on a merge.
 */
export function withoutMaskedValues(
  values: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== REDACTION_SENTINEL)
  );
}
