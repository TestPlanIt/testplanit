import { apiFetch } from "~/lib/basePath";
import type { RunCaseSelectionKey } from "~/lib/execution/selection";

/** Ids per request; the case query route hydrates at most this many rows. */
const CHUNK = 1000;

/** What assigning a run case, or adding a result to it, needs to know. */
export interface SelectedRunCase {
  /** Repository case id. */
  id: number;
  name: string;
  templateId: number;
  currentVersion: number;
  testRunCaseId?: number;
  testRunId?: number;
}

const SELECT = {
  id: true,
  testRunId: true,
  repositoryCase: {
    select: { id: true, name: true, templateId: true, currentVersion: true },
  },
} as const;

interface Row {
  id: number;
  testRunId: number;
  repositoryCase: {
    id: number;
    name: string;
    templateId: number;
    currentVersion: number;
  };
}

/**
 * The selected cases of a run, in the order they were selected. A selection
 * can reach cases the table has not loaded: those are read here, in groups
 * and in the body of a POST, and the loaded ones are used as they are. A case
 * that has left the run since it was selected is left out.
 */
export async function fetchSelectedRunCases<T extends SelectedRunCase>({
  projectId,
  testRunIds,
  selection,
  loaded,
}: {
  projectId: number;
  testRunIds: readonly number[];
  selection: { ids: readonly number[]; keyedBy: RunCaseSelectionKey };
  loaded: readonly T[];
}): Promise<SelectedRunCase[]> {
  const byRunCase = selection.keyedBy === "testRunCaseId";
  const found = new Map<number, SelectedRunCase>();
  for (const row of loaded) {
    const key = byRunCase ? row.testRunCaseId : row.id;
    if (key !== undefined) found.set(key, row);
  }

  const missing = selection.ids.filter((id) => !found.has(id));
  // One configuration has one row per case. Several have one per case and
  // run, and are always looked up by the row's own id.
  for (let start = 0; start < missing.length; start += CHUNK) {
    const ids = missing.slice(start, start + CHUNK);
    const response = await apiFetch(`/api/projects/${projectId}/cases/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        testRunIds,
        where: {
          isDeleted: false,
          [byRunCase ? "id" : "repositoryCaseId"]: { in: ids },
        },
        select: SELECT,
        take: CHUNK,
      }),
    });
    if (!response.ok) {
      throw new Error(
        `Failed to read the selected run cases (status ${response.status})`
      );
    }
    const body = (await response.json()) as { cases?: Row[] | null };
    for (const row of body.cases ?? []) {
      found.set(byRunCase ? row.id : row.repositoryCase.id, {
        ...row.repositoryCase,
        testRunCaseId: row.id,
        testRunId: row.testRunId,
      });
    }
  }

  return selection.ids.flatMap((id) => found.get(id) ?? []);
}
