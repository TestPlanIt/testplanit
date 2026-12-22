/**
 * A run created together with its cases, in bulk.
 *
 * A run create that lists its cases as nested `create` entries inserts them
 * one statement at a time: 1,000 cases took about seven seconds, 10,000 over a
 * minute. A nested `createMany` is one statement for all of them, which is
 * fast but cannot hold many rows: Postgres takes at most 65,535 parameters in
 * a statement, and each row uses about ten.
 *
 * So the cases of a nested `createMany` are taken out of the create before it
 * runs and inserted, in statements of `RUN_CASES_INSERT_CHUNK` rows, by the
 * hook that runs after the run's insert inside the same transaction. The run
 * and its cases still commit or roll back together, and everything that
 * follows the create (the events, the search index, the audit entry) sees the
 * finished run.
 *
 * The rows travel from the query hook to the mutation hook in an
 * AsyncLocalStorage frame around the create, because the two hooks share
 * nothing else.
 */
import { AsyncLocalStorage } from "node:async_hooks";

/** Case rows per insert statement. */
export const RUN_CASES_INSERT_CHUNK = 2000;

export interface DeferredRunCases {
  /** The `createMany` rows, without the run's id. */
  rows: Array<Record<string, unknown>>;
  skipDuplicates: boolean;
  /** Set once the rows have been handed to a run, so they go in only once. */
  taken: boolean;
}

export const deferredRunCasesStore = new AsyncLocalStorage<DeferredRunCases>();

type RunCreateArgs = {
  data?: {
    testCases?: {
      createMany?: { data?: unknown; skipDuplicates?: unknown };
    } & Record<string, unknown>;
  } & Record<string, unknown>;
};

/**
 * Take the nested `testCases.createMany` out of a run create's args. Returns
 * null, and leaves the args alone, when there is none. Any other nested write
 * on `testCases` stays where it is.
 */
export function takeNestedRunCases(args: unknown): DeferredRunCases | null {
  const data = (args as RunCreateArgs | undefined)?.data;
  const nested = data?.testCases;
  const createMany = nested?.createMany;
  if (!data || !nested || !createMany || createMany.data == null) return null;

  const rows = (
    Array.isArray(createMany.data) ? createMany.data : [createMany.data]
  ).filter(
    (row): row is Record<string, unknown> => !!row && typeof row === "object"
  );

  delete nested.createMany;
  if (Object.keys(nested).length === 0) delete data.testCases;

  return {
    rows,
    skipDuplicates: createMany.skipDuplicates === true,
    taken: false,
  };
}

type RunCaseWriter = {
  testRunCases: {
    createMany(args: {
      data: Array<Record<string, unknown>>;
      skipDuplicates?: boolean;
    }): Promise<unknown>;
  };
};

/**
 * Insert the cases waiting for the run that was just created. Call from the
 * after-create hook of a run, with that hook's transaction-bound client. Does
 * nothing outside a create that carried a nested `createMany`.
 */
export async function insertDeferredRunCases(
  client: unknown,
  testRunId: number
): Promise<void> {
  const deferred = deferredRunCasesStore.getStore();
  if (!deferred || deferred.taken) return;
  deferred.taken = true;

  const writer = client as RunCaseWriter;
  for (
    let start = 0;
    start < deferred.rows.length;
    start += RUN_CASES_INSERT_CHUNK
  ) {
    await writer.testRunCases.createMany({
      data: deferred.rows
        .slice(start, start + RUN_CASES_INSERT_CHUNK)
        .map((row) => ({ ...row, testRunId })),
      ...(deferred.skipDuplicates ? { skipDuplicates: true } : {}),
    });
  }
}
