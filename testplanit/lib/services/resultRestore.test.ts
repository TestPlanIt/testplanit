import { describe, expect, it, vi } from "vitest";

import { resultsOfEarlierRows } from "./resultRestore";

const at = (time: string) => new Date(`2026-12-31T${time}:00Z`);

const dbWith = (
  rows: Array<{
    id: number;
    removedAt: Date | null;
    takenAt: Date;
    leftOut?: boolean;
  }>
) => {
  const $queryRaw = vi.fn(async () => rows);
  return { db: { $queryRaw } as never, $queryRaw };
};

describe("resultsOfEarlierRows", () => {
  it("names a result that was removed before its run case took its rows again", async () => {
    const { db } = dbWith([
      { id: 1, removedAt: at("10:00"), takenAt: at("10:05") },
      { id: 2, removedAt: at("10:10"), takenAt: at("10:05") },
    ]);

    expect(await resultsOfEarlierRows(db, [{ id: 1 }, { id: 2 }])).toEqual([1]);
  });

  it("uses the time it is given in place of the stored one", async () => {
    const { db } = dbWith([{ id: 1, removedAt: null, takenAt: at("10:05") }]);

    expect(
      await resultsOfEarlierRows(db, [{ id: 1, deletedAt: at("10:00") }])
    ).toEqual([1]);
    expect(
      await resultsOfEarlierRows(db, [
        { id: 1, deletedAt: "2026-12-31T10:10:00Z" },
      ])
    ).toEqual([]);
  });

  it("does not name a result that has no time at all", async () => {
    const { db } = dbWith([{ id: 1, removedAt: null, takenAt: at("10:05") }]);

    expect(await resultsOfEarlierRows(db, [{ id: 1 }])).toEqual([]);
  });

  it("goes by when a result was recorded where its removal was not timed", async () => {
    const { db, $queryRaw } = dbWith([]);

    await resultsOfEarlierRows(db, [{ id: 1 }]);

    const [strings] = $queryRaw.mock.calls[0] as unknown as [
      TemplateStringsArray,
    ];
    expect(strings.join("?")).toContain(
      'COALESCE(r."deletedAt", r."executedAt") AS "removedAt"'
    );
  });

  it("names a result whose iteration its run case has left out, whenever it was removed", async () => {
    const { db } = dbWith([
      { id: 1, removedAt: at("10:10"), takenAt: at("10:05"), leftOut: true },
      { id: 2, removedAt: at("10:10"), takenAt: at("10:05"), leftOut: false },
    ]);

    expect(await resultsOfEarlierRows(db, [{ id: 1 }, { id: 2 }])).toEqual([1]);
  });

  it("asks about the results of iterations only, by id, with what says an iteration was left out", async () => {
    const { db, $queryRaw } = dbWith([]);

    await resultsOfEarlierRows(db, [{ id: 7 }, { id: 9 }]);

    const [strings, ids] = $queryRaw.mock.calls[0] as unknown as [
      TemplateStringsArray,
      number[],
    ];
    const sql = strings.join("?").replace(/\s+/g, " ");
    expect(sql).toContain(
      'FROM "TestRunResults" r JOIN "TestRunCaseIteration" i ON i.id = r."iterationId"'
    );
    expect(sql).toContain(
      '(i."isDeleted" AND i."dataSetSnapshotId" IS NULL AND NOT i."ciExtended") AS "leftOut"'
    );
    expect(ids).toEqual([7, 9]);
  });

  it("asks nothing when no result is given", async () => {
    const { db, $queryRaw } = dbWith([]);

    expect(await resultsOfEarlierRows(db, [])).toEqual([]);
    expect($queryRaw).not.toHaveBeenCalled();
  });
});
