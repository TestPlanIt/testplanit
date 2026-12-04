// Project check on the mention search: users are searched, and marked as
// members of a project, only for someone who can open that project, and the
// search runs through the caller's own client so the access rules decide
// which users they see.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerAuthSession: vi.fn(),
  userHasProjectAccess: vi.fn(),
  projectFindUnique: vi.fn(),
  userFindMany: vi.fn(),
  unrestrictedUserFindMany: vi.fn(),
  getEnhancedDb: vi.fn(),
}));

vi.mock("~/server/auth", () => ({
  getServerAuthSession: mocks.getServerAuthSession,
}));
vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: mocks.userHasProjectAccess,
}));
vi.mock("~/server/db", () => ({
  db: {
    projects: { findUnique: mocks.projectFindUnique },
    user: { findMany: mocks.unrestrictedUserFindMany },
  },
}));
vi.mock("~/lib/auth/utils", () => ({
  getEnhancedDb: mocks.getEnhancedDb,
}));

import { GET } from "./route";

const search = (query: string) =>
  new NextRequest(`http://localhost/api/users/search-for-mentions${query}`);

const user = (id: string) => ({
  id,
  name: `User ${id}`,
  email: `${id}@example.com`,
  image: null,
  isActive: true,
  isDeleted: false,
  access: "USER",
});

describe("mention search project check", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerAuthSession.mockResolvedValue({ user: { id: "u1" } });
    mocks.userHasProjectAccess.mockResolvedValue(true);
    mocks.getEnhancedDb.mockResolvedValue({
      user: { findMany: mocks.userFindMany },
    });
    mocks.projectFindUnique.mockResolvedValue({
      defaultAccessType: "NO_ACCESS",
      assignedUsers: [{ userId: "assigned" }],
      groupPermissions: [
        {
          accessType: "GLOBAL_ROLE",
          group: { assignedUsers: [{ userId: "in-group" }] },
        },
        {
          accessType: "NO_ACCESS",
          group: { assignedUsers: [{ userId: "in-denied-group" }] },
        },
      ],
    });
    mocks.userFindMany.mockResolvedValue([
      user("assigned"),
      user("in-group"),
      user("in-denied-group"),
      user("outsider"),
    ]);
  });

  it("answers 404 and searches nothing for a project the user cannot open", async () => {
    mocks.userHasProjectAccess.mockResolvedValue(false);
    const response = await GET(search("?q=user&projectId=3"));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Project not found" });
    expect(mocks.userHasProjectAccess).toHaveBeenCalledWith({ id: "u1" }, 3);
    expect(mocks.projectFindUnique).not.toHaveBeenCalled();
    expect(mocks.userFindMany).not.toHaveBeenCalled();
  });

  it("searches users with the caller's own client, never the unrestricted one", async () => {
    const response = await GET(search("?q=ann&projectId=3"));
    expect(response.status).toBe(200);
    expect(mocks.getEnhancedDb).toHaveBeenCalledWith({ user: { id: "u1" } });
    expect(mocks.userFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.userFindMany.mock.calls[0][0].where).toEqual({
      AND: [
        {
          OR: [
            { name: { contains: "ann", mode: "insensitive" } },
            { email: { contains: "ann", mode: "insensitive" } },
          ],
        },
      ],
    });
    expect(mocks.unrestrictedUserFindMany).not.toHaveBeenCalled();
  });

  it("returns the matching users, each marked as a member of the project or not", async () => {
    const response = await GET(search("?q=user&projectId=3"));
    expect(response.status).toBe(200);
    expect(mocks.userHasProjectAccess).toHaveBeenCalledWith({ id: "u1" }, 3);
    expect(mocks.projectFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 3 } })
    );
    const { users } = await response.json();
    expect(
      users.map((found: { id: string; isProjectMember: boolean }) => [
        found.id,
        found.isProjectMember,
      ])
    ).toEqual([
      ["assigned", true],
      ["in-group", true],
      ["in-denied-group", false],
      ["outsider", false],
    ]);
    expect(users[0]).toEqual({
      id: "assigned",
      name: "User assigned",
      email: "assigned@example.com",
      image: null,
      isProjectMember: true,
      isActive: true,
      isDeleted: false,
    });
  });

  it.each([
    ["no projectId", "?q=user", "projectId is required"],
    ["a projectId that is not a number", "?projectId=abc", "Invalid projectId"],
  ])(
    "answers 400 to %s before the project is checked",
    async (_case, query, error) => {
      const response = await GET(search(query));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error });
      expect(mocks.userHasProjectAccess).not.toHaveBeenCalled();
      expect(mocks.userFindMany).not.toHaveBeenCalled();
    }
  );

  it("answers 401 without a session, before the project is checked", async () => {
    mocks.getServerAuthSession.mockResolvedValue(null);
    const response = await GET(search("?q=user&projectId=3"));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Unauthorized" });
    expect(mocks.userHasProjectAccess).not.toHaveBeenCalled();
    expect(mocks.userFindMany).not.toHaveBeenCalled();
  });
});
