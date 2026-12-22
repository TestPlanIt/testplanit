import { apiFetch } from "~/lib/basePath";

/**
 * Move cases of a project to the trash, through
 * `POST /api/projects/[projectId]/cases/bulk-delete`: one request, whatever
 * the number of cases, and all of them are deleted or none is. Resolves to
 * the number of cases deleted; sends nothing for an empty list.
 */
export async function deleteCases(
  projectId: number,
  caseIds: readonly number[]
): Promise<number> {
  if (caseIds.length === 0) return 0;
  const response = await apiFetch(
    `/api/projects/${projectId}/cases/bulk-delete`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ caseIds }),
    }
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(
      body?.error ?? `Deleting the cases failed (${response.status})`
    );
  }
  const { deleted } = (await response.json()) as { deleted: number };
  return deleted;
}
