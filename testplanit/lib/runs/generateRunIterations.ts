import { apiFetch } from "~/lib/basePath";

export type RunIterationsOutcome =
  | { state: "done"; iterationCount: number }
  | { state: "started"; jobId: string; iterationCount: number }
  | { state: "refused"; iterationCount: number; cap: number }
  | { state: "failed"; message?: string };

/**
 * Gives the data-driven cases just added to a run their iterations. Cases
 * that have them are left alone.
 */
export async function generateRunIterations(
  testRunId: number
): Promise<RunIterationsOutcome> {
  try {
    const res = await apiFetch(
      `/api/test-runs/${testRunId}/generate-iterations`,
      { method: "POST" }
    );
    const body = await res.json().catch(() => null);
    const iterationCount = body?.iterationCount ?? 0;
    if (res.status === 422 && body?.refused) {
      return { state: "refused", iterationCount, cap: body.cap ?? 0 };
    }
    if (!res.ok) {
      return { state: "failed", message: body?.error ?? `HTTP ${res.status}` };
    }
    return body?.async === true
      ? { state: "started", jobId: String(body.jobId), iterationCount }
      : { state: "done", iterationCount };
  } catch (err) {
    console.error("[generate-iterations]", err);
    return {
      state: "failed",
      message: err instanceof Error ? err.message : undefined,
    };
  }
}
