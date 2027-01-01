// Live-DB check of who counts as a member of a project and as a holder of a
// role there. These two lists decide who is offered as an assignee and who is
// told about a review request sent to a role, so they have to agree with the
// access rules: an account with system access NONE and a group in the Trash
// add nobody, on any of the paths a role can come by.
//
// Run against a scratch database only:
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/role-holders-and-members.integration.test.ts

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";
import { NotificationService } from "~/lib/services/notificationService";
import { getProjectEffectiveMemberIds } from "~/lib/services/projectMembers";

import {
  type AccessActors,
  cleanupAccessActors,
  createAccessActors,
  type SystemAccess,
} from "./accessActorsFixture";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const db = createRawDbClient();
const TAG = `rhm-${Date.now().toString(36)}`;

let actors: AccessActors;
/** The group whose grant on `closed` names the role itself. */
let roleGroupId: number;
/** USER and NONE with an own "Global Role" row on `closed`. */
let userGlobal: string;
let noneGlobal: string;
/** USER and NONE in `roleGroupId`. */
let userInRoleGroup: string;
let noneInRoleGroup: string;
/** USER in the fixture's group, whose grant is "Global Role". */
let userInGlobalGroup: string;

const members = () => getProjectEffectiveMemberIds(actors.closed.projectId);
const holders = () =>
  NotificationService.resolveRoleHolderUserIds(
    actors.closed.projectId,
    actors.userRoleId,
    actors.admin.id
  );

const setInTrash = (groupId: number, isDeleted: boolean) =>
  db.groups.update({ where: { id: groupId }, data: { isDeleted } });

describeIntegration("project members and role holders (live DB)", () => {
  beforeAll(async () => {
    const [{ current_database: dbName }] = await db.$queryRaw<
      Array<{ current_database: string }>
    >`select current_database()`;
    if (dbName === "ew" || dbName.startsWith("ew_")) {
      throw new Error(`Refusing to run against ${dbName}`);
    }
    actors = await createAccessActors(db, TAG);
    const projectId = actors.closed.projectId;

    const makeUser = async (label: string, access: SystemAccess) =>
      (
        await db.user.create({
          data: {
            email: `${TAG}-${label}@example.test`,
            name: `${TAG} ${label}`,
            authMethod: "INTERNAL",
            emailVerified: new Date(),
            access,
            roleId: actors.userRoleId,
          },
          select: { id: true },
        })
      ).id;

    userGlobal = await makeUser("user-global", "USER");
    noneGlobal = await makeUser("none-global", "NONE");
    userInRoleGroup = await makeUser("user-in-role-group", "USER");
    noneInRoleGroup = await makeUser("none-in-role-group", "NONE");
    userInGlobalGroup = await makeUser("user-in-global-group", "USER");

    await db.userProjectPermission.createMany({
      data: [userGlobal, noneGlobal].map((userId) => ({
        userId,
        projectId,
        accessType: "GLOBAL_ROLE" as const,
      })),
    });
    const roleGroup = await db.groups.create({
      data: {
        name: `${TAG}-role-group`,
        assignedUsers: {
          create: [{ userId: userInRoleGroup }, { userId: noneInRoleGroup }],
        },
      },
    });
    roleGroupId = roleGroup.id;
    await db.groupProjectPermission.create({
      data: {
        groupId: roleGroupId,
        projectId,
        accessType: "SPECIFIC_ROLE",
        roleId: actors.userRoleId,
      },
    });
    await db.groupAssignment.create({
      data: { groupId: actors.groupId, userId: userInGlobalGroup },
    });
  }, 120_000);

  afterAll(async () => {
    await cleanupAccessActors(db, actors ?? null);
    if (roleGroupId) {
      await db.groups
        .deleteMany({ where: { id: roleGroupId } })
        .catch(() => {});
    }
    await db.$disconnect();
  }, 120_000);

  it("counts the accounts with an access level as members", async () => {
    const ids = await members();

    expect(ids).toEqual(
      expect.arrayContaining([
        actors.member.id,
        actors.projectAdmin.id,
        userGlobal,
        userInRoleGroup,
        userInGlobalGroup,
      ])
    );
  });

  it("counts no account with access level NONE as a member, whatever rows it holds", async () => {
    const ids = await members();

    for (const id of [
      actors.noneWithRow.id,
      actors.noneInGroup.id,
      actors.noneAssigned.id,
      noneGlobal,
      noneInRoleGroup,
    ]) {
      expect(ids).not.toContain(id);
    }
  });

  it("names the holders of a role on each of the four paths", async () => {
    const ids = await holders();

    expect(ids).toEqual(
      expect.arrayContaining([
        actors.member.id,
        userGlobal,
        userInRoleGroup,
        userInGlobalGroup,
      ])
    );
  });

  it("names no account with access level NONE as the holder of a role, on any path", async () => {
    const ids = await holders();

    for (const id of [
      actors.noneWithRow.id,
      noneGlobal,
      noneInRoleGroup,
      actors.noneInGroup.id,
    ]) {
      expect(ids).not.toContain(id);
    }
  });

  it("takes the members of a group out while the group is in the Trash", async () => {
    await setInTrash(roleGroupId, true);
    try {
      expect(await members()).not.toContain(userInRoleGroup);
      expect(await holders()).not.toContain(userInRoleGroup);
      // The other group is untouched.
      expect(await members()).toContain(userInGlobalGroup);
      expect(await holders()).toContain(userInGlobalGroup);
    } finally {
      await setInTrash(roleGroupId, false);
    }
    expect(await members()).toContain(userInRoleGroup);
    expect(await holders()).toContain(userInRoleGroup);
  });

  it("does the same for a group whose grant is the members' own global role", async () => {
    await setInTrash(actors.groupId, true);
    try {
      expect(await members()).not.toContain(userInGlobalGroup);
      expect(await holders()).not.toContain(userInGlobalGroup);
    } finally {
      await setInTrash(actors.groupId, false);
    }
    expect(await members()).toContain(userInGlobalGroup);
    expect(await holders()).toContain(userInGlobalGroup);
  });
});
