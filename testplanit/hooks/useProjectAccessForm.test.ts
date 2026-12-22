import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createAssignments: vi.fn(),
  deleteAssignments: vi.fn(),
  upsertUserPermission: vi.fn(),
  deleteUserPermissions: vi.fn(),
  upsertGroupPermission: vi.fn(),
  deleteGroupPermissions: vi.fn(),
}));

vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    projectAssignment: {
      useCreateMany: () => ({ mutateAsync: mocks.createAssignments }),
      useDeleteMany: () => ({ mutateAsync: mocks.deleteAssignments }),
    },
    userProjectPermission: {
      useUpsert: () => ({ mutateAsync: mocks.upsertUserPermission }),
      useDeleteMany: () => ({ mutateAsync: mocks.deleteUserPermissions }),
    },
    groupProjectPermission: {
      useUpsert: () => ({ mutateAsync: mocks.upsertGroupPermission }),
      useDeleteMany: () => ({ mutateAsync: mocks.deleteGroupPermissions }),
    },
  }),
}));

import {
  buildProjectAccessFormState,
  computeProjectAccessEditRestrictions,
  useSaveProjectAccess,
  type ProjectAccessFormState,
} from "./useProjectAccessForm";

const PROJECT_ID = 7;
const DEFAULT = { accessType: "PROJECT_DEFAULT", roleId: "NONE" };

function save(args: {
  initial: ProjectAccessFormState;
  submitted: Partial<ProjectAccessFormState>;
  assignedUserIds: string[];
}) {
  const { result } = renderHook(() => useSaveProjectAccess(PROJECT_ID));
  return result.current(args);
}

describe("buildProjectAccessFormState", () => {
  it("lists every assigned user and every group, with their own row or the project default", () => {
    const state = buildProjectAccessFormState({
      assignments: [{ userId: "u1" }, { userId: "u2" }],
      userPermissions: [
        { userId: "u1", accessType: "SPECIFIC_ROLE" as never, roleId: 4 },
        // A row without an assignment is not a member the editor lists.
        { userId: "u9", accessType: "NO_ACCESS" as never, roleId: null },
      ],
      groupPermissions: [
        { groupId: 2, accessType: "GLOBAL_ROLE" as never, roleId: null },
      ],
      groups: [{ id: 1 }, { id: 2 }],
    });

    expect(state).toEqual({
      userPermissions: {
        u1: { accessType: "SPECIFIC_ROLE", roleId: "4" },
        u2: DEFAULT,
      },
      groupPermissions: {
        "1": DEFAULT,
        "2": { accessType: "GLOBAL_ROLE", roleId: "NONE" },
      },
    });
  });
});

