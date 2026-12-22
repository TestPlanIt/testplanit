// End-to-end validation of the ProjectAccessControl role permission against
// real SQL: who may change a project's users and groups.
//
// Only a system ADMIN, or a user whose effective role in THAT project carries
// ProjectAccessControl canAddEdit, writes ProjectAssignment,
// UserProjectPermission and GroupProjectPermission rows. Creating the project,
// being its assigned system PROJECTADMIN, or holding Settings canAddEdit there
// does not. The permission never reaches the project's default access, roles,
// or a user's system access.
//
// Seeded projects with permissive defaults are temporarily flipped to
// NO_ACCESS (and restored in afterAll) so the user-directory assertions hold
// on any database state; run this file on the scratch DB, never a live one:
//   cd testplanit && RUN_DB_INTEGRATION=1 pnpm test project-access-control --run

import { ORMError, ORMErrorReason } from "@zenstackhq/orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as authContext from "~/lib/authContext";
import { createRawDbClient } from "~/lib/rawDbClient";
import {
  areaPermissionsFrom,
  canViewProjectAccess,
  resolveEffectiveProjectAccess,
} from "~/lib/services/areaPermission";
import { getProjectAccessRoster } from "~/lib/services/projectAccessRoster";
import { getAuthDb } from "~/lib/zenstack";
import type { ProjectAccessType } from "~/zenstack/models";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const raw = createRawDbClient();
const TAG = `pac-${Date.now()}`;

type AuthUser = Awaited<ReturnType<typeof fetchAuthUser>>;

async function fetchAuthUser(userId: string) {
  return raw.user.findUniqueOrThrow({
    where: { id: userId },
    include: { role: { include: { rolePermissions: true } } },
  });
}

interface Fixture {
  projectA: number;
  projectB: number;
  managerRoleId: number;
  settingsRoleId: number;
  plainRoleId: number;
  targetGroupId: number;
  inheritGroupId: number;
  /** ProjectAccessControl on A through their own row; a plain role on B. */
  manager: AuthUser;
  /** ProjectAccessControl on A through a group grant. */
  groupManager: AuthUser;
  /** Settings canAddEdit on A: a project admin without the permission. */
  settingsAdmin: AuthUser;
  /** Created A; holds a plain role there. */
  creator: AuthUser;
  /** System PROJECTADMIN assigned to A. */
  systemProjectAdmin: AuthUser;
  /** A plain role on A. */
  plain: AuthUser;
  /** In the managing group, but their own row on A says NO_ACCESS. */
  deniedManager: AuthUser;
  admin: AuthUser;
  /** No grants anywhere: someone to add. */
  outsider: AuthUser;
  /** On A through a group grant and through their own row. */
  inheritor: AuthUser;
  inactive: AuthUser;
  /** Global role carries the permission; no rows anywhere. */
  globalManager: AuthUser;
  /** In a plain group (lower id) and in the managing group, both on A. */
  twoGroups: AuthUser;
  /** Own row on A names a soft-deleted role that carries the permission. */
  deletedRoleHolder: AuthUser;
  /** System PROJECTADMIN holding the permission on A, not assigned to it. */
  holderProjectAdmin: AuthUser;
  /** System PROJECTADMIN with no rows anywhere. */
  otherProjectAdmin: AuthUser;
  /** Global role carries Settings canAddEdit; no rows anywhere. */
  adminGlobal: AuthUser;
  testerRoleId: number;
  managingGroupId: number;
  adminGlobalGroupId: number;
}

let fixture: Fixture | null = null;
let neutralized: { id: number; defaultAccessType: ProjectAccessType }[] = [];

const PERMISSION_OFF = {
  canAddEdit: false,
  canDelete: false,
  canClose: false,
};

