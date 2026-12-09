import type { BatchTestRunSummaryResponse } from "~/app/api/test-runs/summaries/route";
import { apiFetch } from "~/lib/basePath";

/** The most run ids `/api/test-runs/summaries` accepts in one request. */
export const TEST_RUN_SUMMARIES_BATCH_SIZE = 100;

/**
 * Past this many runs a list stops asking for every summary up front and lets
 * each row that scrolls into view ask for its own.
 */
export const TEST_RUN_SUMMARIES_UPFRONT_LIMIT = 500;

/** Requests in flight at once. */
const CONCURRENCY = 4;

/**
 * Summaries for any number of runs. The route takes its ids in the query
 * string and refuses more than `TEST_RUN_SUMMARIES_BATCH_SIZE` of them, so a
 * longer list goes out as several requests and the answers are merged.
 */
export async function fetchTestRunSummaries(
  testRunIds: readonly number[]
): Promise<BatchTestRunSummaryResponse> {
  const merged: BatchTestRunSummaryResponse = { summaries: {} };
  if (testRunIds.length === 0) return merged;

  const chunks: number[][] = [];
  for (let i = 0; i < testRunIds.length; i += TEST_RUN_SUMMARIES_BATCH_SIZE) {
    chunks.push(testRunIds.slice(i, i + TEST_RUN_SUMMARIES_BATCH_SIZE));
  }

  let next = 0;
  const worker = async () => {
    while (next < chunks.length) {
      const chunk = chunks[next++];
      const response = await apiFetch(
        `/api/test-runs/summaries?testRunIds=${chunk.join(",")}`
      );
      if (!response.ok) {
        throw new Error("Failed to fetch batch test run summaries");
      }
      const part = (await response.json()) as BatchTestRunSummaryResponse;
      Object.assign(merged.summaries, part.summaries);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, chunks.length) }, worker)
  );
  return merged;
}
