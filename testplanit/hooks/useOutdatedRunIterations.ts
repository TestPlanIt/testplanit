import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "~/lib/basePath";
import type { RunCaseDataChanges } from "~/lib/services/runCaseDataChanges";

/** Root of the query keys below, for invalidating them together. */
export const OUTDATED_ITERATIONS_QUERY_ROOT = "run-outdated-iterations";

async function fetchOutdated(
  testRunId: number,
  testRunCaseId?: number
): Promise<RunCaseDataChanges[]> {
  const query = testRunCaseId ? `?testRunCaseId=${testRunCaseId}` : "";
  const response = await apiFetch(
    `/api/test-runs/${testRunId}/outdated-iterations${query}`
  );
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(payload?.error || "Failed to load outdated iterations");
  }
  return payload?.cases ?? [];
}

/**
 * Whether a run case is among the run's parameterized cases whose parameters
 * or dataset rows changed after the run copied them. Every row of the run's
 * case table asks; they share one request for the whole run.
 */
export function useIsRunCaseOutdated(
  testRunId: number | undefined,
  testRunCaseId: number | undefined,
  enabled: boolean
): boolean {
  const { data } = useQuery({
    queryKey: [OUTDATED_ITERATIONS_QUERY_ROOT, testRunId ?? null],
    queryFn: () => fetchOutdated(testRunId!),
    enabled: enabled && !!testRunId && !!testRunCaseId,
    // Comparing every case of a run is not free, and a test case's
    // parameters change rarely.
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    retry: false,
    select: (cases) =>
      cases.some((entry) => entry.testRunCaseId === testRunCaseId),
  });
  return data ?? false;
}

/**
 * What changed for one run case, asked afresh whenever the case is opened;
 * null when its copy is up to date.
 */
export function useOutdatedRunCase(
  testRunId: number,
  testRunCaseId: number,
  enabled: boolean
): RunCaseDataChanges | null {
  const { data } = useQuery({
    queryKey: [OUTDATED_ITERATIONS_QUERY_ROOT, testRunId, testRunCaseId],
    queryFn: () => fetchOutdated(testRunId, testRunCaseId),
    enabled,
    staleTime: 0,
    refetchOnWindowFocus: true,
    retry: false,
  });
  return data?.[0] ?? null;
}