async function setupFixture(): Promise<Fixture> {
  neutralized = await raw.projects.findMany({
    where: { defaultAccessType: { not: "NO_ACCESS" } },
    select: { id: true, defaultAccessType: true },
  });
  if (neutralized.length > 0) {
    await raw.projects.updateMany({
      where: { id: { in: neutralized.map((p) => p.id) } },
      data: { defaultAccessType: "NO_ACCESS" },
    });
  }

  const mkRole = async (
    label: string,
    areas: Array<"ProjectAccessControl" | "Settings">
  ) =>
    raw.roles.create({
      data: {
        name: `${TAG}-${label}`,
        rolePermissions: {
          create: areas.map((area) => ({
            area,
            ...PERMISSION_OFF,
            canAddEdit: true,
          })),
        },
      },
    });
  const managerRole = await mkRole("manager", ["ProjectAccessControl"]);
  const settingsRole = await mkRole("settings", ["Settings"]);
  const plainRole = await mkRole("plain", []);
  const testerRole = await mkRole("tester", []);
  const deletedRole = await mkRole("deleted", ["ProjectAccessControl"]);
  await raw.roles.update({
    where: { id: deletedRole.id },
    data: { isDeleted: true },
  });

  const mkUser = (
    label: string,
    access: "USER" | "ADMIN" | "PROJECTADMIN" = "USER",
    isActive = true,
    roleId = plainRole.id
  ) =>
    raw.user.create({
      data: {
        email: `${TAG}-${label}@example.test`,
        name: `${TAG} ${label}`,
        access,
        isActive,
        roleId,
      },
    });

  const manager = await mkUser("manager");
  const groupManager = await mkUser("groupManager");
  const settingsAdmin = await mkUser("settingsAdmin");
  const creator = await mkUser("creator");
  const systemProjectAdmin = await mkUser("systemPA", "PROJECTADMIN");
  const plain = await mkUser("plain");
  const deniedManager = await mkUser("deniedManager");
  const admin = await mkUser("admin", "ADMIN");
  const outsider = await mkUser("outsider");
  const inheritor = await mkUser("inheritor");
  const inactive = await mkUser("inactive", "USER", false);
  const globalManager = await mkUser(
    "globalManager",
    "USER",
    true,
    managerRole.id
  );
  const twoGroups = await mkUser("twoGroups");
  const holderProjectAdmin = await mkUser("holderPA", "PROJECTADMIN");
  const otherProjectAdmin = await mkUser("otherPA", "PROJECTADMIN");
  const adminGlobal = await mkUser(
    "adminGlobal",
    "USER",
    true,
    settingsRole.id
  );
  const deletedRoleHolder = await mkUser("deletedRoleHolder");

  const projectA = await raw.projects.create({
    data: {
      name: `${TAG}-project-A`,
      createdBy: creator.id,
      defaultAccessType: "NO_ACCESS",
    },
  });
  const projectB = await raw.projects.create({
    data: {
      name: `${TAG}-project-B`,
      createdBy: admin.id,
      defaultAccessType: "NO_ACCESS",
    },
  });

  await raw.userProjectPermission.createMany({
    data: [
      {
        userId: manager.id,
        projectId: projectA.id,
        accessType: "SPECIFIC_ROLE",
        roleId: managerRole.id,
      },
      {
        userId: manager.id,
        projectId: projectB.id,
        accessType: "SPECIFIC_ROLE",
        roleId: plainRole.id,
      },
      {
        userId: settingsAdmin.id,
        projectId: projectA.id,
        accessType: "SPECIFIC_ROLE",
        roleId: settingsRole.id,
      },
      {
        userId: creator.id,
        projectId: projectA.id,
        accessType: "SPECIFIC_ROLE",
        roleId: plainRole.id,
      },
      {
        userId: plain.id,
        projectId: projectA.id,
        accessType: "SPECIFIC_ROLE",
        roleId: plainRole.id,
      },
      {
        userId: deniedManager.id,
        projectId: projectA.id,
        accessType: "NO_ACCESS",
      },
      {
        userId: inheritor.id,
        projectId: projectA.id,
        accessType: "SPECIFIC_ROLE",
        roleId: testerRole.id,
      },
    ],
  });
  await raw.projectAssignment.createMany({
    data: [
      { userId: systemProjectAdmin.id, projectId: projectA.id },
      { userId: inheritor.id, projectId: projectA.id },
    ],
  });

  // Created first, so its grant is the one a resolver that takes the first
  // SPECIFIC_ROLE group grant would pick for `twoGroups`.
  const plainGroup = await raw.groups.create({
    data: {
      name: `${TAG}-plain-group`,
      assignedUsers: { create: [{ userId: twoGroups.id }] },
    },
  });
  await raw.groupProjectPermission.create({
    data: {
      groupId: plainGroup.id,
      projectId: projectA.id,
      accessType: "SPECIFIC_ROLE",
      roleId: plainRole.id,
    },
  });
  await raw.userProjectPermission.create({
    data: {
      userId: holderProjectAdmin.id,
      projectId: projectA.id,
      accessType: "SPECIFIC_ROLE",
      roleId: managerRole.id,
    },
  });
  const adminGlobalGroup = await raw.groups.create({
    data: {
      name: `${TAG}-admin-global-group`,
      assignedUsers: { create: [{ userId: adminGlobal.id }] },
    },
  });
  await raw.userProjectPermission.create({
    data: {
      userId: deletedRoleHolder.id,
      projectId: projectA.id,
      accessType: "SPECIFIC_ROLE",
      roleId: deletedRole.id,
    },
  });
  const managingGroup = await raw.groups.create({
    data: {
      name: `${TAG}-managing-group`,
      assignedUsers: {
        create: [
          { userId: groupManager.id },
          { userId: deniedManager.id },
          { userId: twoGroups.id },
        ],
      },
    },
  });
  await raw.groupProjectPermission.create({
    data: {
      groupId: managingGroup.id,
      projectId: projectA.id,
      accessType: "SPECIFIC_ROLE",
      roleId: managerRole.id,
    },
  });
  const inheritGroup = await raw.groups.create({
    data: {
      name: `${TAG}-inherit-group`,
      assignedUsers: { create: [{ userId: inheritor.id }] },
    },
  });
  await raw.groupProjectPermission.create({
    data: {
      groupId: inheritGroup.id,
      projectId: projectA.id,
      accessType: "SPECIFIC_ROLE",
      roleId: plainRole.id,
    },
  });
  const targetGroup = await raw.groups.create({
    data: {
      name: `${TAG}-target-group`,
      assignedUsers: { create: [{ userId: outsider.id }] },
    },
  });

  const load = (u: { id: string }) => fetchAuthUser(u.id);
  return {
    projectA: projectA.id,
    projectB: projectB.id,
    managerRoleId: managerRole.id,
    settingsRoleId: settingsRole.id,
    plainRoleId: plainRole.id,
    targetGroupId: targetGroup.id,
    inheritGroupId: inheritGroup.id,
    manager: await load(manager),
    groupManager: await load(groupManager),
    settingsAdmin: await load(settingsAdmin),
    creator: await load(creator),
    systemProjectAdmin: await load(systemProjectAdmin),
    plain: await load(plain),
    deniedManager: await load(deniedManager),
    admin: await load(admin),
    outsider: await load(outsider),
    inheritor: await load(inheritor),
    inactive: await load(inactive),
    globalManager: await load(globalManager),
    twoGroups: await load(twoGroups),
    deletedRoleHolder: await load(deletedRoleHolder),
    holderProjectAdmin: await load(holderProjectAdmin),
    otherProjectAdmin: await load(otherProjectAdmin),
    adminGlobal: await load(adminGlobal),
    testerRoleId: testerRole.id,
    managingGroupId: managingGroup.id,
    adminGlobalGroupId: adminGlobalGroup.id,
  };
}