describe("computeProjectAccessEditRestrictions", () => {
  const PLAIN = 1;
  const LEAD = 2; // Settings canAddEdit
  const MANAGER = 3; // ProjectAccessControl canAddEdit
  const VIEW_ONLY = 4; // a row for the area with nothing granted
  const input = {
    roles: [
      { id: PLAIN, rolePermissions: [{ area: "TestRuns", canAddEdit: true }] },
      { id: LEAD, rolePermissions: [{ area: "Settings", canAddEdit: true }] },
      {
        id: MANAGER,
        rolePermissions: [{ area: "ProjectAccessControl", canAddEdit: true }],
      },
      {
        id: VIEW_ONLY,
        rolePermissions: [{ area: "ProjectAccessControl", canAddEdit: false }],
      },
    ],
    users: [
      { id: "plain", access: "USER", roleId: PLAIN },
      { id: "leadGlobal", access: "USER", roleId: LEAD },
      { id: "systemPA", access: "PROJECTADMIN", roleId: PLAIN },
      { id: "hasLeadRow", access: "USER", roleId: PLAIN },
      { id: "leadGlobalRow", access: "USER", roleId: LEAD },
      { id: "plainRow", access: "USER", roleId: PLAIN },
    ],
    groups: [
      { id: 1, assignedUsers: [{ userId: "plain" }] },
      { id: 2, assignedUsers: [{ userId: "plain" }, { userId: "leadGlobal" }] },
      { id: 3, assignedUsers: [] },
      { id: 4, assignedUsers: [] },
      { id: 5, assignedUsers: [{ userId: "leadGlobal" }] },
    ],
    userPermissions: [
      {
        userId: "hasLeadRow",
        accessType: "SPECIFIC_ROLE" as never,
        roleId: LEAD,
      },
      {
        userId: "leadGlobalRow",
        accessType: "GLOBAL_ROLE" as never,
        roleId: null,
      },
      {
        userId: "plainRow",
        accessType: "SPECIFIC_ROLE" as never,
        roleId: PLAIN,
      },
    ],
    groupPermissions: [
      {
        groupId: 1,
        accessType: "SPECIFIC_ROLE" as never,
        roleId: PLAIN,
        derivedFromMapping: false,
      },
      {
        groupId: 3,
        accessType: "SPECIFIC_ROLE" as never,
        roleId: MANAGER,
        derivedFromMapping: false,
      },
      {
        groupId: 4,
        accessType: "SPECIFIC_ROLE" as never,
        roleId: PLAIN,
        derivedFromMapping: true,
      },
      {
        groupId: 5,
        accessType: "GLOBAL_ROLE" as never,
        roleId: null,
        derivedFromMapping: false,
      },
    ],
  };
  const sorted = (set: ReadonlySet<string | number>) => [...set].sort();

  it("restricts nothing for a system admin", () => {
    const r = computeProjectAccessEditRestrictions({
      ...input,
      isSystemAdmin: true,
    });
    expect(
      Object.values(r).every((set: ReadonlySet<unknown>) => set.size === 0)
    ).toBe(true);
  });

  it("mirrors the server's limits for everyone else", () => {
    const r = computeProjectAccessEditRestrictions({
      ...input,
      isSystemAdmin: false,
    });
    // Roles carrying project administration or access control.
    expect(sorted(r.restrictedRoleIds)).toEqual([LEAD, MANAGER]);
    // Users whose own global role is one of them.
    expect(sorted(r.noGlobalRoleUserIds)).toEqual([
      "leadGlobal",
      "leadGlobalRow",
    ]);
    // System project admins, and grants that carry such a role.
    expect(sorted(r.lockedUserIds)).toEqual([
      "hasLeadRow",
      "leadGlobalRow",
      "systemPA",
    ]);
    // Groups with a member whose global role is one of them.
    expect(sorted(r.noGlobalRoleGroupIds)).toEqual(["2", "5"]);
    // Grants carrying such a role, by role or through a member's global
    // role, and grants that came from a SCIM mapping.
    expect(sorted(r.lockedGroupIds)).toEqual(["3", "4", "5"]);
  });
});

