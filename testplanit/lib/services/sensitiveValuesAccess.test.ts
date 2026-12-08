import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Read Sensitive follows the user's role in the project being viewed, not
 * their global role.
 */

const mocks = vi.hoisted(() => ({
  resolveRole: vi.fn(),
  findUser: vi.fn(),
  findPermission: vi.fn(),
}));

vi.mock("~/lib/services/effectiveRole", () => ({
  resolveEffectiveProjectRoleId: mocks.resolveRole,
}));

import { userCanReadSensitiveInProject } from "./sensitiveValuesAccess";

const db = {
  user: { findUnique: mocks.findUser },
  rolePermission: { findUnique: mocks.findPermission },
} as never;

const ask = (projectId = 7) =>
  userCanReadSensitiveInProject({
    userId: "u1",
    projectId,
    area: "TestRunResultRestrictedFields",
    db,
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findUser.mockResolvedValue({
    access: "USER",
    isActive: true,
    isDeleted: false,
  });
  mocks.resolveRole.mockResolvedValue(3);
  mocks.findPermission.mockResolvedValue({
    canReadSensitive: true,
    role: { isDeleted: false },
  });
});

describe("userCanReadSensitiveInProject", () => {
  it("answers from the role that applies to the user in that project", async () => {
    expect(await ask(7)).toBe(true);
    expect(mocks.resolveRole).toHaveBeenCalledWith("u1", 7, db);
    expect(mocks.findPermission).toHaveBeenCalledWith({
      where: {
        roleId_area: { roleId: 3, area: "TestRunResultRestrictedFields" },
      },
      select: { canReadSensitive: true, role: { select: { isDeleted: true } } },
    });
  });

  it("says no when that role lacks the switch, has no row for the area, or is deleted", async () => {
    mocks.findPermission.mockResolvedValueOnce({
      canReadSensitive: false,
      role: { isDeleted: false },
    });
    expect(await ask()).toBe(false);

    mocks.findPermission.mockResolvedValueOnce(null);
    expect(await ask()).toBe(false);

    mocks.findPermission.mockResolvedValueOnce({
      canReadSensitive: true,
      role: { isDeleted: true },
    });
    expect(await ask()).toBe(false);
  });

  it("says no to a user with no role in the project", async () => {
    mocks.resolveRole.mockResolvedValue(null);
    expect(await ask()).toBe(false);
    expect(mocks.findPermission).not.toHaveBeenCalled();
  });

  it("lets a system administrator through without looking at roles", async () => {
    mocks.findUser.mockResolvedValue({
      access: "ADMIN",
      isActive: true,
      isDeleted: false,
    });
    mocks.resolveRole.mockResolvedValue(null);
    expect(await ask()).toBe(true);
    expect(mocks.resolveRole).not.toHaveBeenCalled();
  });

  it("says no to an unknown, deleted, inactive or access-NONE account", async () => {
    for (const user of [
      null,
      { access: "USER", isActive: true, isDeleted: true },
      { access: "USER", isActive: false, isDeleted: false },
      { access: "NONE", isActive: true, isDeleted: false },
    ]) {
      mocks.findUser.mockResolvedValueOnce(user);
      expect(await ask()).toBe(false);
    }
    expect(mocks.resolveRole).not.toHaveBeenCalled();
  });
});