async function cleanupFixture(): Promise<void> {
  const safe = async (op: () => Promise<unknown>) => {
    try {
      await op();
    } catch {
      /* best-effort */
    }
  };
  const inTagProject = { project: { name: { startsWith: TAG } } };
  await safe(() =>
    raw.userProjectPermission.deleteMany({ where: inTagProject })
  );
  await safe(() => raw.projectAssignment.deleteMany({ where: inTagProject }));
  await safe(() =>
    raw.groupProjectPermission.deleteMany({ where: inTagProject })
  );
  await safe(() =>
    raw.groupAssignment.deleteMany({
      where: { group: { name: { startsWith: TAG } } },
    })
  );
  await safe(() =>
    raw.groups.updateMany({
      where: { name: { startsWith: TAG } },
      data: { isDeleted: true },
    })
  );
  await safe(() =>
    raw.projects.updateMany({
      where: { name: { startsWith: TAG } },
      data: { isDeleted: true },
    })
  );
  await safe(() =>
    raw.user.updateMany({
      where: { email: { startsWith: TAG } },
      data: { isDeleted: true, isActive: false },
    })
  );
  await safe(() =>
    raw.roles.updateMany({
      where: { name: { startsWith: TAG } },
      data: { isDeleted: true },
    })
  );
  const byType = new Map<ProjectAccessType, number[]>();
  for (const p of neutralized) {
    const ids = byType.get(p.defaultAccessType) ?? [];
    ids.push(p.id);
    byType.set(p.defaultAccessType, ids);
  }
  for (const [defaultAccessType, ids] of byType) {
    await safe(() =>
      raw.projects.updateMany({
        where: { id: { in: ids } },
        data: { defaultAccessType },
      })
    );
  }
}

beforeAll(async () => {
  if (!RUN_INTEGRATION || !HAS_DB_URL) return;
  fixture = await setupFixture();
}, 60_000);

afterAll(async () => {
  if (!RUN_INTEGRATION || !HAS_DB_URL) return;
  await cleanupFixture();
  await raw.$disconnect();
}, 60_000);

/** Runs a write the policy may refuse; refusal is not a failure here. */
async function attempt(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (error) {
    if (
      error instanceof ORMError &&
      (error.reason === ORMErrorReason.REJECTED_BY_POLICY ||
        error.reason === ORMErrorReason.NOT_FOUND)
    ) {
      return;
    }
    throw error;
  }
}

const userGrant = (userId: string, projectId: number) =>
  raw.userProjectPermission.findUnique({
    where: { userId_projectId: { userId, projectId } },
  });
const groupGrant = (groupId: number, projectId: number) =>
  raw.groupProjectPermission.findUnique({
    where: { groupId_projectId: { groupId, projectId } },
  });
const assignment = (userId: string, projectId: number) =>
  raw.projectAssignment.findUnique({
    where: { userId_projectId: { userId, projectId } },
  });

/** Removes whatever a test left on the outsider and the target group. */
async function resetTargets(f: Fixture, extraProjectId?: number) {
  const projectId = {
    in: [
      f.projectA,
      f.projectB,
      ...(extraProjectId === undefined ? [] : [extraProjectId]),
    ],
  };
  await raw.userProjectPermission.deleteMany({
    where: { userId: f.outsider.id, projectId },
  });
  await raw.projectAssignment.deleteMany({
    where: { userId: f.outsider.id, projectId },
  });
  await raw.groupProjectPermission.deleteMany({
    where: { groupId: f.targetGroupId, projectId },
  });
}

/** Every write the permission covers, tried by `actor` on `projectId`. */
async function tryEveryWrite(actor: AuthUser, projectId: number, f: Fixture) {
  await resetTargets(f, projectId);
  const db = await getAuthDb(actor);
  const userKey = { userId: f.outsider.id, projectId };
  const groupKey = { groupId: f.targetGroupId, projectId };

  await attempt(() => db.projectAssignment.create({ data: userKey }));
  const addedMember = (await assignment(f.outsider.id, projectId)) !== null;

  await attempt(() =>
    db.userProjectPermission.create({
      data: { ...userKey, accessType: "SPECIFIC_ROLE", roleId: f.plainRoleId },
    })
  );
  const grantedUser = (await userGrant(f.outsider.id, projectId)) !== null;

  await attempt(() =>
    db.groupProjectPermission.create({
      data: { ...groupKey, accessType: "SPECIFIC_ROLE", roleId: f.plainRoleId },
    })
  );
  const grantedGroup = (await groupGrant(f.targetGroupId, projectId)) !== null;

  // Rows for the update and delete attempts to act on, whoever made them.
  await resetTargets(f, projectId);
  await raw.projectAssignment.create({ data: userKey });
  await raw.userProjectPermission.create({
    data: { ...userKey, accessType: "SPECIFIC_ROLE", roleId: f.plainRoleId },
  });
  await raw.groupProjectPermission.create({
    data: { ...groupKey, accessType: "SPECIFIC_ROLE", roleId: f.plainRoleId },
  });

  await attempt(() =>
    db.userProjectPermission.update({
      where: { userId_projectId: userKey },
      data: { accessType: "GLOBAL_ROLE", roleId: null },
    })
  );
  const changedUser =
    (await userGrant(f.outsider.id, projectId))?.accessType === "GLOBAL_ROLE";

  await attempt(() =>
    db.groupProjectPermission.update({
      where: { groupId_projectId: groupKey },
      data: { accessType: "GLOBAL_ROLE", roleId: null },
    })
  );
  const changedGroup =
    (await groupGrant(f.targetGroupId, projectId))?.accessType ===
    "GLOBAL_ROLE";

  await attempt(() =>
    db.userProjectPermission.deleteMany({ where: { OR: [userKey] } })
  );
  const removedUserGrant = (await userGrant(f.outsider.id, projectId)) === null;

  await attempt(() =>
    db.groupProjectPermission.deleteMany({ where: { OR: [groupKey] } })
  );
  const removedGroupGrant =
    (await groupGrant(f.targetGroupId, projectId)) === null;

  await attempt(() =>
    db.projectAssignment.deleteMany({ where: { OR: [userKey] } })
  );
  const removedMember = (await assignment(f.outsider.id, projectId)) === null;

  await resetTargets(f, projectId);
  return {
    addedMember,
    grantedUser,
    grantedGroup,
    changedUser,
    changedGroup,
    removedUserGrant,
    removedGroupGrant,
    removedMember,
  };
}

