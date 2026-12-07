// URL state for the case opened in a test run's details sheet.
//
// `selectedCase` holds the repository case id. A run page that lists several
// configurations of a group shows the same case once per member run, so the
// case id alone cannot say which row was opened: `selectedRun` names the
// member run. It is written only in that multi-configuration view; without it
// the sheet belongs to the run in the page's path.

export const SELECTED_CASE_PARAM = "selectedCase";
export const SELECTED_RUN_PARAM = "selectedRun";

/** Open `caseId` in the details sheet, in `runId` when the row names a run. */
export function setSelectedRunCase(
  params: URLSearchParams,
  caseId: number,
  runId?: number | null
): void {
  params.set(SELECTED_CASE_PARAM, String(caseId));
  if (typeof runId === "number" && Number.isInteger(runId) && runId > 0) {
    params.set(SELECTED_RUN_PARAM, String(runId));
  } else {
    params.delete(SELECTED_RUN_PARAM);
  }
}

/** Close the details sheet. */
export function clearSelectedRunCase(params: URLSearchParams): void {
  params.delete(SELECTED_CASE_PARAM);
  params.delete(SELECTED_RUN_PARAM);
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
