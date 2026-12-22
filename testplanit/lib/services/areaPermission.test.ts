/**
 * The effective-permission ladder. This module is what /api/get-user-permissions
 * answers with — i.e. what the UI uses to decide whether to show a gated
 * action — so every server-side gate that claims to "match the UI" is only as
 * correct as these rungs.
 *
 * The group GLOBAL_ROLE rung is called out specially: it is the one a previous
 * copy of this ladder omitted, which made the server stricter than the UI for
 * SCIM/SAML deployments that grant access at the group level.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/db", () => ({ baseDb: {} }));

const {
  ALL_AREA_PERMISSIONS,
  NO_AREA_PERMISSIONS,
  areaPermissionsFrom,
  canViewProjectAccess,
  hasProjectAccess,
  isProjectAdminFor,
  permissionsForArea,
  resolveEffectiveProjectAccess,
  resolveEligibleRoleIds,
  userHasAreaPermission,
} = await import("./areaPermission");

const closerRole = (id = 1) => ({
  id,
  name: "Tester",
  rolePermissions: [
    { area: "TestRuns", canAddEdit: true, canDelete: false, canClose: true },
    { area: "Sessions", canAddEdit: true, canDelete: false, canClose: false },
  ],
});

const editorRole = (id = 2) => ({
  id,
  name: "Contributor",
  rolePermissions: [
    { area: "TestRuns", canAddEdit: true, canDelete: true, canClose: false },
  ],
});

interface Fixture {
  access?: string;
  globalRole?: ReturnType<typeof closerRole> | null;
  groupIds?: number[];
  userPerm?: { accessType: string; role?: unknown } | null;
  groupPerms?: Array<{ accessType: string; role?: unknown }>;
  projectDefaultAccessType?: string;
  projectDefaultRole?: unknown;
  projectCreatedBy?: string;
  assigned?: boolean;
  projectDeleted?: boolean;
  missingUser?: boolean;
  missingProject?: boolean;
}

const makeDb = (f: Fixture) => ({
  user: {
    findUnique: vi.fn().mockResolvedValue(
      f.missingUser
        ? null
        : {
            id: "u1",
            access: f.access ?? "USER",
            role: f.globalRole ?? null,
            groups: (f.groupIds ?? []).map((groupId) => ({ groupId })),
          }
    ),
  },
  projects: {
    findUnique: vi.fn().mockResolvedValue(
      f.missingProject
        ? null
        : {
            id: 1,
            createdBy: f.projectCreatedBy ?? "someone-else",
            isDeleted: f.projectDeleted ?? false,
            defaultAccessType: f.projectDefaultAccessType ?? "DEFAULT",
            defaultRole: f.projectDefaultRole ?? null,
          }
    ),
  },
  userProjectPermission: {
    findUnique: vi.fn().mockResolvedValue(f.userPerm ?? null),
  },
  groupProjectPermission: {
    findMany: vi.fn().mockResolvedValue(f.groupPerms ?? []),
  },
  projectAssignment: {
    findUnique: vi.fn().mockResolvedValue(f.assigned ? { userId: "u1" } : null),
  },
});

const canClose = (f: Fixture) =>
  userHasAreaPermission(
    "u1",
    1,
    "TestRuns" as never,
    "canClose",
    makeDb(f) as never
  );

beforeEach(() => vi.clearAllMocks());

describe("permissionsForArea", () => {
  it("grants nothing when the role has no row for the area", () => {
    expect(
      permissionsForArea(closerRole() as never, "Milestones" as never)
    ).toEqual(NO_AREA_PERMISSIONS);
  });

  it("grants nothing for a null role", () => {
    expect(permissionsForArea(null, "TestRuns" as never)).toEqual(
      NO_AREA_PERMISSIONS
    );
  });

  it("returns the role's bits for the area", () => {
    expect(
      permissionsForArea(closerRole() as never, "TestRuns" as never)
    ).toEqual({
      canAddEdit: true,
      canDelete: false,
      canClose: true,
    });
  });
});

describe("system access", () => {
  it("grants a system ADMIN everything, even with an explicit NO_ACCESS row", async () => {
    await expect(
      canClose({ access: "ADMIN", userPerm: { accessType: "NO_ACCESS" } })
    ).resolves.toBe(true);
  });

  it("grants a system PROJECTADMIN everything on a project they are assigned to", async () => {
    await expect(
      canClose({ access: "PROJECTADMIN", assigned: true })
    ).resolves.toBe(true);
  });

  it("gives an unassigned system PROJECTADMIN only what their role grants", async () => {
    await expect(canClose({ access: "PROJECTADMIN" })).resolves.toBe(false);
    await expect(
      canClose({
        access: "PROJECTADMIN",
        globalRole: closerRole(),
        projectDefaultAccessType: "GLOBAL_ROLE",
      })
    ).resolves.toBe(true);
  });

  // Unlike ADMIN, a PROJECTADMIN is subject to an explicit denial.
  it("denies a PROJECTADMIN who is explicitly denied the project", async () => {
    await expect(
      canClose({
        access: "PROJECTADMIN",
        assigned: true,
        userPerm: { accessType: "NO_ACCESS" },
      })
    ).resolves.toBe(false);
  });

  it("denies a PROJECTADMIN when the project itself denies by default", async () => {
    await expect(
      canClose({
        access: "PROJECTADMIN",
        projectDefaultAccessType: "NO_ACCESS",
      })
    ).resolves.toBe(false);
  });

  it("denies a user whose system access is NONE, whatever grants them the project", async () => {
    for (const fixture of [
      { userPerm: { accessType: "SPECIFIC_ROLE", role: closerRole() } },
      { globalRole: closerRole(), userPerm: { accessType: "GLOBAL_ROLE" } },
      {
        groupIds: [5],
        groupPerms: [{ accessType: "SPECIFIC_ROLE", role: closerRole() }],
      },
      {
        globalRole: closerRole(),
        projectDefaultAccessType: "GLOBAL_ROLE",
      },
      {
        projectDefaultAccessType: "SPECIFIC_ROLE",
        projectDefaultRole: closerRole(),
      },
      { projectCreatedBy: "u1" },
    ]) {
      const resolution = await resolveEffectiveProjectAccess(
        "u1",
        1,
        makeDb({ ...fixture, access: "NONE" }) as never
      );
      expect(resolution.resolved).toBe(true);
      expect(resolution.accessDenied).toBe(true);
      expect(resolution.isProjectAdmin).toBe(false);
      expect(hasProjectAccess(resolution)).toBe(false);
      expect(areaPermissionsFrom(resolution, "TestRuns" as never)).toEqual(
        NO_AREA_PERMISSIONS
      );
      // The same fixture with USER access does reach the project.
      expect(
        hasProjectAccess(
          await resolveEffectiveProjectAccess(
            "u1",
            1,
            makeDb({ ...fixture, access: "USER" }) as never
          )
        )
      ).toBe(true);
    }
  });
});

describe("user-specific rung", () => {
  it("NO_ACCESS denies outright", async () => {
    await expect(
      canClose({
        userPerm: { accessType: "NO_ACCESS" },
        projectDefaultAccessType: "SPECIFIC_ROLE",
        projectDefaultRole: closerRole(),
      })
    ).resolves.toBe(false);
  });

  it("SPECIFIC_ROLE uses the row's role", async () => {
    await expect(
      canClose({
        userPerm: { accessType: "SPECIFIC_ROLE", role: closerRole() },
      })
    ).resolves.toBe(true);
    await expect(
      canClose({
        userPerm: { accessType: "SPECIFIC_ROLE", role: editorRole() },
      })
    ).resolves.toBe(false);
  });

  it("GLOBAL_ROLE uses the user's own global role", async () => {
    await expect(
      canClose({
        userPerm: { accessType: "GLOBAL_ROLE" },
        globalRole: closerRole(),
      })
    ).resolves.toBe(true);
  });

  it("DEFAULT defers to the lower rungs", async () => {
    await expect(
      canClose({
        userPerm: { accessType: "DEFAULT" },
        projectDefaultAccessType: "SPECIFIC_ROLE",
        projectDefaultRole: closerRole(),
      })
    ).resolves.toBe(true);
  });
});

describe("group rung", () => {
  it("a group SPECIFIC_ROLE grant carries that role", async () => {
    await expect(
      canClose({
        groupIds: [7],
        groupPerms: [{ accessType: "SPECIFIC_ROLE", role: closerRole() }],
      })
    ).resolves.toBe(true);
  });

  // The rung a previous copy of this ladder was missing: the server denied
  // users the UI was happily offering the action to.
  it("a group GLOBAL_ROLE grant carries the member's own global role", async () => {
    await expect(
      canClose({
        groupIds: [7],
        groupPerms: [{ accessType: "GLOBAL_ROLE" }],
        globalRole: closerRole(),
      })
    ).resolves.toBe(true);
  });

  it("a group SPECIFIC_ROLE grant wins over a group GLOBAL_ROLE grant", async () => {
    await expect(
      canClose({
        groupIds: [7, 8],
        groupPerms: [
          { accessType: "GLOBAL_ROLE" },
          { accessType: "SPECIFIC_ROLE", role: editorRole() },
        ],
        globalRole: closerRole(),
      })
    ).resolves.toBe(false);
  });

  it("the user's own row outranks any group grant", async () => {
    await expect(
      canClose({
        userPerm: { accessType: "SPECIFIC_ROLE", role: editorRole() },
        groupIds: [7],
        groupPerms: [{ accessType: "SPECIFIC_ROLE", role: closerRole() }],
      })
    ).resolves.toBe(false);
  });
});

describe("project-default rung", () => {
  it("GLOBAL_ROLE uses the user's global role", async () => {
    await expect(
      canClose({
        projectDefaultAccessType: "GLOBAL_ROLE",
        globalRole: closerRole(),
      })
    ).resolves.toBe(true);
  });

  it("SPECIFIC_ROLE uses the project's default role", async () => {
    await expect(
      canClose({
        projectDefaultAccessType: "SPECIFIC_ROLE",
        projectDefaultRole: closerRole(),
      })
    ).resolves.toBe(true);
  });

  it("NO_ACCESS denies", async () => {
    await expect(
      canClose({ projectDefaultAccessType: "NO_ACCESS" })
    ).resolves.toBe(false);
  });

  it("DEFAULT with no role resolves to nothing", async () => {
    await expect(canClose({})).resolves.toBe(false);
  });
});

describe("resolveEffectiveProjectAccess", () => {
  it("reports unresolved for a missing user or project", async () => {
    const missingUser = await resolveEffectiveProjectAccess(
      "u1",
      1,
      makeDb({ missingUser: true }) as never
    );
    expect(missingUser.resolved).toBe(false);
    expect(hasProjectAccess(missingUser)).toBe(false);
    expect(areaPermissionsFrom(missingUser, "TestRuns" as never)).toEqual(
      NO_AREA_PERMISSIONS
    );

    const missingProject = await resolveEffectiveProjectAccess(
      "u1",
      1,
      makeDb({ missingProject: true }) as never
    );
    expect(missingProject.resolved).toBe(false);
  });

  it("names the deciding path in the reported access types", async () => {
    const viaGroup = await resolveEffectiveProjectAccess(
      "u1",
      1,
      makeDb({
        groupIds: [7],
        groupPerms: [{ accessType: "SPECIFIC_ROLE", role: closerRole() }],
      }) as never
    );
    expect(viaGroup.groupAccessType).toBe("SPECIFIC_ROLE");
    expect(viaGroup.userAccessType).toBeNull();
    expect(hasProjectAccess(viaGroup)).toBe(true);
  });

  it("gives an admin the full grid on every area", async () => {
    const admin = await resolveEffectiveProjectAccess(
      "u1",
      1,
      makeDb({ access: "ADMIN" }) as never
    );
    expect(areaPermissionsFrom(admin, "Milestones" as never)).toEqual(
      ALL_AREA_PERMISSIONS
    );
  });

  // Group lookups are skipped entirely when a higher rung already decided,
  // which is what keeps the common path to three reads.
  it("does not query group grants when the user's own row decides", async () => {
    const db = makeDb({
      userPerm: { accessType: "SPECIFIC_ROLE", role: closerRole() },
      groupIds: [7],
    });
    await resolveEffectiveProjectAccess("u1", 1, db as never);
    expect(db.groupProjectPermission.findMany).not.toHaveBeenCalled();
  });
});

describe("project admins", () => {
  const settingsAdminRole = (id = 9) => ({
    id,
    name: "Lead",
    rolePermissions: [
      { area: "Settings", canAddEdit: true, canDelete: false, canClose: false },
    ],
  });

  const resolve = (f: Fixture) =>
    resolveEffectiveProjectAccess("u1", 1, makeDb(f) as never);

  it("a Settings canAddEdit role on the user's own row makes a project admin with the full grid", async () => {
    const r = await resolve({
      userPerm: { accessType: "SPECIFIC_ROLE", role: settingsAdminRole() },
    });
    expect(r.isProjectAdmin).toBe(true);
    expect(areaPermissionsFrom(r, "TestRuns" as never)).toEqual(
      ALL_AREA_PERMISSIONS
    );
    expect(r.effectiveRole?.name).toBe("Lead");
  });

  it("the Settings bit counts however the ladder reaches the role — group grant and project default included", async () => {
    const viaGroup = await resolve({
      groupIds: [1],
      groupPerms: [{ accessType: "SPECIFIC_ROLE", role: settingsAdminRole() }],
    });
    expect(viaGroup.isProjectAdmin).toBe(true);

    const viaGlobal = await resolve({
      globalRole: settingsAdminRole() as never,
      projectDefaultAccessType: "GLOBAL_ROLE",
    });
    expect(viaGlobal.isProjectAdmin).toBe(true);

    const viaDefaultRole = await resolve({
      projectDefaultAccessType: "SPECIFIC_ROLE",
      projectDefaultRole: settingsAdminRole(),
    });
    expect(viaDefaultRole.isProjectAdmin).toBe(true);
  });

  it("a role without the Settings bit is not a project admin, whatever else it grants", async () => {
    const r = await resolve({
      userPerm: { accessType: "SPECIFIC_ROLE", role: closerRole() },
    });
    expect(r.isProjectAdmin).toBe(false);
    expect(areaPermissionsFrom(r, "Milestones" as never)).toEqual(
      NO_AREA_PERMISSIONS
    );
  });

  it("the project's creator is a project admin even when the project default denies", async () => {
    const r = await resolve({
      projectCreatedBy: "u1",
      projectDefaultAccessType: "NO_ACCESS",
    });
    expect(r.isProjectAdmin).toBe(true);
    expect(hasProjectAccess(r)).toBe(true);
    expect(areaPermissionsFrom(r, "TestRuns" as never)).toEqual(
      ALL_AREA_PERMISSIONS
    );
  });

  it("the user's own NO_ACCESS row outranks the creator and Settings-bit paths", async () => {
    const r = await resolve({
      projectCreatedBy: "u1",
      globalRole: settingsAdminRole() as never,
      userPerm: { accessType: "NO_ACCESS" },
    });
    expect(r.isProjectAdmin).toBe(false);
    expect(hasProjectAccess(r)).toBe(false);
  });

  it("a system PROJECTADMIN is a project admin only where assigned", async () => {
    const assigned = await resolve({ access: "PROJECTADMIN", assigned: true });
    expect(assigned.isProjectAdmin).toBe(true);
    expect(hasProjectAccess(assigned)).toBe(true);

    const notAssigned = await resolve({ access: "PROJECTADMIN" });
    expect(notAssigned.isProjectAdmin).toBe(false);
    expect(hasProjectAccess(notAssigned)).toBe(false);
  });

  it("a system ADMIN is a project admin everywhere, even when denied", async () => {
    const r = await resolve({
      access: "ADMIN",
      userPerm: { accessType: "NO_ACCESS" },
    });
    expect(r.isProjectAdmin).toBe(true);
  });

  it("isProjectAdminFor answers the same question in one call", async () => {
    await expect(
      isProjectAdminFor(
        "u1",
        1,
        makeDb({
          userPerm: { accessType: "SPECIFIC_ROLE", role: settingsAdminRole() },
        }) as never
      )
    ).resolves.toBe(true);
    await expect(isProjectAdminFor("u1", 1, makeDb({}) as never)).resolves.toBe(
      false
    );
  });

  it("reports isProjectAdmin: false when unresolved", async () => {
    const r = await resolve({ missingProject: true });
    expect(r.isProjectAdmin).toBe(false);
  });
});

describe("the ProjectAccessControl area", () => {
  const AREA = "ProjectAccessControl" as never;
  const accessManagerRole = (id = 11) => ({
    id,
    name: "Manager",
    rolePermissions: [
      {
        area: "ProjectAccessControl",
        canAddEdit: true,
        canDelete: false,
        canClose: false,
      },
    ],
  });
  const settingsAdminRole = (id = 9) => ({
    id,
    name: "Lead",
    rolePermissions: [
      { area: "Settings", canAddEdit: true, canDelete: false, canClose: false },
    ],
  });

  const resolve = (f: Fixture) =>
    resolveEffectiveProjectAccess("u1", 1, makeDb(f) as never);
  const canView = (f: Fixture) =>
    canViewProjectAccess("u1", 1, makeDb(f) as never);

  it("is granted by the effective role, however the ladder reaches it", async () => {
    const own = await resolve({
      userPerm: { accessType: "SPECIFIC_ROLE", role: accessManagerRole() },
    });
    expect(areaPermissionsFrom(own, AREA).canAddEdit).toBe(true);
    expect(own.isProjectAdmin).toBe(false);

    const viaGroup = await resolve({
      groupIds: [1],
      groupPerms: [{ accessType: "SPECIFIC_ROLE", role: accessManagerRole() }],
    });
    expect(areaPermissionsFrom(viaGroup, AREA).canAddEdit).toBe(true);

    const viaGlobal = await resolve({
      globalRole: accessManagerRole() as never,
      projectDefaultAccessType: "GLOBAL_ROLE",
    });
    expect(areaPermissionsFrom(viaGlobal, AREA).canAddEdit).toBe(true);
  });

  it("is always held by a system ADMIN", async () => {
    const r = await resolve({ access: "ADMIN" });
    expect(areaPermissionsFrom(r, AREA)).toEqual(ALL_AREA_PERMISSIONS);
  });

  it("does not come with a Settings canAddEdit role, though every other area does", async () => {
    const r = await resolve({
      userPerm: { accessType: "SPECIFIC_ROLE", role: settingsAdminRole() },
    });
    expect(r.isProjectAdmin).toBe(true);
    expect(areaPermissionsFrom(r, "TestRuns" as never)).toEqual(
      ALL_AREA_PERMISSIONS
    );
    expect(areaPermissionsFrom(r, AREA)).toEqual(NO_AREA_PERMISSIONS);
  });

  it("does not come with creating the project", async () => {
    const r = await resolve({
      projectCreatedBy: "u1",
      projectDefaultAccessType: "GLOBAL_ROLE",
      globalRole: closerRole() as never,
    });
    expect(r.isProjectAdmin).toBe(true);
    expect(areaPermissionsFrom(r, AREA)).toEqual(NO_AREA_PERMISSIONS);
  });

  it("does not come with being the project's assigned system PROJECTADMIN", async () => {
    const r = await resolve({
      access: "PROJECTADMIN",
      assigned: true,
      projectDefaultAccessType: "GLOBAL_ROLE",
      globalRole: closerRole() as never,
    });
    expect(r.isProjectAdmin).toBe(true);
    expect(areaPermissionsFrom(r, AREA)).toEqual(NO_AREA_PERMISSIONS);
  });

  it("an assigned system PROJECTADMIN holds it when their role there grants it", async () => {
    const r = await resolve({
      access: "PROJECTADMIN",
      assigned: true,
      userPerm: { accessType: "SPECIFIC_ROLE", role: accessManagerRole() },
    });
    expect(areaPermissionsFrom(r, AREA).canAddEdit).toBe(true);
  });

  it("is removed by the user's own NO_ACCESS row", async () => {
    const r = await resolve({
      globalRole: accessManagerRole() as never,
      projectDefaultAccessType: "GLOBAL_ROLE",
      userPerm: { accessType: "NO_ACCESS" },
    });
    expect(areaPermissionsFrom(r, AREA)).toEqual(NO_AREA_PERMISSIONS);
  });

  it("is granted when any of several group grants carries it, as the policy does", async () => {
    const r = await resolve({
      groupIds: [1, 2],
      groupPerms: [
        { accessType: "SPECIFIC_ROLE", role: closerRole() },
        { accessType: "SPECIFIC_ROLE", role: accessManagerRole() },
      ],
    });
    expect(r.effectiveRole?.name).toBe("Tester");
    expect(areaPermissionsFrom(r, AREA).canAddEdit).toBe(true);
  });

  it("is not granted by a soft-deleted role", async () => {
    const r = await resolve({
      userPerm: {
        accessType: "SPECIFIC_ROLE",
        role: { ...accessManagerRole(), isDeleted: true },
      },
    });
    expect(areaPermissionsFrom(r, AREA)).toEqual(NO_AREA_PERMISSIONS);
  });

  it("is not granted on a soft-deleted project", async () => {
    const r = await resolve({
      projectDeleted: true,
      userPerm: { accessType: "SPECIFIC_ROLE", role: accessManagerRole() },
    });
    expect(areaPermissionsFrom(r, AREA)).toEqual(NO_AREA_PERMISSIONS);
  });

  it("canViewProjectAccess admits project admins and access managers, nobody else", async () => {
    expect(
      await canView({
        userPerm: { accessType: "SPECIFIC_ROLE", role: accessManagerRole() },
      })
    ).toBe(true);
    expect(
      await canView({
        userPerm: { accessType: "SPECIFIC_ROLE", role: settingsAdminRole() },
      })
    ).toBe(true);
    expect(
      await canView({
        userPerm: { accessType: "SPECIFIC_ROLE", role: closerRole() },
      })
    ).toBe(false);
  });
});

describe("resolveEligibleRoleIds", () => {
  it("returns the roles carrying the permission on the area", async () => {
    const db = {
      rolePermission: {
        findMany: vi.fn().mockResolvedValue([{ roleId: 1 }, { roleId: 4 }]),
      },
    };
    await expect(
      resolveEligibleRoleIds("TestRuns" as never, "canClose", db as never)
    ).resolves.toEqual(new Set([1, 4]));
    expect(db.rolePermission.findMany).toHaveBeenCalledWith({
      where: { area: "TestRuns", canClose: true },
      select: { roleId: true },
    });
  });
});