describe("useSaveProjectAccess", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const mock of Object.values(mocks)) mock.mockResolvedValue({});
  });

  it("writes nothing when nothing changed, grants with a role included", async () => {
    // An untouched grant is not re-sent: it may be one the viewer is not
    // allowed to change, and the server would refuse the whole save.
    const initial: ProjectAccessFormState = {
      userPermissions: {
        u1: DEFAULT,
        u2: { accessType: "SPECIFIC_ROLE", roleId: "4" },
        u3: { accessType: "GLOBAL_ROLE", roleId: "NONE" },
      },
      groupPermissions: {
        "1": DEFAULT,
        "2": { accessType: "SPECIFIC_ROLE", roleId: "4" },
      },
    };
    expect(
      await save({
        initial,
        submitted: initial,
        assignedUserIds: ["u1", "u2", "u3"],
      })
    ).toBe(true);
    for (const mock of Object.values(mocks))
      expect(mock).not.toHaveBeenCalled();
  });

  it("adds a member with a role: an assignment and their own permission row", async () => {
    const ok = await save({
      initial: { userPermissions: {}, groupPermissions: {} },
      submitted: {
        userPermissions: { u2: { accessType: "SPECIFIC_ROLE", roleId: "4" } },
      },
      assignedUserIds: [],
    });

    expect(ok).toBe(true);
    expect(mocks.createAssignments).toHaveBeenCalledWith({
      data: [{ userId: "u2", projectId: PROJECT_ID }],
    });
    expect(mocks.upsertUserPermission).toHaveBeenCalledWith({
      where: { userId_projectId: { userId: "u2", projectId: PROJECT_ID } },
      create: {
        userId: "u2",
        projectId: PROJECT_ID,
        accessType: "SPECIFIC_ROLE",
        roleId: 4,
      },
      update: { accessType: "SPECIFIC_ROLE", roleId: 4 },
    });
    expect(mocks.deleteAssignments).not.toHaveBeenCalled();
  });

  it("adds a member on the project default: an assignment and no permission row", async () => {
    await save({
      initial: { userPermissions: {}, groupPermissions: {} },
      submitted: { userPermissions: { u2: DEFAULT } },
      assignedUserIds: [],
    });
    expect(mocks.createAssignments).toHaveBeenCalledTimes(1);
    expect(mocks.upsertUserPermission).not.toHaveBeenCalled();
    expect(mocks.deleteUserPermissions).not.toHaveBeenCalled();
  });

  it("removes a member: their assignment and their own permission row", async () => {
    await save({
      initial: {
        userPermissions: { u1: { accessType: "SPECIFIC_ROLE", roleId: "4" } },
        groupPermissions: {},
      },
      submitted: { userPermissions: {} },
      assignedUserIds: ["u1"],
    });
    const key = { userId: "u1", projectId: PROJECT_ID };
    expect(mocks.deleteAssignments).toHaveBeenCalledWith({
      where: { OR: [key] },
    });
    expect(mocks.deleteUserPermissions).toHaveBeenCalledWith({
      where: { OR: [key] },
    });
    expect(mocks.upsertUserPermission).not.toHaveBeenCalled();
  });

  it("deletes the row when a member goes back to the project default", async () => {
    await save({
      initial: {
        userPermissions: { u1: { accessType: "NO_ACCESS", roleId: "NONE" } },
        groupPermissions: {},
      },
      submitted: { userPermissions: { u1: DEFAULT } },
      assignedUserIds: ["u1"],
    });
    expect(mocks.deleteUserPermissions).toHaveBeenCalledWith({
      where: { OR: [{ userId: "u1", projectId: PROJECT_ID }] },
    });
    expect(mocks.deleteAssignments).not.toHaveBeenCalled();
  });

  it("skips a SPECIFIC_ROLE entry that names no role", async () => {
    await save({
      initial: { userPermissions: { u1: DEFAULT }, groupPermissions: {} },
      submitted: {
        userPermissions: {
          u1: { accessType: "SPECIFIC_ROLE", roleId: "NONE" },
        },
      },
      assignedUserIds: ["u1"],
    });
    expect(mocks.upsertUserPermission).not.toHaveBeenCalled();
  });

  it("grants, changes and removes group access the same way", async () => {
    await save({
      initial: {
        userPermissions: {},
        groupPermissions: {
          "1": DEFAULT,
          "2": { accessType: "SPECIFIC_ROLE", roleId: "4" },
          "3": { accessType: "GLOBAL_ROLE", roleId: "NONE" },
        },
      },
      submitted: {
        groupPermissions: {
          "1": { accessType: "GLOBAL_ROLE", roleId: "NONE" },
          "2": { accessType: "SPECIFIC_ROLE", roleId: "5" },
          "3": DEFAULT,
        },
      },
      assignedUserIds: [],
    });

    expect(mocks.upsertGroupPermission).toHaveBeenCalledTimes(2);
    expect(mocks.upsertGroupPermission).toHaveBeenCalledWith({
      where: { groupId_projectId: { groupId: 1, projectId: PROJECT_ID } },
      create: {
        groupId: 1,
        projectId: PROJECT_ID,
        accessType: "GLOBAL_ROLE",
        roleId: null,
      },
      update: { accessType: "GLOBAL_ROLE", roleId: null },
    });
    expect(mocks.upsertGroupPermission).toHaveBeenCalledWith(
      expect.objectContaining({
        update: { accessType: "SPECIFIC_ROLE", roleId: 5 },
      })
    );
    expect(mocks.deleteGroupPermissions).toHaveBeenCalledWith({
      where: { OR: [{ groupId: 3, projectId: PROJECT_ID }] },
    });
  });

  it("reports a refused write and still attempts the rest", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.createAssignments.mockRejectedValue(new Error("denied"));
    const ok = await save({
      initial: { userPermissions: {}, groupPermissions: { "1": DEFAULT } },
      submitted: {
        userPermissions: { u2: { accessType: "GLOBAL_ROLE", roleId: "NONE" } },
        groupPermissions: {
          "1": { accessType: "GLOBAL_ROLE", roleId: "NONE" },
        },
      },
      assignedUserIds: [],
    });
    expect(ok).toBe(false);
    expect(mocks.upsertUserPermission).toHaveBeenCalledTimes(1);
    expect(mocks.upsertGroupPermission).toHaveBeenCalledTimes(1);
  });
});
