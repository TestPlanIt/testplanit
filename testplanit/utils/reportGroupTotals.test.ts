import { describe, expect, it } from "vitest";
import {
  copyRowRecords,
  distinctTotal,
  keepRowRecords,
} from "./reportGroupTotals";
import { groupResults, type GroupAccumulator } from "./reportGrouping";
import {
  createIssueTrackingMetricRegistry,
  createRepositoryStatsMetricRegistry,
  createTestExecutionMetricRegistry,
  createUserEngagementMetricRegistry,
} from "./reportUtils";
import { groupEngagementRows } from "./resultUnion";

const count: GroupAccumulator<{ n: number }> = {
  create: () => ({ n: 0 }),
  add: (acc) => {
    acc.n++;
  },
  finalize: (acc) => ({ count: acc.n }),
};
const uniqueRuns: GroupAccumulator<Set<number>> = {
  create: () => new Set(),
  add: (acc, result) => {
    acc.add(result.testRunId);
  },
  finalize: (acc) => ({ runs: acc.size }),
  distinct: true,
};
const sum = (rows: any[], key: string) =>
  rows.reduce((total, row) => total + row[key], 0);

describe("distinctTotal", () => {
  it("counts a test run once when its results have several statuses", () => {
    const rows = groupResults(
      [
        { configKey: "A", statusId: 1, testRunId: 7 },
        { configKey: "A", statusId: 2, testRunId: 7 },
        { configKey: "A", statusId: 2, testRunId: 8 },
      ],
      ["configKey", "statusId"],
      uniqueRuns
    );
    expect(sum(rows, "runs")).toBe(3);
    expect(distinctTotal(rows, "runs")).toBe(2);
    // Only the rows passed in count, so a value filter is respected.
    expect(
      distinctTotal(
        rows.filter((row) => row.statusId === 1),
        "runs"
      )
    ).toBe(1);
  });

  it("counts a record with two tags once", () => {
    const rows = groupResults(
      [
        { statusId: 1, caseTags: [{ tagId: 10 }, { tagId: 20 }] },
        { statusId: 1, caseTags: [{ tagId: 10 }] },
      ],
      ["statusId", "tagId"],
      count
    );
    expect(sum(rows, "count")).toBe(3);
    expect(distinctTotal(rows, "count")).toBe(2);
  });

  it("counts a record once when parent folders include their subfolders", () => {
    const rows = groupResults(
      [{ statusId: 1, folderId: 3 }],
      ["statusId", "folderId"],
      count,
      { folderAncestors: new Map([[3, [3, 2, 1]]]) }
    );
    expect(rows).toHaveLength(3);
    expect(distinctTotal(rows, "count")).toBe(1);
  });

  it("counts the work of a user in two groups once", () => {
    const rows = [
      ...groupEngagementRows(
        [{ projectId: 1, groupIds: [5, 6] }],
        ["projectId", "groupId"],
        () => ({ n: 0 }),
        (bucket) => {
          bucket.n++;
        }
      ).values(),
    ];
    expect(sum(rows, "n")).toBe(2);
    expect(distinctTotal(rows, "n")).toBe(1);
  });

  it("keeps nothing when the rows cannot share a record", () => {
    const rows = groupResults(
      [
        { statusId: 1, configKey: "A" },
        { statusId: 1, configKey: "B" },
      ],
      ["statusId", "configKey"],
      count
    );
    expect(distinctTotal(rows, "count")).toBeUndefined();
  });

  it("follows a row that is derived under another metric id", () => {
    const from = { n: 2 };
    const to = { renamed: 2 };
    keepRowRecords(from, ["a", "b"], (records) => ({
      n: [...records].length,
    }));
    copyRowRecords(from, to, (total) => ({ renamed: total.n }));
    expect(distinctTotal([to, to], "renamed")).toBe(2);
  });

  it("leaves nothing on the rows themselves", () => {
    const rows = groupResults(
      [{ statusId: 1, caseTags: [{ tagId: 10 }] }],
      ["statusId", "tagId"],
      count
    );
    expect(rows).toStrictEqual([{ statusId: 1, tagId: 10, count: 1 }]);
  });
});

