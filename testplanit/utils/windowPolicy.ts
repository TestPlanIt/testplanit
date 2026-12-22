import { toHumanReadable } from "./duration";

export type WindowPolicyMode = "inherit" | "disable" | "custom";

export type WindowPolicyUnit = "seconds" | "minutes";

/**
 * Splits a stored window value into the mode and minutes text the control
 * shows: null (or undefined) = inherit, 0 = disable, anything else = custom.
 * `unit` says whether the stored number is seconds or minutes.
 */
export function storedValueToWindowPolicy(
  value: number | null | undefined,
  unit: WindowPolicyUnit
): { mode: WindowPolicyMode; minutes: string } {
  if (value === null || value === undefined) {
    return { mode: "inherit", minutes: "" };
  }
  if (value === 0) {
    return { mode: "disable", minutes: "" };
  }
  return {
    mode: "custom",
    minutes:
      unit === "seconds"
        ? String(Math.max(1, Math.round(value / 60)))
        : String(value),
  };
}

/**
 * Returns the number to store (null = inherit, 0 = disable, N = custom in
 * `unit`), or `{ invalid: true }` when the mode is custom and the minutes text
 * is not a finite number of at least `minMinutes` (without one: above zero).
 * `maxMinutes`, when given, caps the custom value.
 */
export function windowPolicyToStoredValue({
  mode,
  minutes,
  unit,
  minMinutes,
  maxMinutes,
}: {
  mode: WindowPolicyMode;
  minutes: string;
  unit: WindowPolicyUnit;
  minMinutes?: number;
  maxMinutes?: number | null;
}): number | null | { invalid: true } {
  if (mode === "inherit") return null;
  if (mode === "disable") return 0;

  const parsed = Number(minutes);
  const belowMinimum =
    minMinutes !== undefined ? parsed < minMinutes : parsed <= 0;
  if (!Number.isFinite(parsed) || belowMinimum) {
    return { invalid: true };
  }
  const capped =
    maxMinutes !== null && maxMinutes !== undefined
      ? Math.min(parsed, maxMinutes)
      : parsed;
  return unit === "seconds" ? Math.round(capped * 60) : Math.round(capped);
}

/**
 * Values for an "Inherit system default (…)" label: the system value in
 * words ("1 day", "1 hour, 30 minutes"), and the bare minutes for
 * translations that still spell them out.
 */
export function systemDefaultLabelValues(
  minutes: number,
  locale: string
): { minutes: number; duration: string } {
  return {
    minutes,
    duration: toHumanReadable(minutes * 60_000, {
      locale,
      units: ["d", "h", "m"],
    }),
  };
}
