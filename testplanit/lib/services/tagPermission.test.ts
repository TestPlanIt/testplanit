import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findUser: vi.fn(),
  resolveProjectScopes: vi.fn(),
}));

vi.mock("~/lib/db", () => ({
  baseDb: { user: { findUnique: mocks.findUser } },
}));
vi.mock("~/lib/authContext", () => ({
  resolveProjectScopes: mocks.resolveProjectScopes,
}));

import { userMayCreateTags } from "./tagPermission";

const account = (over: Record<string, unknown> = {}) => ({
  id: "u1",
  access: "USER",
  roleId: 4,
  isActive: true,
  isDeleted: false,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findUser.mockResolvedValue(account());
  mocks.resolveProjectScopes.mockResolvedValue({ createsTags: true });
});

describe("userMayCreateTags", () => {
  it("answers from the same scopes the Tags access rule reads", async () => {
    expect(await userMayCreateTags("u1")).toBe(true);
    expect(mocks.resolveProjectScopes).toHaveBeenCalledWith({
      id: "u1",
      access: "USER",
      roleId: 4,
      role: null,
    });

    mocks.resolveProjectScopes.mockResolvedValue({ createsTags: false });
    expect(await userMayCreateTags("u1")).toBe(false);
  });

  it("lets a system administrator through without looking at projects", async () => {
    mocks.findUser.mockResolvedValue(account({ access: "ADMIN" }));
    mocks.resolveProjectScopes.mockResolvedValue({ createsTags: false });
    expect(await userMayCreateTags("u1")).toBe(true);
    expect(mocks.resolveProjectScopes).not.toHaveBeenCalled();
  });

  it("says no to an unknown, deleted, inactive or access-NONE account", async () => {
    for (const user of [
      null,
      account({ isDeleted: true }),
      account({ isActive: false }),
      account({ access: "NONE" }),
    ]) {
      mocks.findUser.mockResolvedValueOnce(user);
      expect(await userMayCreateTags("u1")).toBe(false);
    }
    expect(mocks.resolveProjectScopes).not.toHaveBeenCalled();
  });
});
