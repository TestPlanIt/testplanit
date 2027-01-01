import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockUserProjectPermission,
  mockGroupProjectPermission,
  mockRolePermission,
  mockUser,
  mockActionUserInProject,
} = vi.hoisted(() => ({
  mockUserProjectPermission: { findMany: vi.fn() },
  mockGroupProjectPermission: { findMany: vi.fn() },
  mockRolePermission: { findUnique: vi.fn() },
  mockUser: { findMany: vi.fn() },
  mockActionUserInProject: vi.fn(),
}));

vi.mock("~/lib/db", () => ({
  baseDb: {
    userProjectPermission: mockUserProjectPermission,
    groupProjectPermission: mockGroupProjectPermission,
    rolePermission: mockRolePermission,
    user: mockUser,
  },
}));

vi.mock("~/lib/auth/actionAccess", () => ({
  actionUserInProject: mockActionUserInProject,
}));

import { getProjectRoleHolders } from "./getProjectRoleHolders";

describe("getProjectRoleHolders", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockActionUserInProject.mockResolvedValue(true);
    mockUserProjectPermission.findMany.mockResolvedValue([]);
    mockGroupProjectPermission.findMany.mockResolvedValue([]);
    mockUser.findMany.mockResolvedValue([]);
  });

  it("answers nobody to a caller who cannot open the project, and reads nothing", async () => {
    mockActionUserInProject.mockResolvedValue(false);

    await expect(getProjectRoleHolders(10, 99)).resolves.toEqual([]);
    expect(mockActionUserInProject).toHaveBeenCalledWith(10);
    expect(mockUserProjectPermission.findMany).not.toHaveBeenCalled();
    expect(mockGroupProjectPermission.findMany).not.toHaveBeenCalled();
    expect(mockUser.findMany).not.toHaveBeenCalled();
  });

  it("names the holders of each path once", async () => {
    mockUserProjectPermission.findMany
      .mockResolvedValueOnce([{ userId: "u-1" }])
      .mockResolvedValueOnce([{ userId: "u-2" }]);
    mockGroupProjectPermission.findMany
      .mockResolvedValueOnce([
        { group: { assignedUsers: [{ userId: "u-3" }, { userId: "u-1" }] } },
      ])
      .mockResolvedValueOnce([
        { group: { assignedUsers: [{ userId: "u-4" }] } },
      ]);
    const holders = [{ id: "u-1", name: "One", image: null }];
    mockUser.findMany.mockResolvedValue(holders);

    await expect(getProjectRoleHolders(10, 99)).resolves.toEqual(holders);

    const { where } = mockUser.findMany.mock.calls[0][0];
    expect([...where.id.in].sort()).toEqual(["u-1", "u-2", "u-3", "u-4"]);
  });

  it("counts no account with access level NONE and no group in the Trash", async () => {
    await getProjectRoleHolders(10, 99);

    const holder = {
      isActive: true,
      isDeleted: false,
      access: { not: "NONE" },
    };
    const [specific, global] =
      mockUserProjectPermission.findMany.mock.calls.map(([args]) => args.where);
    expect(specific).toEqual({
      projectId: 10,
      accessType: "SPECIFIC_ROLE",
      roleId: 99,
      user: holder,
    });
    expect(global).toEqual({
      projectId: 10,
      accessType: "GLOBAL_ROLE",
      user: { ...holder, roleId: 99 },
    });

    const [groupSpecific, groupGlobal] =
      mockGroupProjectPermission.findMany.mock.calls.map(([args]) => args);
    expect(groupSpecific.where).toEqual({
      projectId: 10,
      accessType: "SPECIFIC_ROLE",
      roleId: 99,
      group: { isDeleted: false },
    });
    expect(groupSpecific.select.group.select.assignedUsers.where).toEqual({
      user: holder,
    });
    expect(groupGlobal.where).toEqual({
      projectId: 10,
      accessType: "GLOBAL_ROLE",
      group: { isDeleted: false },
    });
    expect(groupGlobal.select.group.select.assignedUsers.where).toEqual({
      user: { ...holder, roleId: 99 },
    });
  });

  it("answers nobody for a role that cannot decide in the asked area", async () => {
    mockRolePermission.findUnique.mockResolvedValue({ canApprove: false });

    await expect(
      getProjectRoleHolders(10, 99, {
        requireCanApproveOn: "TestCaseRepository" as never,
      })
    ).resolves.toEqual([]);
    expect(mockUserProjectPermission.findMany).not.toHaveBeenCalled();
  });
});
