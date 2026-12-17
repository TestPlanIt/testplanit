import { describe, expect, it, vi } from "vitest";
import {
  parameterNamesOfColumns,
  sensitiveColumnsByDataSet,
  sensitiveNames,
  sensitiveNamesByRunCase,
  withSensitiveNames,
  type SensitiveColumnsReader,
} from "./sensitiveColumns";

const reader = (rows: {
  dataSets?: unknown[];
  versions?: unknown[];
  parameters?: unknown[];
  snapshots?: unknown[];
  runCases?: unknown[];
  assignments?: unknown[];
}): SensitiveColumnsReader => {
  const finder = (result: unknown[] = []) => ({
    findMany: vi.fn(async () => result as Record<string, unknown>[]),
  });
  return {
    dataSet: finder(rows.dataSets),
    dataSetVersion: finder(rows.versions),
    testCaseParameter: finder(rows.parameters),
    testRunCaseDataSetSnapshot: finder(rows.snapshots),
    testRunCases: finder(rows.runCases),
    caseSharedDataSetAssignment: finder(rows.assignments),
  };
};

describe("sensitiveNames", () => {
  it("lists the entries flagged sensitive", () => {
    expect(
      sensitiveNames([
        { name: "username", sensitive: false },
        { name: "password", sensitive: true },
        { name: "token", sensitive: true },
        "junk",
      ])
    ).toEqual(["password", "token"]);
    expect(sensitiveNames(null)).toEqual([]);
  });
});

describe("parameterNamesOfColumns", () => {
  it("gives each column under its own name and under its mapped parameter", () => {
    expect(
      parameterNamesOfColumns(["token"], { account: "user", token: "secret" })
    ).toEqual(["token", "secret"]);
  });

  it("keeps the column name when there is no mapping", () => {
    expect(parameterNamesOfColumns(["token"], undefined)).toEqual(["token"]);
    expect(parameterNamesOfColumns(["token"], { token: "" })).toEqual([
      "token",
    ]);
  });
});

describe("withSensitiveNames", () => {
  it("flags the listed names and keeps flags already set", () => {
    expect(
      withSensitiveNames(
        [
          { name: "username", sensitive: false, type: "STRING" },
          { name: "password", sensitive: true },
        ],
        new Set(["username"])
      )
    ).toEqual([
      { name: "username", sensitive: true, type: "STRING" },
      { name: "password", sensitive: true },
    ]);
  });

  it("adds a sensitive name the list does not carry", () => {
    expect(withSensitiveNames([], new Set(["apiKey"]))).toEqual([
      { name: "apiKey", sensitive: true },
    ]);
    expect(withSensitiveNames(undefined, new Set())).toEqual([]);
  });
});

describe("sensitiveColumnsByDataSet", () => {
  it("joins the owning case's sensitive parameters with the newest version's flags", async () => {
    const result = await sensitiveColumnsByDataSet(
      reader({
        dataSets: [
          { id: 1, ownerCaseId: 10 },
          { id: 2, ownerCaseId: null },
        ],
        versions: [
          {
            dataSetId: 2,
            parametersJson: [
              { name: "deleted", sensitive: true },
              { name: "opened", sensitive: true },
            ],
          },
          {
            dataSetId: 2,
            parametersJson: [
              { name: "token", sensitive: true },
              { name: "opened", sensitive: false },
            ],
          },
        ],
        parameters: [{ testCaseId: 10, name: "password" }],
      }),
      [1, 2]
    );

    expect(result.get(1)).toEqual(new Set(["password"]));
    // The newest version that has a column decides: a deleted one keeps its
    // flag, one that is no longer flagged does not.
    expect(result.get(2)).toEqual(new Set(["deleted", "token"]));
  });

  it("asks nothing for an empty list", async () => {
    const db = reader({});
    expect((await sensitiveColumnsByDataSet(db, [])).size).toBe(0);
    expect(db.dataSet.findMany).not.toHaveBeenCalled();
  });
});

describe("sensitiveNamesByRunCase", () => {
  it("joins the snapshot's flags, the case's flags now, and the source dataset's mapped columns", async () => {
    const result = await sensitiveNamesByRunCase(
      reader({
        runCases: [{ id: 100, repositoryCaseId: 10 }],
        snapshots: [
          {
            testRunCaseId: 100,
            sourceDataSetId: 2,
            parametersJson: [
              { name: "user", sensitive: false },
              { name: "pin", sensitive: true },
            ],
          },
        ],
        // Flagged on the case after the run was created.
        parameters: [{ testCaseId: 10, name: "user" }],
        dataSets: [{ id: 2, ownerCaseId: null }],
        versions: [
          {
            dataSetId: 2,
            parametersJson: [{ name: "token", sensitive: true }],
          },
        ],
        assignments: [
          { caseId: 10, sharedDataSetId: 2, mappingJson: { token: "secret" } },
        ],
      }),
      [100]
    );

    expect(result.get(100)).toEqual(
      new Set(["user", "pin", "token", "secret"])
    );
  });

  it("does not translate through a mapping that belongs to another dataset", async () => {
    const result = await sensitiveNamesByRunCase(
      reader({
        runCases: [{ id: 100, repositoryCaseId: 10 }],
        snapshots: [
          { testRunCaseId: 100, sourceDataSetId: 2, parametersJson: [] },
        ],
        dataSets: [{ id: 2, ownerCaseId: null }],
        versions: [
          {
            dataSetId: 2,
            parametersJson: [{ name: "token", sensitive: true }],
          },
        ],
        assignments: [
          { caseId: 10, sharedDataSetId: 9, mappingJson: { token: "secret" } },
        ],
      }),
      [100]
    );

    expect(result.get(100)).toEqual(new Set(["token"]));
  });

  it("gives every run case an entry, empty when nothing is flagged", async () => {
    const result = await sensitiveNamesByRunCase(
      reader({ runCases: [{ id: 100, repositoryCaseId: 10 }] }),
      [100, 101]
    );

    expect(result.get(100)).toEqual(new Set());
    expect(result.get(101)).toEqual(new Set());
  });
});
