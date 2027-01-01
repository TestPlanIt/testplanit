import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  deleteTestRunResult,
  isIssueLinkRefusedSubmitResultError,
  isPermissionDeniedSubmitResultError,
  submitTestRunResult,
  TEST_RUN_ALL_CASES_COMPLETED_EVENT,
  type TestRunAllCasesCompletedDetail,
} from "./test-run-result-submit";

const input = {
  testRunId: 7,
  testRunCaseId: 70,
  statusId: 2,
  attempt: 1,
  testRunCaseVersion: 1,
};

function mockFetchResponse(body: unknown, ok = true, status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok,
      status,
      json: async () => body,
    })
  );
}

describe("submitTestRunResult", () => {
  const received: TestRunAllCasesCompletedDetail[] = [];
  const listener = (event: Event) => {
    received.push(
      (event as CustomEvent<TestRunAllCasesCompletedDetail>).detail
    );
  };

  beforeEach(() => {
    received.length = 0;
    window.addEventListener(TEST_RUN_ALL_CASES_COMPLETED_EVENT, listener);
  });

  afterEach(() => {
    window.removeEventListener(TEST_RUN_ALL_CASES_COMPLETED_EVENT, listener);
    vi.unstubAllGlobals();
  });

  it("raises the all-cases-completed event for the run when the server reports the transition", async () => {
    mockFetchResponse({
      result: { id: 1 },
      runProgress: { allCasesJustCompleted: true },
    });

    const result = await submitTestRunResult(input);

    expect(result).toEqual({ id: 1 });
    expect(received).toEqual([{ testRunId: 7 }]);
  });

  it("stays quiet when the run is not yet fully recorded", async () => {
    mockFetchResponse({
      result: { id: 2 },
      runProgress: { allCasesJustCompleted: false },
    });

    await submitTestRunResult(input);

    expect(received).toEqual([]);
  });

  it("stays quiet for responses without run progress", async () => {
    mockFetchResponse({ result: { id: 3 } });

    await submitTestRunResult(input);

    expect(received).toEqual([]);
  });

  it("does not raise the event when the submission is rejected", async () => {
    mockFetchResponse({ error: "nope", code: "RUN_COMPLETED" }, false, 409);

    await expect(submitTestRunResult(input)).rejects.toMatchObject({
      status: 409,
      code: "RUN_COMPLETED",
    });
    expect(received).toEqual([]);
  });
});

describe("deleteTestRunResult", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // #804: a result deleted from another tab is still on this tab's list.
  // Deleting it again used to fail with "Something went wrong"; the caller
  // now goes on to refresh its list as it does after any delete.
  it("treats a result that is already gone as deleted", async () => {
    mockFetchResponse(
      { error: "Test run result not found", code: "RESULT_NOT_FOUND" },
      false,
      404
    );

    await expect(deleteTestRunResult(18)).resolves.toBeUndefined();
  });

  it("still rejects a delete the server refuses", async () => {
    mockFetchResponse(
      { error: "Permission denied", code: "PERMISSION_DENIED" },
      false,
      403
    );

    const error = await deleteTestRunResult(18).catch((e: unknown) => e);

    expect(isPermissionDeniedSubmitResultError(error)).toBe(true);
  });

  it("tells a refused issue link from a refused result", async () => {
    for (const code of ["ISSUES_NOT_PERMITTED", "ISSUE_OF_ANOTHER_PROJECT"]) {
      mockFetchResponse(
        { error: "An issue of another project cannot be linked here.", code },
        false,
        403
      );

      const error = await submitTestRunResult(input).catch((e: unknown) => e);

      expect(isIssueLinkRefusedSubmitResultError(error), code).toBe(true);
      expect((error as Error).message).toBe(
        "An issue of another project cannot be linked here."
      );
    }

    mockFetchResponse(
      { error: "Permission denied", code: "PERMISSION_DENIED" },
      false,
      403
    );
    const denied = await submitTestRunResult(input).catch((e: unknown) => e);
    expect(isIssueLinkRefusedSubmitResultError(denied)).toBe(false);
    expect(isIssueLinkRefusedSubmitResultError(null)).toBe(false);
  });

  it("still rejects a delete on a completed run", async () => {
    mockFetchResponse(
      { error: "This test run is completed", code: "RUN_COMPLETED" },
      false,
      409
    );

    await expect(deleteTestRunResult(18)).rejects.toMatchObject({
      status: 409,
      code: "RUN_COMPLETED",
    });
  });
});