describe("metrics whose rows share records", () => {
  it("test runs, under their hidden alias as well", async () => {
    const result = (statusId: number, tagIds: number[]) => ({
      statusId,
      testRunId: 7,
      testRun: {},
      testRunCase: {
        repositoryCase: { caseTags: tagIds.map((tagId) => ({ tagId })) },
      },
    });
    const db = {
      testRunResults: {
        findMany: async () => [result(1, [10, 20]), result(2, [10])],
      },
      jUnitTestResult: { findMany: async () => [] },
    } as any;
    const registry = createTestExecutionMetricRegistry(true);
    const runs = await registry.testRunCount.aggregate(
      db,
      1,
      ["statusId", "tagId"],
      {}
    );
    expect(sum(runs, "testRunCount")).toBe(3);
    expect(distinctTotal(runs, "testRunCount")).toBe(1);

    const results = await registry.testResultCount.aggregate(
      db,
      1,
      ["statusId", "tagId"],
      {}
    );
    expect(sum(results, "testResultCount")).toBe(3);
    expect(distinctTotal(results, "testResultCount")).toBe(2);
  });

  it("the case creation span of a group covers its overlapping rows", async () => {
    const created = (creatorId: string, day: number) => ({
      templateId: 1,
      creatorId,
      createdAt: `2026-01-${String(day).padStart(2, "0")}T00:00:00.000Z`,
    });
    const db = {
      repositoryCases: {
        findMany: async () => [
          created("a", 1),
          created("a", 11),
          created("b", 2),
          created("b", 12),
        ],
      },
    } as any;
    const rows = (await createRepositoryStatsMetricRegistry(
      true
    ).caseCreationSpan.aggregate(
      db,
      1,
      ["templateId", "creatorId"],
      {}
    )) as any[];
    expect(rows.map((row) => row.caseCreationSpan)).toEqual([10, 10]);
    expect(distinctTotal(rows, "caseCreationSpan")).toBe(11);
  });

  it("cases and session results of a user in two groups", async () => {
    const user = { roleId: 3, groups: [{ groupId: 5 }, { groupId: 6 }] };
    const db = {
      repositoryCases: {
        findMany: async () => [{ creatorId: "u", projectId: 1, creator: user }],
      },
      sessionResults: {
        findMany: async () => [
          { createdById: "u", createdBy: user, session: { projectId: 1 } },
        ],
      },
    } as any;
    const registry = createUserEngagementMetricRegistry(true);
    for (const metric of ["createdCaseCount", "sessionResultCount"] as const) {
      const rows = (await registry[metric].aggregate(
        db,
        1,
        ["userId", "groupId"],
        {}
      )) as any[];
      expect(sum(rows, metric)).toBe(2);
      expect(distinctTotal(rows, metric)).toBe(1);
    }
  });

  it("a case linked to issues in two rows", async () => {
    const issue = (status: string, caseIds: number[]) => ({
      issueTypeName: "Bug",
      status,
      caseIssues: caseIds.map((caseId) => ({ caseId })),
    });
    const db = {
      issue: {
        findMany: async () => [issue("Open", [1, 2]), issue("Done", [2])],
      },
    } as any;
    const rows = await createIssueTrackingMetricRegistry(
      false
    ).linkedCaseCount.aggregate(db, undefined, ["issueTypeName", "status"], {});
    expect(sum(rows, "linkedCaseCount")).toBe(3);
    expect(distinctTotal(rows, "linkedCaseCount")).toBe(2);
  });

  it("a pass rate, weighted by the results behind each row", async () => {
    const result = (configId: number, isSuccess: boolean) => ({
      statusId: isSuccess ? 1 : 2,
      status: { isSuccess },
      testRunId: 1,
      testRun: { projectId: 1, configId, milestoneId: 3 },
    });
    const db = {
      testRunResults: {
        findMany: async () => [
          ...Array.from({ length: 9 }, () => result(1, true)),
          result(2, false),
        ],
      },
      jUnitTestResult: { findMany: async () => [] },
    } as any;
    const rows = (await createTestExecutionMetricRegistry(
      true
    ).passRate.aggregate(db, 1, ["milestoneId", "configId"], {})) as any[];
    expect(rows.map((row) => row.passRate)).toEqual([100, 0]);
    expect(distinctTotal(rows, "passRate")).toBe(90);
  });

  it("automation rate and average steps, with a case in two tags once", async () => {
    const testCase = (tagIds: number[], automated: boolean, steps: number) => ({
      templateId: 1,
      automated,
      steps: Array.from({ length: steps }, (_, id) => ({ id })),
      caseTags: tagIds.map((tagId) => ({ tagId })),
    });
    const db = {
      repositoryCases: {
        findMany: async () => [
          testCase([1, 2], true, 6),
          testCase([1], false, 2),
          testCase([1], false, 1),
        ],
      },
    } as any;
    const registry = createRepositoryStatsMetricRegistry(true);
    const total = async (id: "automationRate" | "averageSteps") =>
      distinctTotal(
        (await registry[id].aggregate(
          db,
          1,
          ["templateId", "tagId"],
          {}
        )) as any[],
        id
      );
    expect(await total("automationRate")).toBeCloseTo(100 / 3);
    expect(await total("averageSteps")).toBe(3);
  });
});
