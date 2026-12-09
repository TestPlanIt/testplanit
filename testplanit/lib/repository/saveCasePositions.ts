import { apiFetch } from "~/lib/basePath";

export interface CasePosition {
  /** A case id in the repository list, a run case id in a run's list. */
  id: number;
  order: number;
}

/**
 * Save the positions a drag-reorder changed, through
 * `POST /api/projects/[projectId]/cases/reorder`: one request, whatever the
 * number of rows. Pass `testRunId` for a run's case list. Resolves to the
 * number of rows whose position changed; sends nothing for an empty list.
 */
export async function saveCasePositions(
  projectId: number,
  positions: readonly CasePosition[],
  testRunId?: number
): Promise<number> {
  if (positions.length === 0) return 0;
  const response = await apiFetch(`/api/projects/${projectId}/cases/reorder`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ positions, testRunId }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(
      body?.error ?? `Saving the new order failed (${response.status})`
    );
  }
  const { updated } = (await response.json()) as { updated: number };
  return updated;
}
