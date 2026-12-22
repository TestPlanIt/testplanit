/**
 * Tracker labels of an issue, and the label filter of the issue lists.
 *
 * A sync stores the tracker's labels by name in `Issue.data.labels`. Names
 * are compared exactly: trackers treat label case as significant, and the
 * option lists offer each stored spelling.
 *
 * Isomorphic on purpose: client components hand the conditions straight to
 * the ZenStack hooks and filter rows already in hand with the predicate.
 */

/** How several selected labels combine. */
export type IssueLabelMatch = "all" | "any";

export const DEFAULT_ISSUE_LABEL_MATCH: IssueLabelMatch = "all";

/** The labels in an issue's `data`, each once, in the tracker's order. */
export function issueLabelsOf(data: unknown): string[] {
  if (!data || typeof data !== "object") return [];
  const labels = (data as { labels?: unknown }).labels;
  if (!Array.isArray(labels)) return [];
  const seen = new Set<string>();
  for (const label of labels) {
    if (typeof label === "string" && label.trim() !== "") seen.add(label);
  }
  return Array.from(seen);
}

/** Hex colour per label name in an issue's `data`, for the labels a tracker colours. */
export function issueLabelColorsOf(data: unknown): Record<string, string> {
  if (!data || typeof data !== "object") return {};
  const colors = (data as { labelColors?: unknown }).labelColors;
  if (!colors || typeof colors !== "object" || Array.isArray(colors)) return {};
  return Object.fromEntries(
    Object.entries(colors).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string"
    )
  );
}

/** One colour per label name across rows of issue `data`. */
export function issueLabelColorsAcross(
  rows: Iterable<unknown>
): Record<string, string> {
  const colors: Record<string, string> = {};
  for (const data of rows) Object.assign(colors, issueLabelColorsOf(data));
  return colors;
}

/** Distinct labels across rows, sorted for an option list. */
export function distinctIssueLabels(rows: Iterable<unknown>): string[] {
  const seen = new Set<string>();
  for (const data of rows) {
    for (const label of issueLabelsOf(data)) seen.add(label);
  }
  return sortIssueLabels(Array.from(seen));
}

export function sortIssueLabels(labels: string[]): string[] {
  return [...labels].sort(
    (a, b) =>
      a.toLowerCase().localeCompare(b.toLowerCase()) || a.localeCompare(b)
  );
}

const hasLabels = (labels: string[]) => ({
  data: { path: "$.labels", array_contains: labels },
});

/**
 * Where-conditions for the label filter, to be AND'd by the caller with the
 * rest of the list's filter. No selection contributes nothing.
 *
 * "all": the issue carries every selected label (it may carry others).
 * "any": the issue carries at least one of them.
 */
export function issueLabelConditions(
  labels: string[],
  match: IssueLabelMatch
): Array<Record<string, unknown>> {
  if (labels.length === 0) return [];
  if (match === "all" || labels.length === 1) return [hasLabels(labels)];
  return [{ OR: labels.map((label) => hasLabels([label])) }];
}

/** The same filter for rows already loaded. */
export function matchesIssueLabels(
  data: unknown,
  labels: string[],
  match: IssueLabelMatch
): boolean {
  if (labels.length === 0) return true;
  const carried = new Set(issueLabelsOf(data));
  return match === "all"
    ? labels.every((label) => carried.has(label))
    : labels.some((label) => carried.has(label));
}
