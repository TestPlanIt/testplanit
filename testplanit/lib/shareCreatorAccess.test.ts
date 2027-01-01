import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: vi.fn(),
}));

import { userHasProjectAccess } from "~/lib/services/projectAccess";
import {
  liveShareIsUnavailable,
  shareCreatorHearsOfViews,
} from "./shareCreatorAccess";

const creator = { access: "USER", isActive: true, isDeleted: false };

const projectReport = {
  entityType: "REPORT",
  entityConfig: { reportType: "test-execution" },
  projectId: 10,
  createdById: "creator-1",
  createdBy: creator,
  snapshot: null,
};

const crossProjectReport = {
  ...projectReport,
  entityConfig: { reportType: "cross-project-test-execution" },
  projectId: null,
};

describe("liveShareIsUnavailable", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (userHasProjectAccess as any).mockResolvedValue(true);
  });

  it("keeps a project report while its creator can open the project", async () => {
    expect(await liveShareIsUnavailable(projectReport)).toBe(false);
    expect(userHasProjectAccess).toHaveBeenCalledWith({ id: "creator-1" }, 10);
  });

  it("ends a project report once its creator cannot open the project", async () => {
    (userHasProjectAccess as any).mockResolvedValue(false);

    expect(await liveShareIsUnavailable(projectReport)).toBe(true);
  });

  it.each([
    ["deactivated", { ...creator, isActive: false }],
    ["deleted", { ...creator, isDeleted: true }],
    ["gone", null],
  ])(
    "ends a report whose creator is %s, whatever still opens the project",
    async (_label, createdBy) => {
      expect(
        await liveShareIsUnavailable({ ...projectReport, createdBy })
      ).toBe(true);
      expect(userHasProjectAccess).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["ADMIN", false],
    ["PROJECTADMIN", true],
    ["USER", true],
    ["NONE", true],
  ])(
    "decides a cross-project report by the creator's system level: %s",
    async (access, unavailable) => {
      expect(
        await liveShareIsUnavailable({
          ...crossProjectReport,
          createdBy: { ...creator, access },
        })
      ).toBe(unavailable);
      expect(userHasProjectAccess).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["no report type", { ...projectReport, entityConfig: null }],
    ["no config", { ...projectReport, entityConfig: {} }],
  ])("reads a report with %s as a project report", async (_label, share) => {
    expect(await liveShareIsUnavailable(share)).toBe(false);
    expect(userHasProjectAccess).toHaveBeenCalledWith({ id: "creator-1" }, 10);
  });

  it("ends a project report that names no project", async () => {
    expect(
      await liveShareIsUnavailable({ ...projectReport, projectId: null })
    ).toBe(true);
    expect(userHasProjectAccess).not.toHaveBeenCalled();
  });

  it("keeps a frozen link, whatever became of its creator", async () => {
    expect(
      await liveShareIsUnavailable({
        ...projectReport,
        createdBy: null,
        snapshot: { id: "snapshot-1" },
      })
    ).toBe(false);
    expect(userHasProjectAccess).not.toHaveBeenCalled();
  });

  it.each(["SAVED_REPORT", "TEST_RUN", "REPOSITORY_VIEW"])(
    "does not apply to a %s share",
    async (entityType) => {
      expect(
        await liveShareIsUnavailable({
          ...projectReport,
          entityType,
          createdBy: null,
        })
      ).toBe(false);
      expect(userHasProjectAccess).not.toHaveBeenCalled();
    }
  );
});

describe("shareCreatorHearsOfViews", () => {
  const frozen = { ...projectReport, snapshot: { id: "snapshot-1" } };

  beforeEach(() => {
    vi.clearAllMocks();
    (userHasProjectAccess as any).mockResolvedValue(true);
  });

  it("tells the creator of a live link, which got this far only with its creator's access", async () => {
    expect(await shareCreatorHearsOfViews(projectReport)).toBe(true);
    expect(userHasProjectAccess).not.toHaveBeenCalled();
  });

  it("tells the creator of a frozen link while they can open the project", async () => {
    expect(await shareCreatorHearsOfViews(frozen)).toBe(true);
    expect(userHasProjectAccess).toHaveBeenCalledWith({ id: "creator-1" }, 10);
  });

  it("tells a creator who cannot open the project nothing", async () => {
    (userHasProjectAccess as any).mockResolvedValue(false);

    expect(await shareCreatorHearsOfViews(frozen)).toBe(false);
  });

  it.each([
    ["deactivated", { ...creator, isActive: false }],
    ["deleted", { ...creator, isDeleted: true }],
    ["gone", null],
  ])("tells a creator who is %s nothing", async (_label, createdBy) => {
    expect(await shareCreatorHearsOfViews({ ...frozen, createdBy })).toBe(
      false
    );
    expect(userHasProjectAccess).not.toHaveBeenCalled();
  });

  it.each([
    ["ADMIN", true],
    ["USER", false],
  ])(
    "decides a frozen cross-project report by the creator's system level: %s",
    async (access, hears) => {
      expect(
        await shareCreatorHearsOfViews({
          ...crossProjectReport,
          snapshot: { id: "snapshot-1" },
          createdBy: { ...creator, access },
        })
      ).toBe(hears);
    }
  );

  it("decides another kind of share by its project", async () => {
    const run = { ...projectReport, entityType: "TEST_RUN" };
    expect(await shareCreatorHearsOfViews(run)).toBe(true);

    (userHasProjectAccess as any).mockResolvedValue(false);
    expect(await shareCreatorHearsOfViews(run)).toBe(false);
  });

  it("tells the owner of a share that has no project", async () => {
    expect(
      await shareCreatorHearsOfViews({
        ...projectReport,
        entityType: "SAVED_REPORT",
        projectId: null,
      })
    ).toBe(true);
    expect(userHasProjectAccess).not.toHaveBeenCalled();
  });
});
