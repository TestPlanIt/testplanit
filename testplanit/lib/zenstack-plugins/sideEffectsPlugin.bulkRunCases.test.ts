/**
 * A run created with a nested `createMany` of its cases.
 *
 * The query hook takes the rows out of the create, and the after-create hook
 * of the run inserts them in chunks through the transaction-bound client it
 * is given. The two hooks share only an AsyncLocalStorage frame, so this test
 * runs them the way the ORM does: the mutation hook fires inside `proceed`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/queues", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/queues")>()),
  getNotificationQueue: () => ({ add: vi.fn(async () => ({ id: "job" })) }),
}));
vi.mock("~/lib/webhooks/event-emitters/testRunEvents", () => ({
  emitTestRunCreated: vi.fn(() => Promise.resolve()),
  emitTestRunDuplicated: vi.fn(() => Promise.resolve()),
  emitTestRunUpdateEvents: vi.fn(() => Promise.resolve()),
}));

import { RUN_CASES_INSERT_CHUNK } from "~/lib/runCaseBulkCreate";
import { emitTestRunCreated } from "~/lib/webhooks/event-emitters/testRunEvents";
import { sideEffectsPlugin } from "./sideEffectsPlugin";

const onQuery = (sideEffectsPlugin as any).onQuery;
const afterEntityMutation = (sideEffectsPlugin as any).onEntityMutation.$all
  .afterEntityMutation;

const rowsOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    repositoryCaseId: index + 1,
    order: index,
  }));

/** The unplugged reader the query hook's guards use; none of them fire here. */
const reader = () => ({
  testRuns: { findUnique: vi.fn(async () => null), findFirst: vi.fn() },
  testRunCases: { findMany: vi.fn(async () => []) },
  projects: { findUnique: vi.fn(async () => null) },
});

/**
 * Run a `TestRuns.create` through both hooks. `proceed` stands in for the
 * ORM's insert: it records the args it was given and fires the after-create
 * hook for the new run with a transaction client.
 */
async function createRun(data: Record<string, unknown>, runId = 77) {
  const createMany = vi.fn(async () => ({ count: 0 }));
  const tx = { testRunCases: { createMany } };
  const proceeded: any[] = [];
  const proceed = vi.fn(async (args: any) => {
    proceeded.push(JSON.parse(JSON.stringify(args)));
    await afterEntityMutation({
      model: "TestRuns",
      action: "create",
      client: tx,
      loadAfterMutationEntities: async () => [
        { id: runId, projectId: 7, stateId: 1, duplicatedFromId: null },
      ],
      beforeMutationEntities: undefined,
    });
    return { id: runId };
  });

  const result = await onQuery({
    model: "TestRuns",
    operation: "create",
    args: { data },
    proceed,
    client: { $unuseAll: reader, $unuse: reader, $auth: { id: "user-1" } },
  });

  return { result, createMany, proceeded };
}

describe("sideEffectsPlugin — run created with a nested createMany", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps the cases out of the run's own insert", async () => {
    const { proceeded, result } = await createRun({
      name: "Regression",
      projectId: 7,
      testCases: { createMany: { data: rowsOf(3) } },
    });

    expect(result).toEqual({ id: 77 });
    expect(proceeded[0].data).toEqual({ name: "Regression", projectId: 7 });
  });

  it("inserts the cases for the new run in chunks, inside the create", async () => {
    const rows = rowsOf(RUN_CASES_INSERT_CHUNK + 5);

    const { createMany } = await createRun({
      name: "Regression",
      projectId: 7,
      testCases: { createMany: { data: rows } },
    });

    expect(createMany).toHaveBeenCalledTimes(2);
    const sent = createMany.mock.calls.flatMap(([args]: any[]) => args.data);
    expect(sent).toEqual(rows.map((row) => ({ ...row, testRunId: 77 })));
  });

  it("inserts the cases before the run's created event is emitted", async () => {
    const { createMany } = await createRun({
      projectId: 7,
      testCases: { createMany: { data: rowsOf(2) } },
    });

    expect(createMany).toHaveBeenCalledTimes(1);
    expect(emitTestRunCreated).toHaveBeenCalledTimes(1);
    expect(createMany.mock.invocationCallOrder[0]).toBeLessThan(
      (emitTestRunCreated as any).mock.invocationCallOrder[0]
    );
  });

  it("fails the create when a chunk fails", async () => {
    const tx = {
      testRunCases: {
        createMany: vi.fn(async () => {
          throw new Error("duplicate key");
        }),
      },
    };
    const proceed = async () => {
      await afterEntityMutation({
        model: "TestRuns",
        action: "create",
        client: tx,
        loadAfterMutationEntities: async () => [{ id: 77, projectId: 7 }],
        beforeMutationEntities: undefined,
      });
      return { id: 77 };
    };

    await expect(
      onQuery({
        model: "TestRuns",
        operation: "create",
        args: {
          data: {
            projectId: 7,
            testCases: { createMany: { data: rowsOf(1) } },
          },
        },
        proceed,
        client: { $unuseAll: reader, $unuse: reader, $auth: { id: "user-1" } },
      })
    ).rejects.toThrow("duplicate key");
  });

  it("leaves a create with nested `create` rows as it was", async () => {
    const create = [{ repositoryCase: { connect: { id: 4 } }, order: 0 }];

    const { proceeded, createMany } = await createRun({
      projectId: 7,
      testCases: { create },
    });

    expect(proceeded[0].data.testCases).toEqual({ create });
    expect(createMany).not.toHaveBeenCalled();
  });

  it("inserts nothing when a later run is created outside that create", async () => {
    await createRun({
      projectId: 7,
      testCases: { createMany: { data: rowsOf(2) } },
    });
    const createMany = vi.fn(async () => ({ count: 0 }));

    await afterEntityMutation({
      model: "TestRuns",
      action: "create",
      client: { testRunCases: { createMany } },
      loadAfterMutationEntities: async () => [{ id: 78, projectId: 7 }],
      beforeMutationEntities: undefined,
    });

    expect(createMany).not.toHaveBeenCalled();
  });
});
