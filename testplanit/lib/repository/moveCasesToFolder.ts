import { apiFetch } from "~/lib/basePath";

/**
 * Move cases to another folder of their project, through
 * `POST /api/projects/[projectId]/cases/move`: one request, whatever the
 * number of cases, and all of them move or none do. Resolves to the number
 * of cases that changed folder; sends nothing for an empty list.
 */
export async function moveCasesToFolder(
  projectId: number,
  caseIds: readonly number[],
  folderId: number
): Promise<number> {
  if (caseIds.length === 0) return 0;
  const response = await apiFetch(`/api/projects/${projectId}/cases/move`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ caseIds, folderId }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(
      body?.error ?? `Moving the cases failed (${response.status})`
    );
  }
  const { moved } = (await response.json()) as { moved: number };
  return moved;
}
