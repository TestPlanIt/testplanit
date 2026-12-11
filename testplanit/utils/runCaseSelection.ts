import { isUntestedStatus } from "./untestedStatus";

// URL state for the case opened in a test run's details sheet.
//
// `selectedCase` holds the repository case id. A run page that lists several
// configurations of a group shows the same case once per member run, so the
// case id alone cannot say which row was opened: `selectedRun` names the
// member run. It is written only in that multi-configuration view; without it
// the sheet belongs to the run in the page's path.
//
// `showResult` says the sheet shows the case's result in this run: it opens at
// the result history with that result expanded. It goes when the reader steps
// to the previous or next case, opens a case the plain way, or closes the
// sheet.

export const SELECTED_CASE_PARAM = "selectedCase";
export const SELECTED_RUN_PARAM = "selectedRun";
export const SHOW_RESULT_PARAM = "showResult";

/**
 * Open `caseId` in the details sheet, in `runId` when the row names a run,
 * and at its result in that run when `showResult` is set.
 */
export function setSelectedRunCase(
  params: URLSearchParams,
  caseId: number,
  runId?: number | null,
  showResult = false
): void {
  params.set(SELECTED_CASE_PARAM, String(caseId));
  if (typeof runId === "number" && Number.isInteger(runId) && runId > 0) {
    params.set(SELECTED_RUN_PARAM, String(runId));
  } else {
    params.delete(SELECTED_RUN_PARAM);
  }
  if (showResult) {
    params.set(SHOW_RESULT_PARAM, "1");
  } else {
    params.delete(SHOW_RESULT_PARAM);
  }
}

/** Close the details sheet. */
export function clearSelectedRunCase(params: URLSearchParams): void {
  params.delete(SELECTED_CASE_PARAM);
  params.delete(SELECTED_RUN_PARAM);
  params.delete(SHOW_RESULT_PARAM);
}

/** Whether `showResult` asks for the open case's result. */
export function parseShowResultParam(
  value: string | null | undefined
): boolean {
  return value === "1";
}

/**
 * Whether a run case has a result to show. A result recorded by hand counts
 * whatever its status. An automated result is not counted on the run case, so
 * a status other than Untested stands in for it: imports and seeds write the
 * Untested status on cases nobody has run.
 */
export function runCaseHasResult(runCase: {
  liveResultCount?: number | null;
  status?: { systemName?: string | null } | null;
}): boolean {
  if ((runCase.liveResultCount ?? 0) > 0) return true;
  return runCase.status != null && !isUntestedStatus(runCase.status);
}

/** The run id in `selectedRun`, or null when absent or not a positive integer. */
export function parseSelectedRunParam(
  value: string | null | undefined
): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * The run whose copy of the selected case the details sheet shows: the run
 * named by `selectedRun`, or the page's own run when the param is absent.
 */
export function resolveSheetRunId(
  pageRunId: number,
  selectedRunParam: string | null | undefined
): number {
  return parseSelectedRunParam(selectedRunParam) ?? pageRunId;
}

/**
 * Whether a table row is the one opened in the details sheet. With a
 * `selectedRun` in the URL only that run's row matches; rows of the other
 * configurations share the case id and must not light up with it.
 */
export function isSelectedRunCaseRow(
  row: { id: number; testRunId?: number | null },
  selectedCaseId: number | null,
  selectedRunId: number | null
): boolean {
  if (selectedCaseId == null || row.id !== selectedCaseId) return false;
  if (selectedRunId == null || row.testRunId == null) return true;
  return row.testRunId === selectedRunId;
}
