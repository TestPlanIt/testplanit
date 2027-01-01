import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  hasProjectAccess: vi.fn(),
  isProjectAdmin: vi.fn(),
}));
vi.mock("~/server/auth", () => ({ getServerAuthSession: mocks.session }));
vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: mocks.hasProjectAccess,
}));
vi.mock("~/lib/services/areaPermission", () => ({
  isProjectAdminFor: mocks.isProjectAdmin,
}));

import {
  actionUser,
  actionUserAdministering,
  actionUserInProject,
} from "./actionAccess";

const user = { id: "u1", access: "USER" };

describe("action access", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.session.mockResolvedValue({ user });
    mocks.hasProjectAccess.mockResolvedValue(true);
    mocks.isProjectAdmin.mockResolvedValue(true);
  });

  it("answers null without a session", async () => {
    mocks.session.mockResolvedValue(null);
    expect(await actionUser()).toBeNull();
    expect(await actionUserInProject(1)).toBeNull();
    expect(await actionUserAdministering(1)).toBeNull();
  });

  it.each(["NONE", undefined, null])(
    "answers null for an account whose access level is %s",
    async (access) => {
      mocks.session.mockResolvedValue({ user: { ...user, access } });
      expect(await actionUser()).toBeNull();
      expect(await actionUserInProject(1)).toBeNull();
      expect(await actionUserAdministering(1)).toBeNull();
      expect(mocks.hasProjectAccess).not.toHaveBeenCalled();
    }
  );

  it.each([[undefined], ["1"], [1.5], [{ in: [1] }]])(
    "refuses a project id of %j without a lookup",
    async (projectId) => {
      expect(await actionUserInProject(projectId)).toBeNull();
      expect(await actionUserAdministering(projectId)).toBeNull();
      expect(mocks.hasProjectAccess).not.toHaveBeenCalled();
      expect(mocks.isProjectAdmin).not.toHaveBeenCalled();
    }
  );

  it("lets in a user who can open the project", async () => {
    expect(await actionUserInProject(3)).toEqual(user);
    expect(mocks.hasProjectAccess).toHaveBeenCalledWith(user, 3);
  });

  it("keeps out a user who cannot open the project", async () => {
    mocks.hasProjectAccess.mockResolvedValue(false);
    expect(await actionUserInProject(3)).toBeNull();
  });

  it("lets in project admins and system administrators only", async () => {
    mocks.isProjectAdmin.mockResolvedValue(false);
    expect(await actionUserAdministering(3)).toBeNull();

    mocks.session.mockResolvedValue({ user: { id: "a", access: "ADMIN" } });
    expect(await actionUserAdministering(3)).toEqual({
      id: "a",
      access: "ADMIN",
    });
  });
});
