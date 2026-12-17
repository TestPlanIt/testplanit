import { isUntestedStatus } from "./untestedStatus";

// URL state for the case opened in a test run's details sheet.
//
// `selectedCase` holds the repository case id. A run page that lists several
// configurations of a group shows the same case once per member run, so the
// case id alone cannot say which row was opened: `selectedRun` names the
// member run. It is written only in that multi-configuration view; without it
// the sheet belongs to the run in the page's path.
//
// `showResult` says the sheet shows a result of the case: it opens at the
// result history with that result expanded. The value `1` asks for the case's
// latest result in this run, which changes with every retest. A result
// reference (`manual-12`, `junit-7`) names one saved result for good: an edit
// keeps its id, and a retest is a new result with its own. The param goes when
// the reader steps to the previous or next case, opens a case the plain way,
// or closes the sheet.

export const SELECTED_CASE_PARAM = "selectedCase";
export const SELECTED_RUN_PARAM = "selectedRun";
export const SHOW_RESULT_PARAM = "showResult";
/** The iteration shown of the open case. It means nothing for another case. */
export const ITERATION_PARAM = "iteration";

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
  params.delete(ITERATION_PARAM);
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
  params.delete(ITERATION_PARAM);
}

/** Whether `showResult` asks for a result of the open case. */
export function parseShowResultParam(
  value: string | null | undefined
): boolean {
  return value === "1" || parseShowResultRef(value) !== null;
}

/** A hand-recorded result or an automated one: the two have separate ids. */
export type ResultKind = "manual" | "junit";

const RESULT_REF_RE = /^(manual|junit)-[1-9]\d*$/;

/** How a URL names one saved result. The result history keys its rows the same way. */
export function resultRef(kind: ResultKind, resultId: number): string {
  return `${kind}-${resultId}`;
}

/**
 * The one result `showResult` names, or null when it asks for the latest
 * result or for none.
 */
export function parseShowResultRef(
  value: string | null | undefined
): string | null {
  return value && RESULT_REF_RE.test(value) ? value : null;
}

/**
 * The path that opens one saved result, without locale or origin. A
 * hand-recorded result opens in its run, in the case's details sheet. An
 * automated result opens on the case's own page: an automated run has no
 * details sheet.
 */
export function resultLinkPath(
  input:
    | {
        kind: "manual";
        projectId: number;
        runId: number;
        caseId: number;
        resultId: number;
      }
    | { kind: "junit"; projectId: number; caseId: number; resultId: number }
): string {
  const params = new URLSearchParams();
  if (input.kind === "manual") {
    params.set(SELECTED_CASE_PARAM, String(input.caseId));
    params.set(SHOW_RESULT_PARAM, resultRef("manual", input.resultId));
    return `/projects/runs/${input.projectId}/${input.runId}?${params.toString()}`;
  }
  params.set(SHOW_RESULT_PARAM, resultRef("junit", input.resultId));
  return `/projects/repository/${input.projectId}/${input.caseId}?${params.toString()}`;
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
