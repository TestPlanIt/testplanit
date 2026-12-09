import { describe, expect, it, vi } from "vitest";
import {
  deferredRunCasesStore,
  insertDeferredRunCases,
  RUN_CASES_INSERT_CHUNK,
  takeNestedRunCases,
} from "./runCaseBulkCreate";

const rowsOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    repositoryCaseId: index + 1,
    order: index,
  }));

describe("takeNestedRunCases", () => {
  it("takes the createMany rows out and drops the emptied relation", () => {
    const args = {
      data: {
        name: "Run",
        testCases: { createMany: { data: rowsOf(3) } },
      },
    };

    const taken = takeNestedRunCases(args);

    expect(taken).toEqual({
      rows: rowsOf(3),
      skipDuplicates: false,
      taken: false,
    });
    expect(args.data).toEqual({ name: "Run" });
  });

  it("leaves any other nested write on the relation in place", () => {
    const create = [{ repositoryCase: { connect: { id: 9 } }, order: 0 }];
    const args = {
      data: {
        testCases: { create, createMany: { data: rowsOf(2) } },
      },
    };

    const taken = takeNestedRunCases(args);

    expect(taken?.rows).toHaveLength(2);
    expect(args.data.testCases).toEqual({ create });
  });

  it("accepts a single row and the skipDuplicates flag", () => {
    const args = {
      data: {
        testCases: {
          createMany: {
            data: { repositoryCaseId: 5, order: 0 },
            skipDuplicates: true,
          },
        },
      },
    };

    expect(takeNestedRunCases(args)).toEqual({
      rows: [{ repositoryCaseId: 5, order: 0 }],
      skipDuplicates: true,
      taken: false,
    });
  });

  it("returns null and changes nothing when there is no nested createMany", () => {
    const nestedCreate = {
      data: {
        testCases: {
          create: [{ repositoryCase: { connect: { id: 1 } }, order: 0 }],
        },
      },
    };
    const snapshot = JSON.parse(JSON.stringify(nestedCreate));

    expect(takeNestedRunCases(nestedCreate)).toBeNull();
    expect(nestedCreate).toEqual(snapshot);
    expect(takeNestedRunCases({ data: { name: "Run" } })).toBeNull();
    expect(takeNestedRunCases(undefined)).toBeNull();
  });
});

describe("insertDeferredRunCases", () => {
  const writer = () => {
    const createMany = vi.fn(async (_args: any) => ({ count: 0 }));
    return { createMany, client: { testRunCases: { createMany } } };
  };

  it("does nothing outside a create that carried cases", async () => {
    const { client, createMany } = writer();

    await insertDeferredRunCases(client, 12);

    expect(createMany).not.toHaveBeenCalled();
  });

  it("inserts the rows in statements of the chunk size, each with the run's id", async () => {
    const { client, createMany } = writer();
    const rows = rowsOf(RUN_CASES_INSERT_CHUNK * 2 + 7);

    await deferredRunCasesStore.run(
      { rows, skipDuplicates: false, taken: false },
      () => insertDeferredRunCases(client, 12)
    );

    expect(createMany).toHaveBeenCalledTimes(3);
    const sent = createMany.mock.calls.map(
      ([args]: any[]) => args.data as Array<Record<string, unknown>>
    );
    expect(sent.map((chunk) => chunk.length)).toEqual([
      RUN_CASES_INSERT_CHUNK,
      RUN_CASES_INSERT_CHUNK,
      7,
    ]);
    expect(sent.flat()).toEqual(rows.map((row) => ({ ...row, testRunId: 12 })));
    expect(createMany.mock.calls[0][0]).not.toHaveProperty("skipDuplicates");
  });

  it("passes skipDuplicates on when the create asked for it", async () => {
    const { client, createMany } = writer();

    await deferredRunCasesStore.run(
      { rows: rowsOf(1), skipDuplicates: true, taken: false },
      () => insertDeferredRunCases(client, 12)
    );

    expect(createMany.mock.calls[0][0].skipDuplicates).toBe(true);
  });

  it("inserts the rows once, however often the hook fires", async () => {
    const { client, createMany } = writer();

    await deferredRunCasesStore.run(
      { rows: rowsOf(2), skipDuplicates: false, taken: false },
      async () => {
        await insertDeferredRunCases(client, 12);
        await insertDeferredRunCases(client, 13);
      }
    );

    expect(createMany).toHaveBeenCalledTimes(1);
    expect(createMany.mock.calls[0][0].data[0].testRunId).toBe(12);
  });

  it("lets a failed insert reach the caller, so the create rolls back", async () => {
    const createMany = vi.fn(async () => {
      throw new Error("duplicate key");
    });

    await expect(
      deferredRunCasesStore.run(
        { rows: rowsOf(1), skipDuplicates: false, taken: false },
        () => insertDeferredRunCases({ testRunCases: { createMany } }, 12)
      )
    ).rejects.toThrow("duplicate key");
  });
});
