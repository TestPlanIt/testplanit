import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cases: vi.fn(),
  runs: vi.fn(),
  sessions: vi.fn(),
  userHasAreaPermission: vi.fn(),
}));

vi.mock("~/lib/db", () => ({
  baseDb: {
    repositoryCases: { findMany: mocks.cases },
    testRuns: { findMany: mocks.runs },
    sessions: { findMany: mocks.sessions },
  },
}));
vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: mocks.userHasAreaPermission,
}));

import { checkAutoTagAccess } from "./autoTagAccess";

describe("checkAutoTagAccess", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cases.mockResolvedValue([]);
    mocks.runs.mockResolvedValue([]);
    mocks.sessions.mockResolvedValue([]);
    mocks.userHasAreaPermission.mockResolvedValue(true);
  });

  it("looks items up outside the trash, in live projects", async () => {
    mocks.cases.mockResolvedValue([{ id: 1, projectId: 3 }]);
    await checkAutoTagAccess("u1", [
      { entityType: "repositoryCase", entityId: 1 },
    ]);
    expect(mocks.cases).toHaveBeenCalledWith({
      where: {
        id: { in: [1] },
        isDeleted: false,
        project: { isDeleted: false },
      },
      select: { id: true, projectId: true },
    });
  });

  it.each([
    ["repositoryCase", "cases", "TestCaseRepository"],
    ["testRun", "runs", "TestRuns"],
    ["session", "sessions", "Sessions"],
  ] as const)(
    "a %s needs Add/Edit on %s's area in its project",
    async (entityType, finder, area) => {
      mocks[finder].mockResolvedValue([{ id: 9, projectId: 4 }]);
      mocks.userHasAreaPermission.mockResolvedValue(false);

      expect(
        await checkAutoTagAccess("u1", [{ entityType, entityId: 9 }])
      ).toBe("forbidden");
      expect(mocks.userHasAreaPermission).toHaveBeenCalledWith(
        "u1",
        4,
        area,
        "canAddEdit"
      );
    }
  );

  it("answers not_found for a missing or trashed item", async () => {
    mocks.runs.mockResolvedValue([{ id: 1, projectId: 3 }]);
    expect(
      await checkAutoTagAccess("u1", [
        { entityType: "testRun", entityId: 1 },
        { entityType: "testRun", entityId: 2 },
      ])
    ).toBe("not_found");
    expect(mocks.userHasAreaPermission).not.toHaveBeenCalled();
  });

  it("answers not_found for an item from another project than the one named", async () => {
    mocks.cases.mockResolvedValue([{ id: 1, projectId: 8 }]);
    expect(
      await checkAutoTagAccess(
        "u1",
        [{ entityType: "repositoryCase", entityId: 1 }],
        3
      )
    ).toBe("not_found");
  });

  it("checks every project and area once, across mixed items", async () => {
    mocks.cases.mockResolvedValue([
      { id: 1, projectId: 3 },
      { id: 2, projectId: 3 },
    ]);
    mocks.sessions.mockResolvedValue([{ id: 5, projectId: 6 }]);
    mocks.userHasAreaPermission.mockImplementation(
      async (_u: string, projectId: number) => projectId === 3
    );

    expect(
      await checkAutoTagAccess("u1", [
        { entityType: "repositoryCase", entityId: 1 },
        { entityType: "repositoryCase", entityId: 2 },
        { entityType: "repositoryCase", entityId: 1 },
        { entityType: "session", entityId: 5 },
      ])
    ).toBe("forbidden");
    expect(mocks.userHasAreaPermission).toHaveBeenCalledTimes(2);
    expect(mocks.userHasAreaPermission).toHaveBeenCalledWith(
      "u1",
      6,
      "Sessions",
      "canAddEdit"
    );
  });

  it("answers ok when the user can edit every item", async () => {
    mocks.cases.mockResolvedValue([{ id: 1, projectId: 3 }]);
    expect(
      await checkAutoTagAccess(
        "u1",
        [{ entityType: "repositoryCase", entityId: 1 }],
        3
      )
    ).toBe("ok");
  });
});
