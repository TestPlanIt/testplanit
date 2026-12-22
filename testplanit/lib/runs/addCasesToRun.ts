import { apiFetch } from "~/lib/basePath";

/** The most case ids one request to the add-cases route may carry. */
export const MAX_RUN_CASES_PER_REQUEST = 2000;

export interface AddCasesToRunResult {
  /** Cases that were new to the run. */
  added: number;
  /** Cases that had been removed from the run and are back in it. */
  restored: number;
  /** Cases the run already listed. */
  alreadyInRun: number;
  /** Cases left out: unreadable, in another project, or not eligible. */
  skipped: number;
}

export interface AddCasesToRunOptions {
  /** Assignee per case id, applied to the cases the call creates. */
  assignments?: Record<number, string>;
  /** Called after each request with the number of case ids sent so far. */
  onProgress?: (sent: number, total: number) => void;
}

/**
 * Add repository cases to a run through
 * `POST /api/test-runs/[testRunId]/cases`, a request per
 * `MAX_RUN_CASES_PER_REQUEST` ids, in the order given. Stops at the first
 * request that fails; the cases sent before it stay in the run, and calling
 * again with the same ids finishes the job.
 */
export async function addCasesToRun(
  testRunId: number,
  caseIds: readonly number[],
  options: AddCasesToRunOptions = {}
): Promise<AddCasesToRunResult> {
  const total: AddCasesToRunResult = {
    added: 0,
    restored: 0,
    alreadyInRun: 0,
    skipped: 0,
  };
  for (
    let start = 0;
    start < caseIds.length;
    start += MAX_RUN_CASES_PER_REQUEST
  ) {
    const batch = caseIds.slice(start, start + MAX_RUN_CASES_PER_REQUEST);
    let assignments: Record<string, string> | undefined;
    if (options.assignments) {
      for (const caseId of batch) {
        const userId = options.assignments[caseId];
        if (userId) (assignments ??= {})[String(caseId)] = userId;
      }
    }
    const response = await apiFetch(`/api/test-runs/${testRunId}/cases`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ caseIds: batch, assignments }),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;
      throw new Error(
        body?.error ?? `Adding cases to the run failed (${response.status})`
      );
    }
    const part = (await response.json()) as AddCasesToRunResult;
    total.added += part.added;
    total.restored += part.restored;
    total.alreadyInRun += part.alreadyInRun;
    total.skipped += part.skipped;
    options.onProgress?.(
      Math.min(start + batch.length, caseIds.length),
      caseIds.length
    );
  }
  return total;
}
