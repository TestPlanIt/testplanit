import { describe, expect, it, vi } from "vitest";
import type { DbClient } from "~/lib/zenstack";
import { createTestExecutionDimensionRegistry } from "./reportUtils";

vi.mock("~/lib/projectIssueIdsQuery", () => ({
  queryProjectRelevantIssueIds: vi.fn().mockResolvedValue([]),
}));
vi.mock("~/lib/engagementUserIdsQuery", () => ({
  queryEngagementUserIds: vi.fn(),
}));

// A milestone in the Trash still groups the live runs that point at it. The
// row carries the flag so the table shows the name struck through, unlinked.
describe("test execution milestone dimension", () => {
  const milestone = createTestExecutionDimensionRegistry(true).milestone;

  it("reads the deleted flag with the milestone", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    await milestone.getValues(
      { milestones: { findMany } } as unknown as DbClient,
      7
    );

    expect(findMany.mock.calls[0][0].select.isDeleted).toBe(true);
    expect(milestone.join.testRun.select.milestone.select.isDeleted).toBe(true);
  });

  it("passes the flag on to the row", () => {
    const type = { icon: { name: "flag" } };
    expect(
      milestone.display({
        id: 3,
        name: "Release",
        isDeleted: true,
        milestoneType: type,
      })
    ).toEqual({ id: 3, name: "Release", isDeleted: true, milestoneType: type });
    expect(
      milestone.display({ id: 3, name: "Release", milestoneType: type })
        .isDeleted
    ).toBe(false);
  });
});
