import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  issueCount: vi.fn(),
  caseFindUnique: vi.fn(),
  sessionFindUnique: vi.fn(),
  runFindUnique: vi.fn(),
  resultFindUnique: vi.fn(),
  stepResultFindUnique: vi.fn(),
  userHasAreaPermission: vi.fn(),
  resolveAreaAddEditProjectIds: vi.fn(),
}));

vi.mock("~/lib/db", () => ({
  baseDb: {
    user: { findUnique: mocks.userFindUnique },
    issue: { count: mocks.issueCount },
    repositoryCases: { findUnique: mocks.caseFindUnique },
    sessions: { findUnique: mocks.sessionFindUnique },
    testRuns: { findUnique: mocks.runFindUnique },
    testRunResults: { findUnique: mocks.resultFindUnique },
    testRunStepResults: { findUnique: mocks.stepResultFindUnique },
  },
}));
vi.mock("~/lib/authContext", () => ({
  resolveAreaAddEditProjectIds: mocks.resolveAreaAddEditProjectIds,
}));
vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: mocks.userHasAreaPermission,
}));

import {
  projectOfIssueLinkEntity,
  resolveIssueProjects,
  userMayEditIssues,
  userMayLinkIssues,
} from "./issueAccess";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("userMayEditIssues", () => {
  it("is Add/Edit on Issues in the project", async () => {
    mocks.userHasAreaPermission.mockResolvedValue(true);

    expect(await userMayEditIssues("user-1", 7)).toBe(true);
    expect(mocks.userHasAreaPermission).toHaveBeenCalledWith(
      "user-1",
      7,
      "Issues",
      "canAddEdit"
    );
  });
});

describe("userMayLinkIssues", () => {
  it("asks nothing when no issue is attached or detached", async () => {
    expect(await userMayLinkIssues("user-1", 7, [])).toBe(true);
    expect(mocks.userHasAreaPermission).not.toHaveBeenCalled();
  });

  it("says yes to a user with Add/Edit on Issues", async () => {
    mocks.userHasAreaPermission.mockResolvedValue(true);

    expect(await userMayLinkIssues("user-1", 7, [1, 2])).toBe(true);
    expect(mocks.issueCount).not.toHaveBeenCalled();
  });

  it("says no to a user without it when an ordinary issue is among them", async () => {
    mocks.userHasAreaPermission.mockResolvedValue(false);
    mocks.issueCount.mockResolvedValue(1);

    expect(await userMayLinkIssues("user-1", 7, [1, 2, 2])).toBe(false);
    expect(mocks.issueCount).toHaveBeenCalledWith({
      where: { id: { in: [1, 2] }, isRequirement: true },
    });
  });

  it("says yes to that user when every one is a requirement", async () => {
    mocks.userHasAreaPermission.mockResolvedValue(false);
    mocks.issueCount.mockResolvedValue(2);

    expect(await userMayLinkIssues("user-1", 7, [1, 2])).toBe(true);
  });
});

describe("projectOfIssueLinkEntity", () => {
  it.each([
    ["testCase", mocks.caseFindUnique, { projectId: 7 }],
    ["session", mocks.sessionFindUnique, { projectId: 7 }],
    ["testRun", mocks.runFindUnique, { projectId: 7 }],
    ["testRunResult", mocks.resultFindUnique, { testRun: { projectId: 7 } }],
    [
      "testRunStepResult",
      mocks.stepResultFindUnique,
      { testRunResult: { testRun: { projectId: 7 } } },
    ],
  ])("finds the project of a %s", async (entityType, find, row) => {
    find.mockResolvedValue(row);

    expect(await projectOfIssueLinkEntity(entityType, 3)).toBe(7);
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 3 } })
    );
  });

  it("is null for a record that does not exist, an unknown kind or a bad id", async () => {
    mocks.runFindUnique.mockResolvedValue(null);

    expect(await projectOfIssueLinkEntity("testRun", 3)).toBeNull();
    expect(await projectOfIssueLinkEntity("milestone", 3)).toBeNull();
    expect(await projectOfIssueLinkEntity("testRun", Number.NaN)).toBeNull();
  });
});

describe("resolveIssueProjects", () => {
  it("asks the ladder for the Issues area with the user's own access and role", async () => {
    const user = { id: "user-1", access: "USER", roleId: 4 };
    mocks.userFindUnique.mockResolvedValue(user);
    mocks.resolveAreaAddEditProjectIds.mockResolvedValue(
      new Map([["Issues", new Set([10, 11])]])
    );

    expect(await resolveIssueProjects("user-1")).toEqual(new Set([10, 11]));
    expect(mocks.resolveAreaAddEditProjectIds).toHaveBeenCalledWith(user, [
      "Issues",
    ]);
  });

  it("is empty for a user that no longer exists", async () => {
    mocks.userFindUnique.mockResolvedValue(null);

    expect(await resolveIssueProjects("gone")).toEqual(new Set());
    expect(mocks.resolveAreaAddEditProjectIds).not.toHaveBeenCalled();
  });
});
