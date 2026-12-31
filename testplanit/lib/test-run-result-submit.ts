import { operationIdRef } from "~/lib/zenstackFetcher";
import { apiFetch } from "~/lib/basePath";

/** A step result recorded or edited with its result. */
export interface StepResultInput {
  /** Set to update a step result the result already has. */
  id?: number;
  stepId: number;
  sharedStepItemId?: number | null;
  statusId: number;
  notes?: unknown;
  evidence?: unknown;
  elapsed?: number | null;
  issueIds?: number[];
}

export interface SubmitTestRunResultInput {
  testRunId: number;
  testRunCaseId: number;
  statusId: number;
  notes?: unknown;
  evidence?: unknown;
  elapsed?: number | null;
  /** Left out, the server takes the case's next free number. */
  attempt?: number;
  testRunCaseVersion: number;
  issueIds?: number[];
  inProgressStateId?: number | null;
  /**
   * When set, the result is recorded against a specific iteration of a
   * parameterized test case. The server runs the worst-of rollup, updates
   * counters, and emits the iteration-scoped audit event.
   */
  iterationId?: number;
  /**
   * Custom result field values to persist atomically with the result. Each
   * `value` is the client-encoded field value (stringified for rich/object
   * types, a primitive string otherwise). The server enforces any required
   * fields on the case's template and rejects with REQUIRED_FIELDS_MISSING.
   */
  fieldValues?: Array<{ fieldId: number; value: unknown }>;
  /** Step results, written in the same transaction as the result. */
  stepResults?: Array<Omit<StepResultInput, "id">>;
}

export interface SubmitTestRunResultResponse {
  result: {
    id: number;
  };
  runProgress?: {
    /** This result moved the run from <100% to 100% completed cases. */
    allCasesJustCompleted: boolean;
  };
}

/**
 * Window event raised when a submitted result moves its run to 100%
 * completed cases. The run detail page listens and offers to complete the
 * run; results are recorded from several components (case details, the
 * Add Result modal, iteration panels), so the single submit helper is the
 * one place that knows.
 */
export const TEST_RUN_ALL_CASES_COMPLETED_EVENT = "testRunAllCasesCompleted";

export interface TestRunAllCasesCompletedDetail {
  testRunId: number;
}

export type SubmitResultError = Error & {
  status?: number;
  code?: string;
  /** `DEPENDENCIES_NOT_PASSED` only: the prerequisites keeping the case blocked. */
  blockedBy?: Array<{
    testRunCaseId: number;
    repositoryCaseId: number;
    name: string | null;
  }>;
};

/**
 * A refusal about the issues the result links. Its message says which rule,
 * and the result itself may be submitted without them.
 */
export function isIssueLinkRefusedSubmitResultError(
  error: unknown
): error is SubmitResultError {
  if (!error || typeof error !== "object") {
    return false;
  }

  const code = (error as SubmitResultError).code;

  return code === "ISSUES_NOT_PERMITTED" || code === "ISSUE_OF_ANOTHER_PROJECT";
}

export function isPermissionDeniedSubmitResultError(
  error: unknown
): error is SubmitResultError {
  if (!error || typeof error !== "object") {
    return false;
  }

  const submitError = error as SubmitResultError;

  return submitError.status === 403 || submitError.code === "PERMISSION_DENIED";
}

/**
 * True when the server rejected the submission because the outcome changed
 * relative to the prior attempt but no justification was supplied.
 */
export function isJustificationRequiredSubmitResultError(
  error: unknown
): error is SubmitResultError {
  if (!error || typeof error !== "object") {
    return false;
  }

  return (error as SubmitResultError).code === "JUSTIFICATION_REQUIRED";
}

/**
 * True when the server rejected the submission because a required result
 * field was missing or empty.
 */
export function isRequiredFieldsMissingSubmitResultError(
  error: unknown
): error is SubmitResultError {
  if (!error || typeof error !== "object") {
    return false;
  }

  return (error as SubmitResultError).code === "REQUIRED_FIELDS_MISSING";
}

/**
 * True when the server rejected the submission because the project requires a
 * linked issue on a failure-class result and none was provided.
 */
export function isIssueRequiredOnFailureSubmitResultError(
  error: unknown
): error is SubmitResultError {
  if (!error || typeof error !== "object") {
    return false;
  }

  return (error as SubmitResultError).code === "ISSUE_REQUIRED_ON_FAILURE";
}

/**
 * True when the server refused the result because the project enforces test
 * case dependencies and a case this one depends on has not passed in the run.
 */
export function isDependenciesNotPassedSubmitResultError(
  error: unknown
): error is SubmitResultError {
  if (!error || typeof error !== "object") {
    return false;
  }

  return (error as SubmitResultError).code === "DEPENDENCIES_NOT_PASSED";
}

