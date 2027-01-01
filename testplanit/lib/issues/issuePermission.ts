/** What a refused issue write is told, wherever it was refused. */
export const ISSUES_NOT_PERMITTED_MESSAGE =
  "You do not have permission to add or edit issues in this project.";

/** What attaching an issue written in the app for another project is told. */
export const ISSUE_OF_ANOTHER_PROJECT_MESSAGE =
  "An issue of another project cannot be linked here.";

/**
 * The issues a write attaches or detaches when it replaces `current` with
 * `next`. Nothing when the write leaves the links alone, which is what
 * `next` being undefined means.
 */
export function changedIssueIds(
  current: readonly number[],
  next: readonly number[] | undefined
): number[] {
  if (next === undefined) return [];
  const before = new Set(current);
  const after = new Set(next);
  return [
    ...[...after].filter((id) => !before.has(id)),
    ...[...before].filter((id) => !after.has(id)),
  ];
}

/** The issues a write attaches when it replaces `current` with `next`. */
export function addedIssueIds(
  current: readonly number[],
  next: readonly number[] | undefined
): number[] {
  if (next === undefined) return [];
  const before = new Set(current);
  return [...new Set(next)].filter((id) => !before.has(id));
}

/**
 * Whether a model API write can reach an issue or an issue link. Every model
 * and relation field that leads to one carries "issue" in its name, so the
 * request is read as text and no shape is missed; a request this says no to
 * and that reaches one all the same is refused by writeGatePlugin, which
 * takes an unanswered question as no.
 */
export function writeMayReachIssues(
  path: readonly string[],
  body: unknown
): boolean {
  let text = path.join("/");
  try {
    text += JSON.stringify(body ?? null);
  } catch {
    return true;
  }
  return text.toLowerCase().includes("issue");
}
