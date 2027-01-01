/**
 * Project access runs through the real resolveViewerProjectScope over mocked
 * permission rows, so these cases walk the app's project ladder rather than a
 * stand-in for it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  findUser: vi.fn(),
  findProjects: vi.fn(),
  findProject: vi.fn(),
  findUserPermissions: vi.fn(),
  findGroupPermissions: vi.fn(),
  findAssignments: vi.fn(),
  findCases: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
// No cache: every request walks the ladder over the rows below.
vi.mock("~/lib/valkey", () => ({ default: null }));
vi.mock("~/lib/db", () => ({
  baseDb: {
    user: { findUnique: mocks.findUser },
    projects: { findMany: mocks.findProjects, findFirst: mocks.findProject },
    userProjectPermission: { findMany: mocks.findUserPermissions },
    groupProjectPermission: { findMany: mocks.findGroupPermissions },
    projectAssignment: { findMany: mocks.findAssignments },
    rolePermission: { findMany: async () => [] },
    orgUnit: { findMany: async () => [] },
    repositoryCases: { findMany: mocks.findCases },
  },
}));

import { POST } from "./route";

const PROJECT_ID = 3;

const request = (body: unknown) =>
  ({ json: async () => body }) as unknown as Request;

/** Project 3 as the ladder reads it: no default access, made by someone else. */
function projectRow(overrides: Record<string, unknown> = {}) {
  return {
    id: PROJECT_ID,
    createdBy: "someone-else",
    defaultAccessType: "NO_ACCESS",
    defaultRoleId: null,
    isDeleted: false,
    orgUnitId: null,
    ...overrides,
  };
}

const signedInAsAdmin = () => {
  mocks.getServerSession.mockResolvedValue({
    user: { id: "ada", access: "ADMIN" },
  });
  mocks.findUser.mockResolvedValue({ access: "ADMIN", roleId: 1 });
};

describe("POST /api/repository-cases/by-project", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerSession.mockResolvedValue({
      user: { id: "bob", access: "USER" },
    });
    mocks.findUser.mockResolvedValue({ access: "USER", roleId: 2 });
    mocks.findProjects.mockResolvedValue([projectRow()]);
    mocks.findUserPermissions.mockResolvedValue([]);
    mocks.findGroupPermissions.mockResolvedValue([]);
    mocks.findAssignments.mockResolvedValue([]);
    mocks.findProject.mockResolvedValue({ id: PROJECT_ID });
    mocks.findCases.mockResolvedValue([]);
  });

  it("returns 401 without a session", async () => {
    mocks.getServerSession.mockResolvedValue(null);

    const response = await POST(request({ projectId: PROJECT_ID }));

    expect(response.status).toBe(401);
  });

  it("returns 400 without a project id", async () => {
    const response = await POST(request({}));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid project ID" });
  });

  describe("who may read the cases", () => {
    const groupGrantsARole = () =>
      mocks.findGroupPermissions.mockResolvedValue([
        { projectId: PROJECT_ID, accessType: "SPECIFIC_ROLE", roleId: 4 },
      ]);

    it("lets in a member of a group granted a role", async () => {
      groupGrantsARole();

      const response = await POST(request({ projectId: PROJECT_ID }));

      expect(response.status).toBe(200);
      expect(mocks.findCases).toHaveBeenCalled();
    });

    it("refuses a user set to No access although their group grants a role", async () => {
      groupGrantsARole();
      mocks.findUserPermissions.mockResolvedValue([
        { projectId: PROJECT_ID, accessType: "NO_ACCESS", roleId: null },
      ]);

      const response = await POST(request({ projectId: PROJECT_ID }));

      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({
        error: "Project not found or access denied",
      });
      expect(mocks.findProject).not.toHaveBeenCalled();
      expect(mocks.findCases).not.toHaveBeenCalled();
    });

    it("refuses an account with access NONE although their group grants a role", async () => {
      groupGrantsARole();
      mocks.findUser.mockResolvedValue({ access: "NONE", roleId: 2 });

      const response = await POST(request({ projectId: PROJECT_ID }));

      expect(response.status).toBe(404);
      expect(mocks.findProject).not.toHaveBeenCalled();
      expect(mocks.findCases).not.toHaveBeenCalled();
    });

    it.each([
      ["a role", "SPECIFIC_ROLE", 5],
      ["default access", "DEFAULT", null],
    ])(
      "lets in a user the project default gives %s",
      async (_label, defaultAccessType, defaultRoleId) => {
        mocks.findProjects.mockResolvedValue([
          projectRow({ defaultAccessType, defaultRoleId }),
        ]);

        const response = await POST(request({ projectId: PROJECT_ID }));

        expect(response.status).toBe(200);
        expect(mocks.findProject).toHaveBeenCalledWith({
          where: { id: PROJECT_ID, isDeleted: false },
        });
        expect(mocks.findCases).toHaveBeenCalled();
      }
    );

    it("lets in the user who created the project", async () => {
      mocks.findProjects.mockResolvedValue([projectRow({ createdBy: "bob" })]);

      const response = await POST(request({ projectId: PROJECT_ID }));

      expect(response.status).toBe(200);
    });

    it("refuses a user nothing grants the project", async () => {
      const response = await POST(request({ projectId: PROJECT_ID }));

      expect(response.status).toBe(404);
      expect(mocks.findCases).not.toHaveBeenCalled();
    });

    it("lets a system admin into any live project", async () => {
      signedInAsAdmin();

      const response = await POST(request({ projectId: PROJECT_ID }));

      expect(response.status).toBe(200);
      expect(mocks.findUser).toHaveBeenCalledWith({
        where: { id: "ada" },
        select: { access: true, roleId: true },
      });
      expect(mocks.findProjects).not.toHaveBeenCalled();
    });

    it("answers 404 for a deleted project", async () => {
      signedInAsAdmin();
      mocks.findProject.mockResolvedValue(null);

      const response = await POST(request({ projectId: PROJECT_ID }));

      expect(response.status).toBe(404);
      expect(mocks.findCases).not.toHaveBeenCalled();
    });
  });

  describe("the cases", () => {
    beforeEach(signedInAsAdmin);

    it("reads the project's live, unarchived cases in live folders", async () => {
      await POST(request({ projectId: PROJECT_ID }));

      expect(mocks.findCases.mock.calls[0][0].where).toEqual({
        isDeleted: false,
        isArchived: false,
        projectId: PROJECT_ID,
        folder: { isDeleted: false },
      });
    });

    it("narrows to the selected cases in run mode", async () => {
      await POST(
        request({
          projectId: PROJECT_ID,
          isRunMode: true,
          selectedTestCases: [11, 12],
        })
      );

      expect(mocks.findCases.mock.calls[0][0].where.id).toEqual({
        in: [11, 12],
      });
    });
  });
});
