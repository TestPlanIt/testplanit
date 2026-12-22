import { describe, expect, it, vi } from "vitest";

import {
  MAX_PREFLIGHT_CASES,
  resolvePreflightCaseInputs,
} from "./preflightCaseInputs";

const caseRow = (
  id: number,
  options: {
    hasParameters?: boolean;
    ownerRows?: number;
    shared?: {
      dataSetId: number;
      pinnedRows?: number;
      deleted?: boolean;
    };
  } = {}
) => ({
  id,
  name: `Case ${id}`,
  hasParameters: options.hasParameters ?? true,
  ownedDataSets:
    options.ownerRows === undefined
      ? []
      : [{ _count: { rows: options.ownerRows } }],
  sharedDataSetAssignment: options.shared
    ? {
        sharedDataSetId: options.shared.dataSetId,
        pinnedVersionId: options.shared.pinnedRows === undefined ? null : 900,
        pinnedVersion:
          options.shared.pinnedRows === undefined
            ? null
            : { rowCount: options.shared.pinnedRows },
        sharedDataSet: {
          id: options.shared.dataSetId,
          version: 1,
          isDeleted: options.shared.deleted ?? false,
        },
      }
    : null,
});

const fakeDb = (
  cases: unknown[],
  versions: Array<{ dataSetId: number; version: number; rowCount: number }> = []
) => ({
  repositoryCases: { findMany: vi.fn().mockResolvedValue(cases) },
  dataSetVersion: {
    findMany: vi.fn(async (args: any) =>
      versions.filter((v) => args.where.dataSetId.in.includes(v.dataSetId))
    ),
  },
});

describe("resolvePreflightCaseInputs", () => {
  it("allows as many cases as the other bulk case routes", () => {
    expect(MAX_PREFLIGHT_CASES).toBe(50000);
  });

  it("reads nothing for an empty selection", async () => {
    const db = fakeDb([]);

    expect(
      await resolvePreflightCaseInputs(db, { caseIds: [], projectId: 7 })
    ).toEqual([]);
    expect(db.repositoryCases.findMany).not.toHaveBeenCalled();
  });

  it("asks only for live cases of the project among the given ids", async () => {
    const db = fakeDb([caseRow(1, { hasParameters: false })]);

    await resolvePreflightCaseInputs(db, { caseIds: [1, 2], projectId: 7 });

    expect(db.repositoryCases.findMany.mock.calls[0][0].where).toEqual({
      id: { in: [1, 2] },
      projectId: 7,
      isDeleted: false,
    });
  });

  it("reads the latest versions once, however many cases follow them", async () => {
    const cases = Array.from({ length: 5000 }, (_, i) =>
      caseRow(i + 1, { shared: { dataSetId: i % 2 === 0 ? 40 : 41 } })
    );
    const db = fakeDb(cases, [
      { dataSetId: 40, version: 1, rowCount: 100 },
      { dataSetId: 40, version: 3, rowCount: 12 },
      { dataSetId: 40, version: 2, rowCount: 50 },
      { dataSetId: 41, version: 1, rowCount: 8 },
    ]);

    const inputs = await resolvePreflightCaseInputs(db, {
      caseIds: cases.map((c) => c.id),
      projectId: 7,
    });

    expect(db.dataSetVersion.findMany).toHaveBeenCalledTimes(1);
    expect(db.dataSetVersion.findMany.mock.calls[0][0].where).toEqual({
      dataSetId: { in: [40, 41] },
    });
    // Dataset 40's highest version is 3, whatever order the rows come in.
    expect(inputs[0]).toEqual({
      caseId: 1,
      caseTitle: "Case 1",
      hasParameters: true,
      rowCount: 0,
      assignedRowCount: 12,
    });
    expect(inputs[1].assignedRowCount).toBe(8);
    expect(inputs).toHaveLength(5000);
  });

  it("does not read versions when no case follows a latest version", async () => {
    const db = fakeDb([
      caseRow(1, { hasParameters: false }),
      caseRow(2, { ownerRows: 6 }),
      caseRow(3, { shared: { dataSetId: 40, pinnedRows: 9 } }),
    ]);

    const inputs = await resolvePreflightCaseInputs(db, {
      caseIds: [1, 2, 3],
      projectId: 7,
    });

    expect(db.dataSetVersion.findMany).not.toHaveBeenCalled();
    expect(inputs.map((i) => [i.rowCount, i.assignedRowCount])).toEqual([
      [0, 0],
      [6, 0],
      [0, 9],
    ]);
  });

  it("lets a case's own dataset win over its shared one", async () => {
    const db = fakeDb(
      [caseRow(1, { ownerRows: 3, shared: { dataSetId: 40 } })],
      [{ dataSetId: 40, version: 1, rowCount: 500 }]
    );

    const [input] = await resolvePreflightCaseInputs(db, {
      caseIds: [1],
      projectId: 7,
    });

    expect(input.rowCount).toBe(3);
    expect(input.assignedRowCount).toBe(0);
    expect(db.dataSetVersion.findMany).not.toHaveBeenCalled();
  });

  it("counts nothing for a deleted shared dataset or one without versions", async () => {
    const db = fakeDb(
      [
        caseRow(1, { shared: { dataSetId: 40, deleted: true } }),
        caseRow(2, { shared: { dataSetId: 41 } }),
        caseRow(3, { ownerRows: 0, shared: { dataSetId: 42 } }),
      ],
      [
        { dataSetId: 40, version: 1, rowCount: 500 },
        { dataSetId: 42, version: 1, rowCount: 5 },
      ]
    );

    const inputs = await resolvePreflightCaseInputs(db, {
      caseIds: [1, 2, 3],
      projectId: 7,
    });

    expect(inputs.map((i) => i.assignedRowCount)).toEqual([0, 0, 5]);
    expect(db.dataSetVersion.findMany.mock.calls[0][0].where).toEqual({
      dataSetId: { in: [41, 42] },
    });
  });
});