/**
 * True when an edit was rejected because the result's in-place edit window
 * has closed (a correction must be a new attempt instead).
 */
export function isEditWindowExpiredResultError(
  error: unknown
): error is SubmitResultError {
  if (!error || typeof error !== "object") {
    return false;
  }

  return (error as SubmitResultError).code === "EDIT_WINDOW_EXPIRED";
}

export interface EditTestRunResultInput {
  resultId: number;
  statusId: number;
  notes?: unknown;
  evidence?: unknown;
  elapsed?: number | null;
  testRunCaseVersion?: number;
  issueIds?: number[];
  /**
   * Custom result field values to persist atomically with the edit. Each
   * `value` is the client-encoded field value (stringified for rich/object
   * types, a primitive otherwise). The server enforces required fields and
   * rejects with REQUIRED_FIELDS_MISSING.
   */
  fieldValues?: Array<{ fieldId: number; value: unknown }>;
  /**
   * Step results to update (with `id`) or add, written in the same
   * transaction as the edit. A step result being updated may leave out
   * `statusId` to keep its status.
   */
  stepResults?: Array<
    Omit<StepResultInput, "statusId"> & { statusId?: number }
  >;
}

/**
 * Edits an existing manual result through the guarded server endpoint, which
 * enforces the edit window, required fields, and flip justification atomically
 * with the result + field-value writes (the same gates as recording a result).
 */
export async function editTestRunResult(
  input: EditTestRunResultInput
): Promise<SubmitTestRunResultResponse["result"]> {
  const editHeaders: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (operationIdRef.current) {
    editHeaders["X-Operation-Id"] = operationIdRef.current;
  }
  const response = await apiFetch("/api/test-runs/edit-result", {
    method: "POST",
    headers: editHeaders,
    body: JSON.stringify(input),
  });

  const payload = (await response.json().catch(() => null)) as {
    error?: string;
    code?: string;
    result?: SubmitTestRunResultResponse["result"];
  } | null;

  if (!response.ok || !payload?.result) {
    const error = new Error(
      payload?.error || "Failed to edit test run result"
    ) as SubmitResultError;
    error.status = response.status;
    error.code = payload?.code;
    throw error;
  }

  return payload.result;
}

/**
 * Soft-deletes a result through the guarded server endpoint, which re-derives
 * the owning run-case's status from the results that remain. Going through the
 * ZenStack model API instead would flip `isDeleted` and leave the run showing
 * the removed result's outcome.
 */
export async function deleteTestRunResult(resultId: number): Promise<void> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (operationIdRef.current) {
    headers["X-Operation-Id"] = operationIdRef.current;
  }
  const response = await apiFetch("/api/test-runs/delete-result", {
    method: "POST",
    headers,
    body: JSON.stringify({ resultId }),
  });

  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as {
      error?: string;
      code?: string;
    } | null;
    // Already deleted from another tab or by another user: the caller's list
    // is stale and what it asked for already holds.
    if (payload?.code === "RESULT_NOT_FOUND") return;
    const error = new Error(
      payload?.error || "Failed to delete test run result"
    ) as SubmitResultError;
    error.status = response.status;
    error.code = payload?.code;
    throw error;
  }
}

export async function submitTestRunResult(
  input: SubmitTestRunResultInput
): Promise<SubmitTestRunResultResponse["result"]> {
  // Stamp the shared operationId (minted by the result modal's beginOperation)
  // so this raw fetch and the step-result mutations the modal also issues land
  // under ONE operationId — the correlation worker then groups the whole "record
  // result" action together and the step rows inherit the run's name/project.
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (operationIdRef.current) {
    headers["X-Operation-Id"] = operationIdRef.current;
  }
  const response = await apiFetch("/api/test-runs/submit-result", {
    method: "POST",
    headers,
    body: JSON.stringify(input),
  });

  const payload = (await response.json().catch(() => null)) as {
    error?: string;
    code?: string;
    blockedBy?: SubmitResultError["blockedBy"];
    result?: SubmitTestRunResultResponse["result"];
    runProgress?: SubmitTestRunResultResponse["runProgress"];
  } | null;

  if (!response.ok || !payload?.result) {
    const error = new Error(
      payload?.error || "Failed to submit test run result"
    ) as SubmitResultError;
    error.status = response.status;
    error.code = payload?.code;
    error.blockedBy = payload?.blockedBy;
    throw error;
  }

  if (
    payload.runProgress?.allCasesJustCompleted &&
    typeof window !== "undefined"
  ) {
    window.dispatchEvent(
      new CustomEvent<TestRunAllCasesCompletedDetail>(
        TEST_RUN_ALL_CASES_COMPLETED_EVENT,
        { detail: { testRunId: input.testRunId } }
      )
    );
  }

  return payload.result;
}
