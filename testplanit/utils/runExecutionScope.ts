/**
 * Which of a run's cases the execution panel steps through, and which one
 * "Start manual testing" opens, given the case list's active filters.
 */

export interface RunExecutionCase {
  repositoryCaseId: number;
  order: number;
}

/**
 * The run's cases narrowed to the filtered list. The open case always stays
 * in: recording a result can move it out of the filter (an Untested filter,
 * say), and the panel still needs its place to find the previous and next
 * case. `filteredCaseIds` is null while the filtered list is unknown, which
 * leaves every case in.
 */
export function scopeRunCasesToFilter<T extends RunExecutionCase>(
  runCases: readonly T[],
  filteredCaseIds: readonly number[] | null,
  openCaseId: number | null
): T[] {
  if (filteredCaseIds === null) return [...runCases];
  const inFilter = new Set(filteredCaseIds);
  return runCases.filter(
    (runCase) =>
      inFilter.has(runCase.repositoryCaseId) ||
      runCase.repositoryCaseId === openCaseId
  );
}

export interface StartCandidate extends RunExecutionCase {
  isUntested: boolean;
  isAutomated: boolean;
  /** Its prerequisites in this run have not passed yet. */
  isBlocked: boolean;
}

/**
 * The case "Start manual testing" opens: the first in run order that still
 * needs a manual result and can be executed now. When none is left it is the
 * first case, so the button still opens the list it sits above. Null when
 * there are no cases.
 */
export function pickStartCase(cases: readonly StartCandidate[]): number | null {
  const ordered = [...cases].sort(
    (a, b) => a.order - b.order || a.repositoryCaseId - b.repositoryCaseId
  );
  const next = ordered.find(
    (candidate) =>
      candidate.isUntested && !candidate.isAutomated && !candidate.isBlocked
  );
  return (next ?? ordered[0])?.repositoryCaseId ?? null;
}
