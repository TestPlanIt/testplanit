/**
 * Hex colour per label name from a tracker's label objects, or undefined
 * when no label carries one. Labels given as plain strings have no colour.
 */
export function labelColorsOf(
  labels: unknown
): Record<string, string> | undefined {
  if (!Array.isArray(labels)) return undefined;
  const entries = labels
    .filter(
      (label: any) =>
        label && typeof label === "object" && label.name && label.color
    )
    .map((label: any) => [String(label.name), String(label.color)]);
  return entries.length ? Object.fromEntries(entries) : undefined;
}