const EVERYTHING = {
  addedMember: true,
  grantedUser: true,
  grantedGroup: true,
  changedUser: true,
  changedGroup: true,
  removedUserGrant: true,
  removedGroupGrant: true,
  removedMember: true,
};
const NOTHING = {
  addedMember: false,
  grantedUser: false,
  grantedGroup: false,
  changedUser: false,
  changedGroup: false,
  removedUserGrant: false,
  removedGroupGrant: false,
  removedMember: false,
};

describeIntegration("ProjectAccessControl permission (live DB)", () => {
  describe("who may change a project's access", () => {
    it("a user whose own row carries the permission does everything in that project", async () => {
      const f = fixture!;
      expect(await tryEveryWrite(f.manager, f.projectA, f)).toEqual(EVERYTHING);
    });

    it("the same user does nothing in a project where their role lacks it", async () => {
      const f = fixture!;
      expect(await tryEveryWrite(f.manager, f.projectB, f)).toEqual(NOTHING);
    });

    it("a group grant carrying the permission works the same way", async () => {
      const f = fixture!;
      expect(await tryEveryWrite(f.groupManager, f.projectA, f)).toEqual(
        EVERYTHING
      );
    });

    it("a system ADMIN does everything", async () => {
      const f = fixture!;
      expect(await tryEveryWrite(f.admin, f.projectA, f)).toEqual(EVERYTHING);
    });

    it("a project admin through Settings canAddEdit does nothing", async () => {
      const f = fixture!;
      expect(await tryEveryWrite(f.settingsAdmin, f.projectA, f)).toEqual(
        NOTHING
      );
    });

    it("the project's creator does nothing", async () => {
      const f = fixture!;
      expect(await tryEveryWrite(f.creator, f.projectA, f)).toEqual(NOTHING);
    });

    it("the project's assigned system PROJECTADMIN does nothing", async () => {
      const f = fixture!;
      expect(await tryEveryWrite(f.systemProjectAdmin, f.projectA, f)).toEqual(
        NOTHING
      );
    });

    it("a member with a plain role does nothing", async () => {
      const f = fixture!;
      expect(await tryEveryWrite(f.plain, f.projectA, f)).toEqual(NOTHING);
    });

    it("the user's own NO_ACCESS row outranks a group grant that carries the permission", async () => {
      const f = fixture!;
      expect(await tryEveryWrite(f.deniedManager, f.projectA, f)).toEqual(
        NOTHING
      );
    });
  });

  describe("what the permission does not reach", () => {
    it("a grant cannot be moved to another project", async () => {
      const f = fixture!;
      await resetTargets(f);
      await raw.userProjectPermission.create({
        data: {
          userId: f.outsider.id,
          projectId: f.projectA,
          accessType: "GLOBAL_ROLE",
        },
      });
      const db = await getAuthDb(f.manager);
      await attempt(() =>
        db.userProjectPermission.update({
          where: {
            userId_projectId: { userId: f.outsider.id, projectId: f.projectA },
          },
          data: { projectId: f.projectB },
        })
      );
      expect(await userGrant(f.outsider.id, f.projectB)).toBeNull();
      expect(await userGrant(f.outsider.id, f.projectA)).not.toBeNull();
      await resetTargets(f);
    });

    it("the project's default access stays out of reach", async () => {
      const f = fixture!;
      const db = await getAuthDb(f.manager);
      await attempt(() =>
        db.projects.update({
          where: { id: f.projectA },
          data: { defaultAccessType: "GLOBAL_ROLE" },
        })
      );
      const project = await raw.projects.findUniqueOrThrow({
        where: { id: f.projectA },
        select: { defaultAccessType: true },
      });
      expect(project.defaultAccessType).toBe("NO_ACCESS");
    });

    it("a user's system access and global role stay out of reach", async () => {
      const f = fixture!;
      const db = await getAuthDb(f.manager);
      await attempt(() =>
        db.user.update({
          where: { id: f.outsider.id },
          data: { access: "ADMIN" },
        })
      );
      await attempt(() =>
        db.user.update({
          where: { id: f.outsider.id },
          data: { roleId: f.managerRoleId },
        })
      );
      const user = await raw.user.findUniqueOrThrow({
        where: { id: f.outsider.id },
        select: { access: true, roleId: true },
      });
      expect(user).toEqual({ access: "USER", roleId: f.plainRoleId });
    });

    it("roles and their permissions stay out of reach", async () => {
      const f = fixture!;
      const db = await getAuthDb(f.manager);
      await attempt(() =>
        db.rolePermission.create({
          data: {
            roleId: f.plainRoleId,
            area: "ProjectAccessControl",
            ...PERMISSION_OFF,
            canAddEdit: true,
          },
        })
      );
      await attempt(() =>
        db.roles.update({
          where: { id: f.plainRoleId },
          data: { name: `${TAG}-renamed` },
        })
      );
      expect(
        await raw.rolePermission.count({ where: { roleId: f.plainRoleId } })
      ).toBe(0);
      expect(
        (await raw.roles.findUniqueOrThrow({ where: { id: f.plainRoleId } }))
          .name
      ).toBe(`${TAG}-plain`);
    });

    it("changing a group's grant leaves the group's members alone", async () => {
      const f = fixture!;
      const membersBefore = await raw.groupAssignment.count({
        where: { groupId: f.targetGroupId },
      });
      const db = await getAuthDb(f.manager);
      await db.groupProjectPermission.create({
        data: {
          groupId: f.targetGroupId,
          projectId: f.projectA,
          accessType: "GLOBAL_ROLE",
        },
      });
      await db.groupProjectPermission.deleteMany({
        where: { groupId: f.targetGroupId, projectId: f.projectA },
      });
      await attempt(() =>
        db.groupAssignment.deleteMany({ where: { groupId: f.targetGroupId } })
      );
      expect(
        await raw.groupAssignment.count({ where: { groupId: f.targetGroupId } })
      ).toBe(membersBefore);
    });
  });

  describe("reading", () => {
    it("project admins still read the project's grants", async () => {
      const f = fixture!;
      for (const reader of [f.settingsAdmin, f.creator, f.systemProjectAdmin]) {
        const db = await getAuthDb(reader);
        const rows = await db.userProjectPermission.findMany({
          where: { projectId: f.projectA },
        });
        expect(rows.map((r) => r.userId)).toContain(f.manager.id);
      }
    });

    it("an access manager reads every active user; others read only collaborators", async () => {
      const f = fixture!;
      const visibleTo = async (viewer: AuthUser) => {
        const db = await getAuthDb(viewer);
        const rows = await db.user.findMany({
          where: { id: { in: [f.outsider.id, f.inactive.id] } },
          select: { id: true },
        });
        return rows.map((r) => r.id);
      };
      expect(await visibleTo(f.manager)).toEqual([f.outsider.id]);
      expect(await visibleTo(f.groupManager)).toEqual([f.outsider.id]);
      expect(await visibleTo(f.settingsAdmin)).toEqual([]);
      expect(await visibleTo(f.plain)).toEqual([]);
    });
  });

  describe("what a holder may hand out", () => {
    const grant = (
      userId: string,
      projectId: number,
      roleId: number | null,
      accessType: ProjectAccessType = "SPECIFIC_ROLE"
    ) => ({ userId, projectId, accessType, roleId });

    it("not a role that carries project administration or access control, to anyone", async () => {
      const f = fixture!;
      await resetTargets(f);
      const db = await getAuthDb(f.manager);
      for (const roleId of [f.managerRoleId, f.settingsRoleId]) {
        await attempt(() =>
          db.userProjectPermission.create({
            data: grant(f.outsider.id, f.projectA, roleId),
          })
        );
        expect(await userGrant(f.outsider.id, f.projectA)).toBeNull();

        await attempt(() =>
          db.groupProjectPermission.create({
            data: {
              groupId: f.targetGroupId,
              projectId: f.projectA,
              accessType: "SPECIFIC_ROLE",
              roleId,
            },
          })
        );
        expect(await groupGrant(f.targetGroupId, f.projectA)).toBeNull();
      }

      // Nor by changing a plain grant into one.
      await db.userProjectPermission.create({
        data: grant(f.outsider.id, f.projectA, f.plainRoleId),
      });
      await db.groupProjectPermission.create({
        data: {
          groupId: f.targetGroupId,
          projectId: f.projectA,
          accessType: "SPECIFIC_ROLE",
          roleId: f.plainRoleId,
        },
      });
      for (const roleId of [f.managerRoleId, f.settingsRoleId]) {
        await attempt(() =>
          db.userProjectPermission.update({
            where: {
              userId_projectId: {
                userId: f.outsider.id,
                projectId: f.projectA,
              },
            },
            data: { roleId },
          })
        );
        await attempt(() =>
          db.groupProjectPermission.update({
            where: {
              groupId_projectId: {
                groupId: f.targetGroupId,
                projectId: f.projectA,
              },
            },
            data: { roleId },
          })
        );
      }
      expect((await userGrant(f.outsider.id, f.projectA))?.roleId).toBe(
        f.plainRoleId
      );
      expect((await groupGrant(f.targetGroupId, f.projectA))?.roleId).toBe(
        f.plainRoleId
      );
      await resetTargets(f);
    });

    it("not to themselves: a holder cannot become project admin or change their own grant", async () => {
      const f = fixture!;
      const where = {
        userId_projectId: { userId: f.manager.id, projectId: f.projectA },
      };
      const db = await getAuthDb(f.manager);
      await attempt(() =>
        db.userProjectPermission.update({
          where,
          data: { roleId: f.settingsRoleId },
        })
      );
      await attempt(() =>
        db.userProjectPermission.update({
          where,
          data: { accessType: "GLOBAL_ROLE", roleId: null },
        })
      );
      expect(await userGrant(f.manager.id, f.projectA)).toMatchObject({
        accessType: "SPECIFIC_ROLE",
        roleId: f.managerRoleId,
      });

      // A holder through a group has no row of their own; the one they may
      // write cannot carry the permission, so a revoked holder cannot use a
      // stale session to put it back.
      const viaGroup = await getAuthDb(f.groupManager);
      await attempt(() =>
        viaGroup.userProjectPermission.create({
          data: grant(f.groupManager.id, f.projectA, f.managerRoleId),
        })
      );
      expect(await userGrant(f.groupManager.id, f.projectA)).toBeNull();
    });

    it("nor may they change or remove a grant that carries one of them", async () => {
      const f = fixture!;
      const db = await getAuthDb(f.manager);
      const adminRow = {
        userId: f.settingsAdmin.id,
        projectId: f.projectA,
      };
      await attempt(() =>
        db.userProjectPermission.update({
          where: { userId_projectId: adminRow },
          data: { accessType: "NO_ACCESS", roleId: null },
        })
      );
      await attempt(() =>
        db.userProjectPermission.deleteMany({ where: adminRow })
      );
      expect(await userGrant(f.settingsAdmin.id, f.projectA)).toMatchObject({
        accessType: "SPECIFIC_ROLE",
        roleId: f.settingsRoleId,
      });

      const managingGrant = {
        groupId: f.managingGroupId,
        projectId: f.projectA,
      };
      await attempt(() =>
        db.groupProjectPermission.update({
          where: { groupId_projectId: managingGrant },
          data: { roleId: f.plainRoleId },
        })
      );
      await attempt(() =>
        db.groupProjectPermission.deleteMany({ where: managingGrant })
      );
      expect(await groupGrant(f.managingGroupId, f.projectA)).toMatchObject({
        roleId: f.managerRoleId,
      });
    });

    it("the user's own global role counts: not when it carries one of them", async () => {
      const f = fixture!;
      await resetTargets(f);
      const db = await getAuthDb(f.manager);

      await attempt(() =>
        db.userProjectPermission.create({
          data: grant(f.adminGlobal.id, f.projectA, null, "GLOBAL_ROLE"),
        })
      );
      expect(await userGrant(f.adminGlobal.id, f.projectA)).toBeNull();
      await attempt(() =>
        db.groupProjectPermission.create({
          data: {
            groupId: f.adminGlobalGroupId,
            projectId: f.projectA,
            accessType: "GLOBAL_ROLE",
          },
        })
      );
      expect(await groupGrant(f.adminGlobalGroupId, f.projectA)).toBeNull();

      // A plain global role is theirs to give.
      await db.userProjectPermission.create({
        data: grant(f.outsider.id, f.projectA, null, "GLOBAL_ROLE"),
      });
      expect(await userGrant(f.outsider.id, f.projectA)).not.toBeNull();
      // A specific plain role for the same user is too.
      await db.userProjectPermission.create({
        data: grant(f.adminGlobal.id, f.projectA, f.plainRoleId),
      });
      expect(await userGrant(f.adminGlobal.id, f.projectA)).not.toBeNull();
      await raw.userProjectPermission.deleteMany({
        where: { userId: f.adminGlobal.id, projectId: f.projectA },
      });
      await resetTargets(f);
    });

    it("membership of a system PROJECTADMIN is a system admin's: a holder cannot assign themselves into project admin", async () => {
      const f = fixture!;
      const self = await getAuthDb(f.holderProjectAdmin);
      await attempt(() =>
        self.projectAssignment.create({
          data: { userId: f.holderProjectAdmin.id, projectId: f.projectA },
        })
      );
      expect(await assignment(f.holderProjectAdmin.id, f.projectA)).toBeNull();
      await attempt(() =>
        self.projects.update({
          where: { id: f.projectA },
          data: { note: "taken over" },
        })
      );
      expect(
        (await raw.projects.findUniqueOrThrow({ where: { id: f.projectA } }))
          .note
      ).not.toBe("taken over");

      const db = await getAuthDb(f.manager);
      await attempt(() =>
        db.projectAssignment.create({
          data: { userId: f.otherProjectAdmin.id, projectId: f.projectA },
        })
      );
      expect(await assignment(f.otherProjectAdmin.id, f.projectA)).toBeNull();
      await attempt(() =>
        db.projectAssignment.deleteMany({
          where: { userId: f.systemProjectAdmin.id, projectId: f.projectA },
        })
      );
      expect(
        await assignment(f.systemProjectAdmin.id, f.projectA)
      ).not.toBeNull();
    });

    it("a system ADMIN hands out all of it", async () => {
      const f = fixture!;
      await resetTargets(f);
      const db = await getAuthDb(f.admin);
      await db.userProjectPermission.create({
        data: grant(f.outsider.id, f.projectA, f.settingsRoleId),
      });
      await db.userProjectPermission.update({
        where: {
          userId_projectId: { userId: f.outsider.id, projectId: f.projectA },
        },
        data: { roleId: f.managerRoleId },
      });
      expect((await userGrant(f.outsider.id, f.projectA))?.roleId).toBe(
        f.managerRoleId
      );
      await db.projectAssignment.create({
        data: { userId: f.otherProjectAdmin.id, projectId: f.projectA },
      });
      await db.projectAssignment.deleteMany({
        where: { userId: f.otherProjectAdmin.id, projectId: f.projectA },
      });
      expect(await assignment(f.otherProjectAdmin.id, f.projectA)).toBeNull();
      await resetTargets(f);
    });
  });

  describe("the project's default access is a system admin's", () => {
    it("no project admin changes it, so none can route the permission to themselves through it", async () => {
      const f = fixture!;
      const before = await raw.projects.findUniqueOrThrow({
        where: { id: f.projectA },
        select: { defaultAccessType: true, defaultRoleId: true },
      });
      for (const actor of [
        f.creator,
        f.settingsAdmin,
        f.systemProjectAdmin,
        f.manager,
      ]) {
        const db = await getAuthDb(actor);
        await attempt(() =>
          db.projects.update({
            where: { id: f.projectA },
            data: {
              defaultAccessType: "SPECIFIC_ROLE",
              defaultRoleId: f.managerRoleId,
            },
          })
        );
        await attempt(() =>
          db.projects.update({
            where: { id: f.projectA },
            data: {
              defaultAccessType: "SPECIFIC_ROLE",
              defaultRole: { connect: { id: f.managerRoleId } },
            },
          })
        );
        await attempt(() =>
          db.projects.update({
            where: { id: f.projectA },
            data: { defaultAccessType: "GLOBAL_ROLE" },
          })
        );
        await attempt(() =>
          db.projects.updateMany({
            where: { id: f.projectA },
            data: { defaultRoleId: f.managerRoleId },
          })
        );
        expect(
          await raw.projects.findUniqueOrThrow({
            where: { id: f.projectA },
            select: { defaultAccessType: true, defaultRoleId: true },
          })
        ).toEqual(before);
      }
      // The chain the review ran: still no grant for the creator.
      expect(await tryEveryWrite(f.creator, f.projectA, f)).toEqual(NOTHING);
    });

    it("project admins keep their other settings", async () => {
      const f = fixture!;
      const db = await getAuthDb(f.settingsAdmin);
      await db.projects.update({
        where: { id: f.projectA },
        data: { note: `${TAG} note` },
      });
      expect(
        (await raw.projects.findUniqueOrThrow({ where: { id: f.projectA } }))
          .note
      ).toBe(`${TAG} note`);
    });

    it("a system ADMIN changes it", async () => {
      const f = fixture!;
      const db = await getAuthDb(f.admin);
      await db.projects.update({
        where: { id: f.projectA },
        data: {
          defaultAccessType: "SPECIFIC_ROLE",
          defaultRole: { connect: { id: f.plainRoleId } },
        },
      });
      expect(
        await raw.projects.findUniqueOrThrow({
          where: { id: f.projectA },
          select: { defaultAccessType: true, defaultRoleId: true },
        })
      ).toEqual({
        defaultAccessType: "SPECIFIC_ROLE",
        defaultRoleId: f.plainRoleId,
      });
      await raw.projects.update({
        where: { id: f.projectA },
        data: { defaultAccessType: "NO_ACCESS", defaultRoleId: null },
      });
    });
  });

  describe("gaps closed after the security review", () => {
    it("several group grants: the policy and the screens agree that any one of them grants it", async () => {
      const f = fixture!;
      expect(await tryEveryWrite(f.twoGroups, f.projectA, f)).toEqual(
        EVERYTHING
      );
      const resolution = await resolveEffectiveProjectAccess(
        f.twoGroups.id,
        f.projectA,
        raw
      );
      expect(
        areaPermissionsFrom(resolution, "ProjectAccessControl").canAddEdit
      ).toBe(true);
      expect(await canViewProjectAccess(f.twoGroups.id, f.projectA, raw)).toBe(
        true
      );
    });

    it("a soft-deleted role grants nothing", async () => {
      const f = fixture!;
      expect(await tryEveryWrite(f.deletedRoleHolder, f.projectA, f)).toEqual(
        NOTHING
      );
      const resolution = await resolveEffectiveProjectAccess(
        f.deletedRoleHolder.id,
        f.projectA,
        raw
      );
      expect(
        areaPermissionsFrom(resolution, "ProjectAccessControl").canAddEdit
      ).toBe(false);
    });

    it("a soft-deleted project, like the sentinel system project, is out of scope", async () => {
      const f = fixture!;
      // The global role decides through a GLOBAL_ROLE default, as it does on
      // the seeded `__system__` project.
      const project = await raw.projects.create({
        data: {
          name: `${TAG}-project-deleted`,
          createdBy: f.admin.id,
          defaultAccessType: "GLOBAL_ROLE",
        },
      });
      try {
        expect(await tryEveryWrite(f.globalManager, project.id, f)).toEqual(
          EVERYTHING
        );
        await raw.projects.update({
          where: { id: project.id },
          data: { isDeleted: true },
        });
        expect(await tryEveryWrite(f.globalManager, project.id, f)).toEqual(
          NOTHING
        );
        const resolution = await resolveEffectiveProjectAccess(
          f.globalManager.id,
          project.id,
          raw
        );
        expect(
          areaPermissionsFrom(resolution, "ProjectAccessControl").canAddEdit
        ).toBe(false);
        // No directory either. Shut the project's open default first, which
        // alone shows every user, and give them the permission by their own
        // row: on a deleted project it opens nothing, on a live one it does.
        await raw.projects.update({
          where: { id: project.id },
          data: { defaultAccessType: "NO_ACCESS" },
        });
        await raw.userProjectPermission.create({
          data: {
            userId: f.globalManager.id,
            projectId: project.id,
            accessType: "SPECIFIC_ROLE",
            roleId: f.managerRoleId,
          },
        });
        const seesOutsider = async () => {
          const db = await getAuthDb(f.globalManager);
          const rows = await db.user.findMany({
            where: { id: f.outsider.id },
            select: { id: true },
          });
          return rows.length === 1;
        };
        expect(await seesOutsider()).toBe(false);
        await raw.projects.update({
          where: { id: project.id },
          data: { isDeleted: false },
        });
        expect(await seesOutsider()).toBe(true);
      } finally {
        await raw.userProjectPermission.deleteMany({
          where: { projectId: project.id },
        });
        await raw.projectAssignment.deleteMany({
          where: { projectId: project.id },
        });
        await raw.groupProjectPermission.deleteMany({
          where: { projectId: project.id },
        });
        await raw.projects.update({
          where: { id: project.id },
          data: { isDeleted: true, defaultAccessType: "NO_ACCESS" },
        });
      }
    });

    it("only a system ADMIN adds an account that is inactive, deleted or without system access", async () => {
      const f = fixture!;
      const key = { userId: f.inactive.id, projectId: f.projectA };
      const manager = await getAuthDb(f.manager);
      await attempt(() => manager.projectAssignment.create({ data: key }));
      await attempt(() =>
        manager.userProjectPermission.create({
          data: { ...key, accessType: "GLOBAL_ROLE" },
        })
      );
      expect(await assignment(f.inactive.id, f.projectA)).toBeNull();
      expect(await userGrant(f.inactive.id, f.projectA)).toBeNull();

      const admin = await getAuthDb(f.admin);
      await admin.projectAssignment.create({ data: key });
      expect(await assignment(f.inactive.id, f.projectA)).not.toBeNull();
      await raw.projectAssignment.deleteMany({ where: key });
    });

    it("a grant that came from a SCIM mapping is the materializer's: a holder cannot make, mark, change or remove one", async () => {
      const f = fixture!;
      await resetTargets(f);
      const key = { groupId: f.targetGroupId, projectId: f.projectA };
      const where = { groupId_projectId: key };
      const db = await getAuthDb(f.manager);

      await attempt(() =>
        db.groupProjectPermission.create({
          data: { ...key, accessType: "GLOBAL_ROLE", derivedFromMapping: true },
        })
      );
      expect(await groupGrant(f.targetGroupId, f.projectA)).toBeNull();

      // A hand-made grant cannot be marked as the materializer's.
      await db.groupProjectPermission.create({
        data: { ...key, accessType: "GLOBAL_ROLE" },
      });
      await attempt(() =>
        db.groupProjectPermission.update({
          where,
          data: { derivedFromMapping: true },
        })
      );
      expect(
        (await groupGrant(f.targetGroupId, f.projectA))?.derivedFromMapping
      ).toBe(false);

      // One the materializer made is left alone.
      await raw.groupProjectPermission.update({
        where,
        data: { derivedFromMapping: true },
      });
      await attempt(() =>
        db.groupProjectPermission.update({
          where,
          data: { accessType: "SPECIFIC_ROLE", roleId: f.plainRoleId },
        })
      );
      await attempt(() => db.groupProjectPermission.deleteMany({ where: key }));
      expect(await groupGrant(f.targetGroupId, f.projectA)).toMatchObject({
        accessType: "GLOBAL_ROLE",
        derivedFromMapping: true,
      });

      const admin = await getAuthDb(f.admin);
      await admin.groupProjectPermission.deleteMany({ where: key });
      expect(await groupGrant(f.targetGroupId, f.projectA)).toBeNull();
    });

    it("a No Access row on a system ADMIN does not hide the project from them", async () => {
      const f = fixture!;
      const key = { userId: f.admin.id, projectId: f.projectA };
      const manager = await getAuthDb(f.manager);
      await manager.projectAssignment.create({ data: key });
      await manager.userProjectPermission.create({
        data: { ...key, accessType: "NO_ACCESS" },
      });
      try {
        const admin = await getAuthDb(f.admin);
        const visible = await admin.projects.findMany({
          where: { id: f.projectA },
          select: { id: true },
        });
        expect(visible).toEqual([{ id: f.projectA }]);
        // And they can still lift it.
        await admin.userProjectPermission.deleteMany({ where: key });
        expect(await userGrant(f.admin.id, f.projectA)).toBeNull();
      } finally {
        await raw.userProjectPermission.deleteMany({ where: key });
        await raw.projectAssignment.deleteMany({ where: key });
      }
    });
  });

  describe("a saved change drops the cached project scopes", () => {
    it("for each kind of write the scopes are computed from, nested ones included", async () => {
      const f = fixture!;
      await resetTargets(f);
      const drop = vi
        .spyOn(authContext, "invalidateAllAccessibleProjectIds")
        .mockResolvedValue(undefined);
      const dropsDuring = async (write: () => Promise<unknown>) => {
        drop.mockClear();
        await write();
        return drop.mock.calls.length;
      };
      try {
        const key = { userId: f.outsider.id, projectId: f.projectA };
        const manager = await getAuthDb(f.manager);
        const admin = await getAuthDb(f.admin);

        expect(
          await dropsDuring(() =>
            manager.projectAssignment.create({ data: key })
          )
        ).toBeGreaterThan(0);
        expect(
          await dropsDuring(() =>
            manager.userProjectPermission.create({
              data: { ...key, accessType: "GLOBAL_ROLE" },
            })
          )
        ).toBeGreaterThan(0);
        expect(
          await dropsDuring(() =>
            manager.userProjectPermission.deleteMany({ where: key })
          )
        ).toBeGreaterThan(0);
        // A group member added through the group: a nested write.
        expect(
          await dropsDuring(() =>
            admin.groups.update({
              where: { id: f.targetGroupId },
              data: { assignedUsers: { create: { userId: f.plain.id } } },
            })
          )
        ).toBeGreaterThan(0);
        expect(
          await dropsDuring(() =>
            admin.rolePermission.create({
              data: {
                roleId: f.testerRoleId,
                area: "Tags",
                ...PERMISSION_OFF,
              },
            })
          )
        ).toBeGreaterThan(0);
        expect(
          await dropsDuring(() =>
            admin.projects.update({
              where: { id: f.projectB },
              data: { defaultAccessType: "GLOBAL_ROLE" },
            })
          )
        ).toBeGreaterThan(0);
        // A project change the scopes do not depend on leaves them alone,
        // and so does a write that is refused.
        expect(
          await dropsDuring(() =>
            admin.projects.update({
              where: { id: f.projectB },
              data: { note: `${TAG} unrelated` },
            })
          )
        ).toBe(0);
        const plain = await getAuthDb(f.plain);
        expect(
          await dropsDuring(() =>
            attempt(() =>
              plain.userProjectPermission.create({
                data: {
                  userId: f.outsider.id,
                  projectId: f.projectA,
                  accessType: "GLOBAL_ROLE",
                },
              })
            )
          )
        ).toBe(0);
      } finally {
        drop.mockRestore();
        await raw.projects.update({
          where: { id: f.projectB },
          data: { defaultAccessType: "NO_ACCESS" },
        });
        await raw.groupAssignment.deleteMany({
          where: { groupId: f.targetGroupId, userId: f.plain.id },
        });
        await raw.rolePermission.deleteMany({
          where: { roleId: f.testerRoleId },
        });
        await resetTargets(f);
      }
    });
  });

  it("removing a user's own grant keeps the access a group gives them, and the roster says so", async () => {
    const f = fixture!;
    const entryFor = async () =>
      (await getProjectAccessRoster(f.projectA)).find(
        (e) => e.userId === f.inheritor.id
      );

    expect(await entryFor()).toMatchObject({
      effectiveRole: { id: f.testerRoleId },
      source: "USER_PERMISSION",
    });

    const db = await getAuthDb(f.manager);
    await db.userProjectPermission.deleteMany({
      where: { userId: f.inheritor.id, projectId: f.projectA },
    });
    await db.projectAssignment.deleteMany({
      where: { userId: f.inheritor.id, projectId: f.projectA },
    });

    expect(await userGrant(f.inheritor.id, f.projectA)).toBeNull();
    expect(await assignment(f.inheritor.id, f.projectA)).toBeNull();
    expect(await entryFor()).toMatchObject({
      effectiveRole: { id: f.plainRoleId },
      source: "GROUP_PERMISSION",
    });
    expect(
      await raw.groupAssignment.count({
        where: { groupId: f.inheritGroupId, userId: f.inheritor.id },
      })
    ).toBe(1);
  });
});
