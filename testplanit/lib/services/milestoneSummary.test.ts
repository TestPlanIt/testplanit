// Real assertions for HYG-01's linked-defect list (converted from the Wave 0
// placeholder titles landed by 23-01).
//
// This is the milestone page's LINKED-DEFECT list, not MilestoneIssue
// membership — a different axis entirely. Membership legitimately includes
// requirement rows (an Epic can be both a milestone member on the
// execution axis and a requirement on the capability axis, per the
// perpendicular-axes design from #501); this linked-defect list does not,
// and should exclude them. MemberIssuesColumns.tsx carries its own header
// comment flagging this exact naming collision between the two concepts —
// do not "unify" the two lists into one predicate.

import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindMany = vi.fn();
const mockQueryRaw = vi.fn();

vi.mock("~/lib/db", () => ({
  baseDb: {
    issue: {
      findMany: (...args: unknown[]) => mockFindMany(...args),
    },
    $queryRaw: (...args: unknown[]) => mockQueryRaw(...args),
  },
}));

import {
  calculateMilestoneCompletion,
  getMilestoneLinkedIssues,
  getTestRunSegments,
} from "./milestoneSummary";

const MOCK_ISSUE_ROW = {
  id: 42,
  name: "BUG-42",
  title: "Sample defect",
  description: null,
  externalId: null,
  externalKey: null,
  externalUrl: null,
  externalStatus: null,
  data: null,
  issueTypeName: null,
  issueTypeIconUrl: null,
  integrationId: null,
  lastSyncedAt: null,
  integration: null,
};

describe("getMilestoneLinkedIssues", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Only the testRunIds-driven junction query fires (sessionIds is empty
    // in these tests), so a single resolved value covers the one call.
    mockQueryRaw.mockResolvedValue([{ issueId: 42 }]);
    mockFindMany.mockResolvedValue([MOCK_ISSUE_ROW]);
  });

  it("excludes requirement-typed rows from the linked-defect list", async () => {
    await getMilestoneLinkedIssues([1], [], 7);

    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: { in: [42] },
          isRequirement: false,
        }),
      })
    );
  });

  it("still returns non-requirement rows for the ids it collected", async () => {
    const issues = await getMilestoneLinkedIssues([1], [], 7);

    expect(issues).toEqual([{ ...MOCK_ISSUE_ROW, projectIds: [7] }]);
  });
});

/**
 * `calculateMilestoneCompletion` delegates to the effective-case-status
 * accessor, which issues a single per-milestone query counting manual
 * run-cases from TestRunCases and automated runs from JUnitTestResult
 * (each half from the table that actually holds its outcome).
 */
describe("calculateMilestoneCompletion", () => {
  beforeEach(() => {
    mockQueryRaw.mockReset();
  });

  it("returns 0 when the milestones have no run-cases at all", async () => {
    mockQueryRaw.mockResolvedValueOnce([]); // no milestone has a population

    const rate = await calculateMilestoneCompletion([485]);

    expect(rate).toBe(0);
    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
  });

  it("computes the percentage from the accessor's combined counts", async () => {
    // The SQL already merges the manual (TestRunCases) and automated
    // (JUnitTestResult) halves per milestone; the service just does the math.
    mockQueryRaw.mockResolvedValueOnce([
      { milestoneId: 485, total: BigInt(10), completed: BigInt(4) },
    ]);

    const rate = await calculateMilestoneCompletion([485]);

    expect(rate).toBe(40);
    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
  });

  it("sums counts across a descendant rollup before computing the rate", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      { milestoneId: 485, total: BigInt(10), completed: BigInt(2) },
      { milestoneId: 594, total: BigInt(90), completed: BigInt(88) },
    ]);

    const rate = await calculateMilestoneCompletion([485, 594]);

    // (2 + 88) / (10 + 90) = 90%
    expect(rate).toBe(90);
  });

  it("caps completion at 100%", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      { milestoneId: 485, total: BigInt(5), completed: BigInt(5) },
    ]);

    const rate = await calculateMilestoneCompletion([485]);

    expect(rate).toBe(100);
  });
});

describe("getTestRunSegments", () => {
  beforeEach(() => {
    mockQueryRaw.mockReset();
  });

  const segmentRow = (overrides: Record<string, unknown>) => ({
    testRunId: 7,
    testRunName: "Regression",
    testRunType: "REGULAR",
    runIsCompleted: false,
    totalCases: 1n,
    totalElapsed: 0,
    totalEstimate: 0,
    hasPendingCases: false,
    statusId: null,
    statusName: null,
    colorValue: "#9ca3af",
    statusCaseCount: 1n,
    statusOrder: null,
    ...overrides,
  });

  it("marks the cases still to be executed as pending, whichever way they are stored", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([{ id: 7, testRunType: "REGULAR" }])
      .mockResolvedValueOnce([
        segmentRow({ statusId: 2, statusName: "Passed", statusCaseCount: 3n }),
        segmentRow({
          statusId: 1,
          statusName: "Untested",
          hasPendingCases: true,
        }),
        segmentRow({ hasPendingCases: true, statusCaseCount: 4n }),
      ]);

    const segments = await getTestRunSegments([5]);

    const [strings, ...values] = mockQueryRaw.mock.calls[1];
    const sql = (strings as string[]).join("?");
    expect(sql).toMatch(
      /BOOL_OR\(\s+res\."resultCount" = 0\s+OR s\.id IS NULL\s+OR s\."systemName" = \?\s+\) as "hasPendingCases"/
    );
    // The estimate follows the status, not the presence of a result.
    expect(sql).toMatch(
      /WHEN s\.id IS NULL OR s\."systemName" = \?\s+THEN COALESCE\(rc\.estimate, 0\)/
    );
    expect(values.filter((value) => value === "untested")).toHaveLength(3);
    // Results are summed per case before grouping, so a case counts once.
    expect(sql).toContain("LEFT JOIN LATERAL");
    expect(sql).not.toMatch(/LEFT JOIN "TestRunResults"/);
    expect(
      segments.map((segment) => [
        segment.statusName,
        segment.isPending,
        segment.itemCount,
      ])
    ).toEqual([
      ["Passed", false, 3],
      ["Untested", true, 1],
      ["Pending", true, 4],
    ]);
  });
});
