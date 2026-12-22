import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { apiFetch } from "~/lib/basePath";

/** Case ids per request; the case query route hydrates at most this many. */
const CHUNK = 1000;

export interface SelectedCaseFolder {
  id: number;
  folderId: number | null;
}

async function fetchCaseFolders(
  projectId: number,
  caseIds: readonly number[]
): Promise<SelectedCaseFolder[]> {
  const rows: SelectedCaseFolder[] = [];
  for (let start = 0; start < caseIds.length; start += CHUNK) {
    const response = await apiFetch(`/api/projects/${projectId}/cases/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        where: {
          id: { in: caseIds.slice(start, start + CHUNK) },
          isDeleted: false,
        },
        select: { id: true, folderId: true },
        take: CHUNK,
      }),
    });
    if (!response.ok) {
      throw new Error(
        `Failed to look up the selected cases (status ${response.status})`
      );
    }
    const body = (await response.json()) as {
      cases?: SelectedCaseFolder[] | null;
    };
    rows.push(...(body.cases ?? []));
  }
  return rows;
}

/**
 * The folder of each selected case, for a selection of any size. The ids go
 * in the body of a POST, in groups: a selection of a few thousand cases does
 * not fit in the URL of a GET. Returns an empty list until the answer is in,
 * and while `enabled` is false.
 */
export function useSelectedCaseFolders(
  projectId: number,
  caseIds: readonly number[],
  enabled: boolean
): SelectedCaseFolder[] {
  // The ids stay out of the key (there can be tens of thousands); a
  // fingerprint that moves whenever the selection does stands in.
  const selectionKey = useMemo(() => {
    let sum = 0;
    for (let i = 0; i < caseIds.length; i++) {
      sum = (sum * 31 + caseIds[i]) % 2147483647;
    }
    return `${caseIds.length}:${sum}`;
  }, [caseIds]);

  const { data } = useQuery({
    queryKey: ["selectedCaseFolders", projectId, selectionKey],
    queryFn: () => fetchCaseFolders(projectId, caseIds),
    enabled: enabled && caseIds.length > 0,
    staleTime: 0,
  });
  return data ?? EMPTY;
}

const EMPTY: SelectedCaseFolder[] = [];
