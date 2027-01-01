/**
 * Mocked-tx unit tests for materializeIterations.
 *
 * Companion to iterationFanOut.integration.test.ts (which exercises a real
 * db.$transaction). This file covers:
 *   - The `rowIndex` (NOT iterationOrder) field name at the type level
 *   - Progress callback cadence math
 *   - Empty-result short-circuit (no parameterized cases)
 *   - Per-case JSON shape (parametersJson + rowsJson augmentation)
 *
 * These checks would NOT have caught the Phase 1 column-not-found bug
 * (mocked tx accepts any column name) — the integration test is the
 * authoritative gate. This file just gives fast feedback in CI.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { materializeIterations, refreshIterations } from "./iterationFanOut";

interface MockTx {
  testRuns: { findUnique: ReturnType<typeof vi.fn> };
  testRunCases: {
    findMany: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  testCaseParameter: { findMany: ReturnType<typeof vi.fn> };
  dataSet: { findFirst: ReturnType<typeof vi.fn> };
  caseSharedDataSetAssignment: { findUnique: ReturnType<typeof vi.fn> };
  dataSetVersion: {
    findUnique: ReturnType<typeof vi.fn>;
    findFirst: ReturnType<typeof vi.fn>;
  };
  testRunCaseDataSetSnapshot: { upsert: ReturnType<typeof vi.fn> };
  testRunCaseIteration: {
    findMany: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    createMany: ReturnType<typeof vi.fn>;
  };
  $executeRaw: ReturnType<typeof vi.fn>;
  $queryRaw: ReturnType<typeof vi.fn>;
}

/** The lock on the run case, and the answer to whether a copy gives other rows. */
const rawReads = (changed: boolean) =>
  vi.fn(async (strings: TemplateStringsArray) =>
    strings[0].includes('"TestRunCases"') ? [{ id: 50 }] : [{ changed }]
  );

