import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUserWithRole: vi.fn(),
  getAuthDb: vi.fn(),
  baseProjectFindFirst: vi.fn(),
  policyProjectFindFirst: vi.fn(),
  policyIssueFindMany: vi.fn(),
  policyIssueFindFirst: vi.fn(),
  baseProjectIntegrationFindFirst: vi.fn(),
  policyProjectIntegrationFindMany: vi.fn(),
}));

vi.mock("~/lib/auth/utils", () => ({
  getUserWithRole: mocks.getUserWithRole,
}));
vi.mock("~/lib/zenstack", () => ({ getAuthDb: mocks.getAuthDb }));
vi.mock("~/lib/db", () => ({
  baseDb: {
    projects: { findFirst: mocks.baseProjectFindFirst },
    projectIntegration: { findFirst: mocks.baseProjectIntegrationFindFirst },
  },
}));

import {
  externalProjectScope,
  linkedExternalProjectNames,
  readableIssueIds,
  trackerIssueReadScope,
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
      projectIntegration: { findMany: mocks.policyProjectIntegrationFindMany },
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

  describe("externalProjectScope", () => {
    it("holds the external projects linked to the projects the user can open, by id and by key", async () => {
      mocks.policyProjectIntegrationFindMany.mockResolvedValue([
        {
          config: null,
          integrationProjects: [
            { externalProjectId: "10001", externalProjectKey: "MOB" },
            { externalProjectId: "acme/sdk", externalProjectKey: "sdk" },
          ],
        },
        {
          config: {},
          integrationProjects: [
            { externalProjectId: "10002", externalProjectKey: "WEB" },
          ],
        },
      ]);

      const scope = await externalProjectScope({ id: "u1" }, 3);

      expect(scope).toEqual({
        unrestricted: false,
        refs: new Set(["10001", "MOB", "acme/sdk", "sdk", "10002", "WEB"]),
        defaultRef: null,
        qualified: new Map([["sdk", "acme/sdk"]]),
      });
      expect(mocks.getAuthDb).toHaveBeenCalledWith(member);
      expect(mocks.policyProjectIntegrationFindMany).toHaveBeenCalledWith({
        where: {
          integrationId: 3,
          isActive: true,
          project: { isDeleted: false },
        },
        orderBy: { createdAt: "asc" },
        select: {
          config: true,
          integrationProjects: {
            where: { isActive: true },
            select: { externalProjectId: true, externalProjectKey: true },
          },
        },
      });
      expect(mocks.baseProjectIntegrationFindFirst).not.toHaveBeenCalled();
    });

    it("counts the external project an older project configuration names, and falls back to the first of them", async () => {
      mocks.policyProjectIntegrationFindMany.mockResolvedValue([
        { config: null, integrationProjects: [] },
        {
          config: { externalProjectKey: "OLD", externalProjectId: "20001" },
          integrationProjects: [],
        },
        { config: { projectPath: "group/app" }, integrationProjects: [] },
      ]);

      expect(await externalProjectScope({ id: "u1" }, 3)).toEqual({
        unrestricted: false,
        refs: new Set(["OLD", "20001", "group/app"]),
        defaultRef: "OLD",
        qualified: new Map(),
      });
    });

    it("gives a user whose projects use the integration but link nothing an empty scope", async () => {
      mocks.policyProjectIntegrationFindMany.mockResolvedValue([
        { config: null, integrationProjects: [] },
      ]);

      expect(await externalProjectScope({ id: "u1" }, 3)).toEqual({
        unrestricted: false,
        refs: new Set(),
        defaultRef: null,
        qualified: new Map(),
      });
    });

    it("gives none to a user who can open no project that uses the integration", async () => {
      mocks.policyProjectIntegrationFindMany.mockResolvedValue([]);

      expect(await externalProjectScope({ id: "u1" }, 3)).toBeNull();
    });

    it("does not restrict a system admin, and reads only the fallback for them", async () => {
      mocks.getUserWithRole.mockResolvedValue({ id: "a1", access: "ADMIN" });
      mocks.baseProjectIntegrationFindFirst.mockResolvedValue({
        config: { externalProjectId: "30001" },
      });

      expect(await externalProjectScope({ id: "a1" }, 3)).toEqual({
        unrestricted: true,
        refs: new Set(),
        defaultRef: "30001",
      });
      expect(mocks.getAuthDb).not.toHaveBeenCalled();
    });

    it.each([
      ["a user with no system access", { id: "u1", access: "NONE" }],
      ["a user who no longer exists", null],
    ])("gives none to %s without asking", async (_label, user) => {
      mocks.getUserWithRole.mockResolvedValue(user);

      expect(await externalProjectScope({ id: "u1" }, 3)).toBeNull();
      expect(mocks.getAuthDb).not.toHaveBeenCalled();
      expect(mocks.baseProjectIntegrationFindFirst).not.toHaveBeenCalled();
    });
  });

  describe("linkedExternalProjectNames", () => {
    const linked = {
      config: { externalProjectKey: "OLD" },
      integrationProjects: [
        { externalProjectId: "acme/app", externalProjectKey: "app" },
      ],
    };

    it("asks for the project's own active links to the integration", async () => {
      mocks.baseProjectIntegrationFindFirst.mockResolvedValue(linked);

      expect(await linkedExternalProjectNames(5, 3, ["acme/app"])).toEqual([
        "acme/app",
      ]);
      expect(mocks.baseProjectIntegrationFindFirst).toHaveBeenCalledWith({
        where: { projectId: 5, integrationId: 3, isActive: true },
        select: {
          config: true,
          integrationProjects: {
            where: { isActive: true },
            select: { externalProjectId: true, externalProjectKey: true },
          },
        },
      });
    });

    it("takes a linked external project named by key and by id, and names the repository in full", async () => {
      mocks.baseProjectIntegrationFindFirst.mockResolvedValue(linked);

      expect(
        await linkedExternalProjectNames(5, 3, ["app", "acme/app"])
      ).toEqual(["acme/app", "acme/app"]);
      expect(await linkedExternalProjectNames(5, 3, ["app"])).toEqual([
        "acme/app",
      ]);
    });

    it("takes the external project an older configuration names", async () => {
      mocks.baseProjectIntegrationFindFirst.mockResolvedValue(linked);

      expect(await linkedExternalProjectNames(5, 3, ["OLD"])).toEqual(["OLD"]);
    });

    it("refuses when one of the names is not a linked external project", async () => {
      mocks.baseProjectIntegrationFindFirst.mockResolvedValue(linked);

      expect(
        await linkedExternalProjectNames(5, 3, ["app", "other/repo"])
      ).toBeNull();
    });

    it("refuses a request that names no external project", async () => {
      mocks.baseProjectIntegrationFindFirst.mockResolvedValue(linked);

      expect(await linkedExternalProjectNames(5, 3, [])).toBeNull();
    });

    it("refuses when the project does not use the integration", async () => {
      mocks.baseProjectIntegrationFindFirst.mockResolvedValue(null);

      expect(await linkedExternalProjectNames(5, 3, ["app"])).toBeNull();
    });
  });

  describe("trackerIssueReadScope", () => {
    const everyExternalProject = {
      unrestricted: true,
      refs: new Set(),
      defaultRef: null,
    };

    it("does not restrict an issue the access rules let the user read, whatever its deleted flag", async () => {
      mocks.policyIssueFindFirst.mockResolvedValue({ id: 11 });

      expect(await trackerIssueReadScope({ id: "u1" }, 3, "TP-1")).toEqual(
        everyExternalProject
      );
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
      expect(mocks.policyProjectIntegrationFindMany).not.toHaveBeenCalled();
    });

    it("holds an issue not held yet to the external projects the user's projects link", async () => {
      mocks.policyIssueFindFirst.mockResolvedValue(null);
      mocks.policyProjectIntegrationFindMany.mockResolvedValue([
        {
          config: null,
          integrationProjects: [
            { externalProjectId: "10001", externalProjectKey: "TP" },
          ],
        },
      ]);

      expect(await trackerIssueReadScope({ id: "u1" }, 3, "TP-9")).toEqual({
        unrestricted: false,
        refs: new Set(["10001", "TP"]),
        defaultRef: null,
        qualified: new Map(),
      });
    });

    it("gives none when the issue is not held and no project of the user's uses the integration", async () => {
      mocks.policyIssueFindFirst.mockResolvedValue(null);
      mocks.policyProjectIntegrationFindMany.mockResolvedValue([]);

      expect(await trackerIssueReadScope({ id: "u1" }, 3, "TP-9")).toBeNull();
    });

    it("does not restrict a system admin, without asking", async () => {
      mocks.getUserWithRole.mockResolvedValue({ id: "a1", access: "ADMIN" });

      expect(await trackerIssueReadScope({ id: "a1" }, 3, "TP-9")).toEqual(
        everyExternalProject
      );
      expect(mocks.getAuthDb).not.toHaveBeenCalled();
    });

    it.each([
      ["a user with no system access", { id: "u1", access: "NONE" }],
      ["a user who no longer exists", null],
    ])("gives none to %s without asking", async (_label, user) => {
      mocks.getUserWithRole.mockResolvedValue(user);

      expect(await trackerIssueReadScope({ id: "u1" }, 3, "TP-9")).toBeNull();
      expect(mocks.getAuthDb).not.toHaveBeenCalled();
    });
  });
});
