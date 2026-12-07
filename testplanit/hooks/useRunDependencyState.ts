import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { useMemo } from "react";
import { schema } from "~/zenstack/schema";
import {
  DEPENDENCY_LINK_TYPE,
  resolveDependencyState,
  type CaseDependencyState,
} from "~/utils/caseDependencies";

/**
 * Dependency state of every case in each of `testRunIds`, keyed by run id and
 * then by repository case id — the client-side mirror of the server gate,
 * resolved by the same `resolveDependencyState` so a run marks exactly the
 * cases the server would refuse a result for.
 *
 * Each run is resolved on its own: the server gate looks only at the run the
 * result is for, so a prerequisite passed in one configuration's run does not
 * unblock the case in another's.
 *
 * Two lean ZenStack queries (the runs' live cases with their pass flag, and
 * the live `DEPENDS_ON` links whose dependant is in one of the runs). They
 * share the ZenStack cache keys every result submission already invalidates,
 * so the blocked badges update with the statuses. Callers pass
 * `enabled: false` when the project does not enforce dependencies; nothing is
 * fetched then.
 */
export function useRunsDependencyState(
  testRunIds: readonly (number | null | undefined)[],
  enabled: boolean
): Map<number, Map<number, CaseDependencyState>> {
  // Keyed on the ids' contents: callers build the array on every render.
  const idsKey = [
    ...new Set(
      testRunIds.filter((id): id is number => typeof id === "number" && id > 0)
    ),
  ]
    .sort((a, b) => a - b)
    .join(",");
  const ids = useMemo(
    () => (idsKey ? idsKey.split(",").map(Number) : []),
    [idsKey]
  );
  const active = enabled && ids.length > 0;
  const runScope = ids.length > 1 ? { in: ids } : (ids[0] ?? -1);

  const { data: runCases } = useClientQueries(schema).testRunCases.useFindMany(
    {
      where: { testRunId: runScope, isDeleted: false },
      select: {
        id: true,
        testRunId: true,
        repositoryCaseId: true,
        status: { select: { isSuccess: true } },
      },
    },
    { enabled: active }
  );

  const { data: links } = useClientQueries(
    schema
  ).repositoryCaseLink.useFindMany(
    {
      where: {
        type: DEPENDENCY_LINK_TYPE,
        isDeleted: false,
        caseA: {
          testRunCases: {
            some: { testRunId: runScope, isDeleted: false },
          },
        },
      },
      select: {
        caseAId: true,
        caseBId: true,
        caseB: { select: { name: true } },
      },
    },
    { enabled: active }
  );

  return useMemo(() => {
    const byRun = new Map<number, Map<number, CaseDependencyState>>();
    if (!active || !runCases || !links) return byRun;

    const casesByRun = new Map<number, typeof runCases>();
    for (const runCase of runCases) {
      // A single-run query is scoped to that run already.
      const runId = ids.length === 1 ? ids[0] : runCase.testRunId;
      const list = casesByRun.get(runId);
      if (list) list.push(runCase);
      else casesByRun.set(runId, [runCase]);
    }

    const dependencyLinks = links.map((link) => ({
      caseAId: link.caseAId,
      caseBId: link.caseBId,
      caseBName: link.caseB?.name ?? null,
    }));

    for (const [runId, cases] of casesByRun) {
      byRun.set(
        runId,
        resolveDependencyState({
          caseIds: cases.map((rc) => rc.repositoryCaseId),
          links: dependencyLinks,
          prerequisiteRunCases: cases.map((rc) => ({
            id: rc.id,
            repositoryCaseId: rc.repositoryCaseId,
            passed: rc.status?.isSuccess === true,
          })),
        })
      );
    }
    return byRun;
  }, [active, ids, runCases, links]);
}

/** `useRunsDependencyState` for one run, keyed by repository case id. */
export function useRunDependencyState(
  testRunId: number | null | undefined,
  enabled: boolean
): Map<number, CaseDependencyState> {
  const byRun = useRunsDependencyState([testRunId], enabled);
  return useMemo(
    () =>
      (typeof testRunId === "number" ? byRun.get(testRunId) : undefined) ??
      new Map<number, CaseDependencyState>(),
    [byRun, testRunId]
  );
}