function buildTx(overrides: Partial<MockTx> = {}): MockTx {
  return {
    testRuns: {
      findUnique: vi.fn().mockResolvedValue({ id: 1, projectId: 100 }),
    },
    testRunCases: {
      findMany: vi.fn().mockResolvedValue([]),
      update: vi.fn().mockResolvedValue(undefined),
    },
    testCaseParameter: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    dataSet: {
      findFirst: vi.fn().mockResolvedValue(null),
    },
    caseSharedDataSetAssignment: {
      findUnique: vi.fn().mockResolvedValue(null),
    },
    dataSetVersion: {
      findUnique: vi.fn().mockResolvedValue(null),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    testRunCaseDataSetSnapshot: {
      upsert: vi.fn().mockResolvedValue({ id: 999 }),
    },
    testRunCaseIteration: {
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn(),
      update: vi.fn(),
      createMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    $executeRaw: vi.fn().mockResolvedValue(1),
    $queryRaw: rawReads(true),
    ...overrides,
  };
}

describe("materializeIterations (mocked tx)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("throws when the test run does not exist", async () => {
    const tx = buildTx({
      testRuns: { findUnique: vi.fn().mockResolvedValue(null) },
    });
    await expect(materializeIterations(1, tx as any)).rejects.toThrow(
      /TestRun 1 not found/
    );
  });

  it("returns iterationCount=0 and skips dataset queries when no parameterized cases exist", async () => {
    const tx = buildTx();
    const result = await materializeIterations(1, tx as any);
    expect(result).toEqual({
      iterationCount: 0,
      parameterizedRunCaseCount: 0,
      perRunCase: [],
    });
    expect(tx.dataSet.findFirst).not.toHaveBeenCalled();
    expect(tx.testRunCaseDataSetSnapshot.upsert).not.toHaveBeenCalled();
    expect(tx.testRunCaseIteration.createMany).not.toHaveBeenCalled();
  });

  it("uses rowIndex (NOT iterationOrder) when creating iterations", async () => {
    const tx = buildTx({
      testRunCases: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 50,
            repositoryCaseId: 200,
            repositoryCase: { id: 200, name: "C", projectId: 100 },
          },
        ]),
        update: vi.fn().mockResolvedValue(undefined),
      },
      testCaseParameter: {
        findMany: vi.fn().mockResolvedValue([
          {
            name: "x",
            type: "STRING",
            sensitive: false,
            required: false,
            defaultValue: null,
            order: 0,
            lookupDataSetId: null,
          },
        ]),
      },
      dataSet: {
        findFirst: vi.fn().mockResolvedValue({
          id: 7,
          name: "ds",
          rows: [
            { id: 1, rowIndex: 0, label: "a", valuesJson: { x: 1 } },
            { id: 2, rowIndex: 1, label: "b", valuesJson: { x: 2 } },
          ],
        }),
      },
    });
    await materializeIterations(1, tx as any);
    expect(tx.testRunCaseIteration.createMany).toHaveBeenCalledTimes(1);
    const call = tx.testRunCaseIteration.createMany.mock.calls[0][0];
    expect(call.data).toEqual([
      expect.objectContaining({ rowIndex: 0, label: "a" }),
      expect.objectContaining({ rowIndex: 1, label: "b" }),
    ]);
    // Negative assertion — should never use iterationOrder.
    for (const row of call.data) {
      expect(row).not.toHaveProperty("iterationOrder");
    }
  });

  it("writes parametersJson and an augmented rowsJson to the snapshot", async () => {
    const tx = buildTx({
      testRunCases: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 50,
            repositoryCaseId: 200,
            repositoryCase: { id: 200, name: "C", projectId: 100 },
          },
        ]),
        update: vi.fn().mockResolvedValue(undefined),
      },
      testCaseParameter: {
        findMany: vi.fn().mockResolvedValue([
          {
            name: "u",
            type: "STRING",
            sensitive: false,
            required: true,
            defaultValue: null,
            order: 0,
          },
          {
            name: "p",
            type: "STRING",
            sensitive: true,
            required: true,
            defaultValue: null,
            order: 1,
          },
        ]),
      },
      dataSet: {
        findFirst: vi.fn().mockResolvedValue({
          id: 7,
          name: "myds",
          rows: [
            {
              id: 11,
              rowIndex: 0,
              label: "a",
              valuesJson: { u: "x", p: "secret" },
            },
          ],
        }),
      },
    });
    await materializeIterations(1, tx as any);
    expect(tx.testRunCaseDataSetSnapshot.upsert).toHaveBeenCalledTimes(1);
    const created =
      tx.testRunCaseDataSetSnapshot.upsert.mock.calls[0][0].create;
    expect(created.testRunCaseId).toBe(50);
    expect(created.sourceDataSetId).toBe(7);
    expect(created.sourceDataSetName).toBe("myds");
    expect(Array.isArray(created.parametersJson)).toBe(true);
    expect(created.parametersJson).toHaveLength(2);
    expect(Array.isArray(created.rowsJson)).toBe(true);
    expect(created.rowsJson).toEqual([
      {
        sourceRowId: 11,
        rowIndex: 0,
        label: "a",
        valuesJson: { u: "x", p: "secret" },
      },
    ]);
  });

  it("falls back to '(no dataset)' name when the case has no attached dataset", async () => {
    const tx = buildTx({
      testRunCases: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 50,
            repositoryCaseId: 200,
            repositoryCase: { id: 200, name: "C", projectId: 100 },
          },
        ]),
        update: vi.fn().mockResolvedValue(undefined),
      },
      dataSet: { findFirst: vi.fn().mockResolvedValue(null) },
    });
    await materializeIterations(1, tx as any);
    const created =
      tx.testRunCaseDataSetSnapshot.upsert.mock.calls[0][0].create;
    expect(created.sourceDataSetId).toBeNull();
    expect(created.sourceDataSetName).toBe("(no dataset)");
    expect(created.rowsJson).toEqual([]);
    // No iterations created when there are zero rows.
    expect(tx.testRunCaseIteration.createMany).not.toHaveBeenCalled();
  });

  it("updates TestRunCases.totalIterations to the row count for each case", async () => {
    const tx = buildTx({
      testRunCases: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 50,
            repositoryCaseId: 200,
            repositoryCase: { id: 200, name: "C", projectId: 100 },
          },
        ]),
        update: vi.fn().mockResolvedValue(undefined),
      },
      testCaseParameter: {
        findMany: vi.fn().mockResolvedValue([
          {
            name: "x",
            type: "STRING",
            sensitive: false,
            required: false,
            defaultValue: null,
            order: 0,
            lookupDataSetId: null,
          },
        ]),
      },
      dataSet: {
        findFirst: vi.fn().mockResolvedValue({
          id: 7,
          name: "ds",
          rows: [
            { id: 1, rowIndex: 0, label: null, valuesJson: {} },
            { id: 2, rowIndex: 1, label: null, valuesJson: {} },
            { id: 3, rowIndex: 2, label: null, valuesJson: {} },
          ],
        }),
      },
    });
    await materializeIterations(1, tx as any);
    expect(tx.testRunCases.update).toHaveBeenCalledWith({
      where: { id: 50 },
      data: {
        totalIterations: 3,
        passedIterations: 0,
        failedIterations: 0,
        skippedIterations: 0,
      },
    });
  });

  it("invokes onProgress at the configured cadence and on the last case", async () => {
    const onProgress = vi.fn();
    const cases = Array.from({ length: 5 }).map((_, i) => ({
      id: i + 1,
      repositoryCaseId: 100 + i,
      repositoryCase: { id: 100 + i, name: `C${i}`, projectId: 100 },
    }));
    const tx = buildTx({
      testRunCases: {
        findMany: vi.fn().mockResolvedValue(cases),
        update: vi.fn().mockResolvedValue(undefined),
      },
      dataSet: {
        findFirst: vi.fn().mockResolvedValue({ id: 1, name: "ds", rows: [] }),
      },
    });
    await materializeIterations(1, tx as any, {
      progressIntervalCases: 2,
      onProgress,
    });
    // Cases 1..5, interval=2 → fires on cases 2 and 4 (cadence) plus case 5 (last).
    expect(onProgress).toHaveBeenCalledTimes(3);
    expect(onProgress.mock.calls.map((c) => c[0].processedCases)).toEqual([
      2, 4, 5,
    ]);
  });

  const oneCase = (dataset: object, parameters: object[] = []) =>
    buildTx({
      testRunCases: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 50,
            repositoryCaseId: 200,
            repositoryCase: { id: 200, name: "C", projectId: 100 },
          },
        ]),
        update: vi.fn(),
      },
      testCaseParameter: {
        findMany: vi.fn().mockResolvedValue(
          parameters.map((p) => ({
            defaultValue: null,
            lookupDataSetId: null,
            ...p,
          }))
        ),
      },
      dataSet: { findFirst: vi.fn().mockResolvedValue(dataset) },
    });

  it("fills in defaults, leaves out values of deleted parameters and closes index gaps", async () => {
    const tx = oneCase(
      {
        id: 7,
        name: "ds",
        rows: [
          { id: 3, rowIndex: 4, label: null, valuesJson: { a: "", gone: "s" } },
          { id: 4, rowIndex: 9, label: null, valuesJson: { a: "x", b: false } },
        ],
      },
      [
        { name: "a", defaultValue: "d" },
        { name: "b", defaultValue: true },
      ]
    );
    await materializeIterations(1, tx as any);
    const { data } = tx.testRunCaseIteration.createMany.mock.calls[0][0];
    expect(data.map((row: any) => [row.rowIndex, row.valuesJson])).toEqual([
      [0, { a: "d", b: true }],
      [1, { a: "x", b: false }],
    ]);
  });

  it("reuses the indexes of a case put back into the run", async () => {
    const tx = oneCase(
      {
        id: 7,
        name: "ds",
        rows: [{ id: 3, rowIndex: 0, label: "new", valuesJson: { a: "x" } }],
      },
      [{ name: "a" }]
    );
    tx.testRunCaseIteration.findMany.mockResolvedValue([
      { id: 81, rowIndex: 0 },
      { id: 82, rowIndex: 1 },
    ]);
    await materializeIterations(1, tx as any);
    expect(tx.testRunCaseIteration.updateMany).toHaveBeenCalledWith({
      where: { testRunCaseId: 50, isDeleted: false },
      data: { isDeleted: true },
    });
    expect(tx.testRunCaseIteration.update).toHaveBeenCalledTimes(1);
    expect(tx.testRunCaseIteration.update.mock.calls[0][0]).toMatchObject({
      where: { id: 81 },
      data: { label: "new", isDeleted: false, statusId: null },
    });
    expect(tx.testRunCaseIteration.createMany).not.toHaveBeenCalled();
  });

  it("clears what an iteration outside the new copy held, after the rows of the copy are filled", async () => {
    const tx = oneCase(
      {
        id: 7,
        name: "ds",
        rows: [{ id: 3, rowIndex: 0, label: "new", valuesJson: { a: "x" } }],
      },
      [{ name: "a" }]
    );
    tx.testRunCaseIteration.findMany.mockResolvedValue([
      { id: 81, rowIndex: 0 },
      { id: 82, rowIndex: 1 },
    ]);
    await materializeIterations(1, tx as any);
    expect(tx.testRunCaseIteration.updateMany).toHaveBeenLastCalledWith({
      where: { testRunCaseId: 50, isDeleted: true },
      data: { valuesJson: {}, dataSetSnapshotId: null, ciExtended: false },
    });
    expect(
      tx.testRunCaseIteration.updateMany.mock.invocationCallOrder.at(-1)
    ).toBeGreaterThan(
      tx.testRunCaseIteration.update.mock.invocationCallOrder[0]
    );
  });

  it("stamps a copy that replaces another with the database's time", async () => {
    const tx = oneCase(
      {
        id: 7,
        name: "ds",
        rows: [{ id: 3, rowIndex: 0, label: "new", valuesJson: { a: "x" } }],
      },
      [{ name: "a" }]
    );
    tx.testRunCaseIteration.findMany.mockResolvedValue([
      { id: 81, rowIndex: 0 },
    ]);
    await materializeIterations(1, tx as any);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    const [strings, snapshotId] = tx.$executeRaw.mock.calls[0];
    expect(strings.join("?")).toContain('"snapshotAt" = clock_timestamp()');
    expect(snapshotId).toBe(999);
    expect(
      tx.testRunCaseDataSetSnapshot.upsert.mock.calls[0][0].update
    ).toHaveProperty("snapshotAt");
  });

  it("leaves the copy's time alone when it takes the same rows again", async () => {
    const tx = oneCase(
      {
        id: 7,
        name: "ds",
        rows: [{ id: 3, rowIndex: 0, label: "same", valuesJson: { a: "x" } }],
      },
      [{ name: "a" }]
    );
    tx.$queryRaw = rawReads(false);
    tx.testRunCaseIteration.findMany.mockResolvedValue([
      { id: 81, rowIndex: 0 },
    ]);
    await materializeIterations(1, tx as any);

    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(
      tx.testRunCaseDataSetSnapshot.upsert.mock.calls[0][0].update
    ).not.toHaveProperty("snapshotAt");
    const [strings, runCaseId, parameters, rows] = tx.$queryRaw.mock.calls[1];
    expect(strings.join("?")).toContain('s."rowsJson" = ?::jsonb');
    expect(runCaseId).toBe(50);
    expect(JSON.parse(parameters)).toEqual([
      expect.objectContaining({ name: "a" }),
    ]);
    expect(JSON.parse(rows)).toEqual([
      expect.objectContaining({ rowIndex: 0, valuesJson: { a: "x" } }),
    ]);
  });

  it("takes the run case before it reads or writes its rows", async () => {
    const tx = oneCase(
      {
        id: 7,
        name: "ds",
        rows: [{ id: 3, rowIndex: 0, label: "new", valuesJson: { a: "x" } }],
      },
      [{ name: "a" }]
    );
    await materializeIterations(1, tx as any);

    const [strings, runCaseId] = tx.$queryRaw.mock.calls[0];
    expect(strings.join("?")).toBe(
      'SELECT id FROM "TestRunCases" WHERE id = ? FOR UPDATE'
    );
    expect(runCaseId).toBe(50);
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.testRunCaseDataSetSnapshot.upsert.mock.invocationCallOrder[0]
    );
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.testCaseParameter.findMany.mock.invocationCallOrder[0]
    );
  });

  it("copies no rows for a case that has no parameters", async () => {
    const tx = oneCase(
      {
        id: 7,
        name: "ds",
        rows: [{ id: 3, rowIndex: 0, label: "left", valuesJson: { a: "x" } }],
      },
      []
    );
    const result = await materializeIterations(1, tx as any);
    expect(result.iterationCount).toBe(0);
    expect(tx.testRunCaseIteration.createMany).not.toHaveBeenCalled();
    expect(
      tx.testRunCaseDataSetSnapshot.upsert.mock.calls[0][0].create
    ).toMatchObject({ parametersJson: [], rowsJson: [] });
  });

  it("clears nothing for a run case that has no iterations yet", async () => {
    const tx = oneCase(
      {
        id: 7,
        name: "ds",
        rows: [{ id: 3, rowIndex: 0, label: "new", valuesJson: { a: "x" } }],
      },
      [{ name: "a" }]
    );
    await materializeIterations(1, tx as any);
    expect(tx.testRunCaseIteration.updateMany).not.toHaveBeenCalled();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });
});

describe("refreshIterations (mocked tx)", () => {
  it("holds the run cases, in id order, before it picks the ones without results", async () => {
    const tx = buildTx();

    await refreshIterations(1, [9, 4], tx as any);

    const [strings, ids] = tx.$queryRaw.mock.calls[0];
    expect(strings.join("?")).toBe(
      'SELECT id FROM "TestRunCases" WHERE id = ANY(?::int[]) ORDER BY id FOR UPDATE'
    );
    expect(ids).toEqual([9, 4]);
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.testRunCases.findMany.mock.invocationCallOrder[0]
    );
    expect(tx.testRunCases.findMany.mock.calls[0][0]).toMatchObject({
      where: { results: { none: { isDeleted: false } } },
      orderBy: { id: "asc" },
    });
  });
});
