import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUserWithRole: vi.fn(),
  getAuthDb: vi.fn(),
  baseProjectFindFirst: vi.fn(),
  policyProjectFindFirst: vi.fn(),
  policyIssueFindMany: vi.fn(),
  policyIssueFindFirst: vi.fn(),
}));

vi.mock("~/lib/auth/utils", () => ({
  getUserWithRole: mocks.getUserWithRole,
}));
vi.mock("~/lib/zenstack", () => ({ getAuthDb: mocks.getAuthDb }));
vi.mock("~/lib/db", () => ({
  baseDb: { projects: { findFirst: mocks.baseProjectFindFirst } },
}));

import {
  readableIssueIds,
  userCanReadTrackerIssue,
  userCanUseIntegration,
  userHasProjectAccess,
} from "./projectAccess";

const member = { id: "u1", access: "USER" };

describe("projectAccess", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUserWithRole.mockResolvedValue(member);
    mocks.getAuthDb.mockResolvedValue({
      projects: { findFirst: mocks.policyProjectFindFirst },
      issue: {
        findMany: mocks.policyIssueFindMany,
        findFirst: mocks.policyIssueFindFirst,
      },
    });
  });

  describe("userHasProjectAccess", () => {
    it("asks the access rules, as the signed-in user", async () => {
      mocks.policyProjectFindFirst.mockResolvedValue({ id: 3 });
      expect(await userHasProjectAccess({ id: "u1" }, 3)).toBe(true);
      expect(mocks.getAuthDb).toHaveBeenCalledWith(member);
      expect(mocks.policyProjectFindFirst).toHaveBeenCalledWith({
        where: { id: 3, isDeleted: false },
        select: { id: true },
      });
      expect(mocks.baseProjectFindFirst).not.toHaveBeenCalled();
    });

    it("refuses a project the rules hide", async () => {
      mocks.policyProjectFindFirst.mockResolvedValue(null);
      expect(await userHasProjectAccess({ id: "u1" }, 3)).toBe(false);
    });

    it.each([
      ["a user with no system access", { id: "u1", access: "NONE" }],
      ["a user who no longer exists", null],
    ])("refuses %s without asking further", async (_label, user) => {
      mocks.getUserWithRole.mockResolvedValue(user);
      expect(await userHasProjectAccess({ id: "u1" }, 3)).toBe(false);
      expect(mocks.getAuthDb).not.toHaveBeenCalled();
      expect(mocks.baseProjectFindFirst).not.toHaveBeenCalled();
    });

    it("lets a system admin into any project outside the trash", async () => {
      mocks.getUserWithRole.mockResolvedValue({ id: "a1", access: "ADMIN" });
      mocks.baseProjectFindFirst.mockResolvedValue(null);
      expect(await userHasProjectAccess({ id: "a1" }, 3)).toBe(false);
      mocks.baseProjectFindFirst.mockResolvedValue({ id: 3 });
      expect(await userHasProjectAccess({ id: "a1" }, 3)).toBe(true);
      expect(mocks.baseProjectFindFirst).toHaveBeenCalledWith({
        where: { id: 3, isDeleted: false },
        select: { id: true },
      });
    });
  });

  describe("readableIssueIds", () => {
    it("keeps the ids the access rules let the user read", async () => {
      mocks.policyIssueFindMany.mockResolvedValue([{ id: 11 }]);
      expect(await readableIssueIds({ id: "u1" }, [11, 12])).toEqual([11]);
      expect(mocks.getAuthDb).toHaveBeenCalledWith(member);
      expect(mocks.policyIssueFindMany).toHaveBeenCalledWith({
        where: { id: { in: [11, 12] } },
        select: { id: true },
      });
    });

    it("asks nothing for an empty list", async () => {
      expect(await readableIssueIds({ id: "u1" }, [])).toEqual([]);
      expect(mocks.getUserWithRole).not.toHaveBeenCalled();
      expect(mocks.getAuthDb).not.toHaveBeenCalled();
    });

    it.each([
      ["a user with no system access", { id: "u1", access: "NONE" }],
      ["a user who no longer exists", null],
    ])("keeps none for %s", async (_label, user) => {
      mocks.getUserWithRole.mockResolvedValue(user);
      expect(await readableIssueIds({ id: "u1" }, [11])).toEqual([]);
      expect(mocks.getAuthDb).not.toHaveBeenCalled();
    });
  });

  describe("userCanUseIntegration", () => {
    it("says yes to a user who can open a project that uses the integration", async () => {
      mocks.policyProjectFindFirst.mockResolvedValue({ id: 7 });

      expect(await userCanUseIntegration({ id: "u1" }, 3)).toBe(true);
      expect(mocks.getAuthDb).toHaveBeenCalledWith(member);
      expect(mocks.policyProjectFindFirst).toHaveBeenCalledWith({
        where: {
          isDeleted: false,
          projectIntegrations: { some: { integrationId: 3, isActive: true } },
        },
        select: { id: true },
      });
    });

    it("says no to a user who can open no such project", async () => {
      mocks.policyProjectFindFirst.mockResolvedValue(null);

      expect(await userCanUseIntegration({ id: "u1" }, 3)).toBe(false);
    });

    it("says yes to a system admin without asking", async () => {
      mocks.getUserWithRole.mockResolvedValue({ id: "a1", access: "ADMIN" });

      expect(await userCanUseIntegration({ id: "a1" }, 3)).toBe(true);
      expect(mocks.getAuthDb).not.toHaveBeenCalled();
    });

    it.each([
      ["a user with no system access", { id: "u1", access: "NONE" }],
      ["a user who no longer exists", null],
    ])("says no to %s without asking", async (_label, user) => {
      mocks.getUserWithRole.mockResolvedValue(user);

      expect(await userCanUseIntegration({ id: "u1" }, 3)).toBe(false);
      expect(mocks.getAuthDb).not.toHaveBeenCalled();
    });
  });

  describe("userCanReadTrackerIssue", () => {
    it("says yes for an issue the access rules let the user read, whatever its deleted flag", async () => {
      mocks.policyIssueFindFirst.mockResolvedValue({ id: 11 });

      expect(await userCanReadTrackerIssue({ id: "u1" }, 3, "TP-1")).toBe(true);
      expect(mocks.getAuthDb).toHaveBeenCalledWith(member);
      expect(mocks.policyIssueFindFirst).toHaveBeenCalledWith({
        where: {
          integrationId: 3,
          OR: [
            { name: "TP-1" },
            { externalId: "TP-1" },
            { externalKey: "TP-1" },
          ],
        },
        select: { id: true },
      });
      expect(mocks.policyProjectFindFirst).not.toHaveBeenCalled();
    });

    it("says yes for an issue not held yet when the user can open a project that uses the integration", async () => {
      mocks.policyIssueFindFirst.mockResolvedValue(null);
      mocks.policyProjectFindFirst.mockResolvedValue({ id: 7 });

      expect(await userCanReadTrackerIssue({ id: "u1" }, 3, "TP-9")).toBe(true);
      expect(mocks.policyProjectFindFirst).toHaveBeenCalledWith({
        where: {
          isDeleted: false,
          projectIntegrations: { some: { integrationId: 3, isActive: true } },
        },
        select: { id: true },
      });
    });

    it("says no when neither holds", async () => {
      mocks.policyIssueFindFirst.mockResolvedValue(null);
      mocks.policyProjectFindFirst.mockResolvedValue(null);

      expect(await userCanReadTrackerIssue({ id: "u1" }, 3, "TP-9")).toBe(
        false
      );
    });

    it("says yes to a system admin without asking", async () => {
      mocks.getUserWithRole.mockResolvedValue({ id: "a1", access: "ADMIN" });

      expect(await userCanReadTrackerIssue({ id: "a1" }, 3, "TP-9")).toBe(true);
      expect(mocks.getAuthDb).not.toHaveBeenCalled();
    });

    it.each([
      ["a user with no system access", { id: "u1", access: "NONE" }],
      ["a user who no longer exists", null],
    ])("says no to %s without asking", async (_label, user) => {
      mocks.getUserWithRole.mockResolvedValue(user);

      expect(await userCanReadTrackerIssue({ id: "u1" }, 3, "TP-9")).toBe(
        false
      );
      expect(mocks.getAuthDb).not.toHaveBeenCalled();
    });
  });
});
