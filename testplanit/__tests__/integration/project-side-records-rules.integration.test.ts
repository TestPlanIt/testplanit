// Live-DB check of the access rules on a project's side records: its access
// list, saved report states, frozen reports, review requests and webhook
// records. They are read through the policy client by accounts that are
// listed on the project without being able to open it.
//
// Run against a scratch database only:
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/project-side-records-rules.integration.test.ts

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";
import { getAuthDb } from "~/lib/zenstack";
import { WorkflowScope } from "~/zenstack/models";

import {
  type AccessActors,
  type Actor,
  cleanupAccessActors,
  createAccessActors,
} from "./accessActorsFixture";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const db = createRawDbClient();
const TAG = `psrr-${Date.now().toString(36)}`;

let actors: AccessActors;
/** USER listed on `closed` (an assignment) with no row and no group. */
let listed: Actor;
/** USER who created `mine` and then got an own No Access row on it. */
let shutOutCreator: Actor;
let mineProjectId: number;

async function policyDb(actor: Actor) {
  const user = await db.user.findUniqueOrThrow({
    where: { id: actor.id },
    include: { role: { include: { rolePermissions: true } } },
  });
  return getAuthDb(user as never);
}

async function attempt(call: () => Promise<unknown>): Promise<void> {
  try {
    await call();
  } catch {
    /* the row read back afterwards is the judge */
  }
}

/** Accounts on the closed project's list that cannot open it. */
function listedWithoutAccess(): Array<[string, Actor]> {
  return [
    ["a user listed with no role", listed],
    ["a user listed with an own No Access row", actors.denied],
    ["a NONE account that is still listed", actors.noneAssigned],
  ];
}

describeIntegration("a project's side records and access (live DB)", () => {
  beforeAll(async () => {
    const [{ current_database: dbName }] = await db.$queryRaw<
      Array<{ current_database: string }>
    >`select current_database()`;
    if (dbName === "ew" || dbName.startsWith("ew_")) {
      throw new Error(`Refusing to run against ${dbName}`);
    }
    actors = await createAccessActors(db, TAG);

    const makeUser = async (label: string): Promise<Actor> => {
      const row = await db.user.create({
        data: {
          email: `${TAG}-${label}@example.test`,
          name: `${TAG} ${label}`,
          authMethod: "INTERNAL",
          access: "USER",
          roleId: actors.userRoleId,
        },
        select: { id: true, email: true, name: true },
      });
      return { ...row, access: "USER" };
    };
    listed = await makeUser("listed");
    await db.projectAssignment.create({
      data: { userId: listed.id, projectId: actors.closed.projectId },
    });

    shutOutCreator = await makeUser("shut-out-creator");
    const mine = await db.projects.create({
      data: {
        name: `${TAG}-mine-project`,
        createdBy: shutOutCreator.id,
        defaultAccessType: "NO_ACCESS",
        defaultRoleId: null,
      },
    });
    mineProjectId = mine.id;
    await db.userProjectPermission.create({
      data: {
        userId: shutOutCreator.id,
        projectId: mine.id,
        accessType: "NO_ACCESS",
      },
    });
  }, 120_000);

  afterAll(async () => {
    try {
      await db.$executeRawUnsafe(
        `DELETE FROM "Projects" WHERE id = $1`,
        mineProjectId
      );
    } catch {
      /* best-effort */
    }
    await cleanupAccessActors(db, actors ?? null);
    await db.$disconnect();
  }, 120_000);

  describe("the access list of a project", () => {
    it("is read by a listed member, not by someone listed who cannot open the project", async () => {
      const others = (actor: Actor) => ({
        projectId: actors.closed.projectId,
        userId: { not: actor.id },
      });
      const member = await policyDb(actors.member);
      expect(
        await member.userProjectPermission.count({
          where: others(actors.member),
        })
      ).toBeGreaterThan(0);
      expect(
        await member.groupProjectPermission.count({
          where: { projectId: actors.closed.projectId },
        })
      ).toBeGreaterThan(0);

      for (const [label, actor] of listedWithoutAccess()) {
        const policy = await policyDb(actor);
        expect
          .soft(
            await policy.userProjectPermission.count({ where: others(actor) }),
            `${label}: user rows`
          )
          .toBe(0);
        expect
          .soft(
            await policy.groupProjectPermission.count({
              where: { projectId: actors.closed.projectId },
            }),
            `${label}: group rows`
          )
          .toBe(0);
      }
    });
  });

  describe("saved report states of a project", () => {
    it("are read by its members only, and saved under the account that saves them", async () => {
      const state = await db.reportBuilderState.create({
        data: {
          projectId: actors.closed.projectId,
          createdById: actors.member.id,
          reportType: "test-execution",
          config: { marker: `${TAG}-state` },
          configHash: `${TAG}-hash`,
        },
      });
      const member = await policyDb(actors.member);
      expect(
        await member.reportBuilderState.count({ where: { id: state.id } })
      ).toBe(1);

      for (const [label, actor] of listedWithoutAccess()) {
        const policy = await policyDb(actor);
        expect
          .soft(
            await policy.reportBuilderState.count({ where: { id: state.id } }),
            label
          )
          .toBe(0);
      }

      await attempt(() =>
        member.reportBuilderState.create({
          data: {
            projectId: actors.closed.projectId,
            createdById: actors.admin.id,
            reportType: "test-execution",
            config: {},
            configHash: `${TAG}-forged`,
          },
        })
      );
      expect(
        await db.reportBuilderState.count({
          where: { configHash: `${TAG}-forged` },
        })
      ).toBe(0);
    });
  });

  describe("a frozen report of a project", () => {
    it("is read by its members only, its creator included once they lost the project", async () => {
      const leaver = await db.user.create({
        data: {
          email: `${TAG}-snapshot-leaver@example.test`,
          name: `${TAG} snapshot leaver`,
          authMethod: "INTERNAL",
          access: "USER",
          roleId: actors.userRoleId,
        },
      });
      const link = await db.shareLink.create({
        data: {
          shareKey: `${TAG}-frozen`.padEnd(40, "x").slice(0, 40),
          entityType: "REPORT",
          entityConfig: { reportType: "test-execution" },
          projectId: actors.closed.projectId,
          createdById: leaver.id,
          mode: "PASSWORD_PROTECTED",
        },
      });
      const snapshot = await db.reportSnapshot.create({
        data: {
          shareLinkId: link.id,
          payload: { marker: `${TAG}-payload` },
          rowCount: 1,
          totalRowCount: 1,
          capturedById: leaver.id,
        },
      });

      const read = async (actor: Actor) =>
        (await policyDb(actor)).reportSnapshot.count({
          where: { id: snapshot.id },
        });
      expect(await read(actors.member)).toBe(1);
      for (const [label, actor] of listedWithoutAccess()) {
        expect.soft(await read(actor), label).toBe(0);
      }
      expect
        .soft(
          await read({
            id: leaver.id,
            email: leaver.email,
            name: leaver.name,
            access: "USER",
          }),
          "its creator, who cannot open the project"
        )
        .toBe(0);
    });
  });

  describe("a review request of a project", () => {
    it("is read by its members only, whoever is named in it", async () => {
      const state = await db.workflows.findFirstOrThrow({
        where: {
          scope: WorkflowScope.CASES,
          isDeleted: false,
          isEnabled: true,
        },
        select: { id: true },
      });
      const request = await db.reviewRequest.create({
        data: {
          projectId: actors.closed.projectId,
          entityType: "CASE",
          entityId: actors.closed.caseId,
          requestedByUserId: actors.member.id,
          // Named as reviewer without being able to open the project.
          assigneeUserId: actors.outsider.id,
          fromStateId: state.id,
          toStateId: state.id,
        },
      });

      const read = async (actor: Actor) =>
        (await policyDb(actor)).reviewRequest.count({
          where: { id: request.id },
        });
      expect(await read(actors.member)).toBe(1);
      expect
        .soft(
          await read(actors.outsider),
          "the named reviewer, outside the project"
        )
        .toBe(0);
      expect
        .soft(
          await read(actors.deniedInGroup),
          "a No Access row in a granted group"
        )
        .toBe(0);

      const outsider = await policyDb(actors.outsider);
      await attempt(() =>
        outsider.reviewRequest.update({
          where: { id: request.id },
          data: { decisionComment: `${TAG}-written` },
        })
      );
      const after = await db.reviewRequest.findUniqueOrThrow({
        where: { id: request.id },
      });
      expect(after.decisionComment).toBeNull();
    });
  });

  describe("the sign-in state of an account", () => {
    it("is read by the account itself and by administrators, not by a colleague", async () => {
      const lockedUntil = new Date("2031-01-01T00:00:00.000Z");
      await db.user.update({
        where: { id: actors.projectAdmin.id },
        data: {
          failedLoginAttempts: 4,
          lockedUntil,
          twoFactorEnabled: true,
          mustChangePassword: true,
          passwordChangedAt: lockedUntil,
        },
      });
      const select = {
        id: true,
        name: true,
        email: true,
        failedLoginAttempts: true,
        lockedUntil: true,
        twoFactorEnabled: true,
        mustChangePassword: true,
        passwordChangedAt: true,
        emailTokenExpires: true,
      } as const;
      const read = async (actor: Actor) =>
        (await policyDb(actor)).user.findUnique({
          where: { id: actors.projectAdmin.id },
          select,
        });

      // A colleague on the same project still sees who the person is.
      const colleague = await read(actors.member);
      expect(colleague?.name).toBe(actors.projectAdmin.name);
      expect(colleague?.email).toBe(actors.projectAdmin.email);
      expect(colleague?.failedLoginAttempts ?? null).toBeNull();
      expect(colleague?.lockedUntil ?? null).toBeNull();
      expect(colleague?.twoFactorEnabled ?? null).toBeNull();
      expect(colleague?.mustChangePassword ?? null).toBeNull();
      expect(colleague?.passwordChangedAt ?? null).toBeNull();

      for (const actor of [actors.projectAdmin, actors.admin]) {
        const row = await read(actor);
        expect(row?.failedLoginAttempts, actor.name).toBe(4);
        expect(row?.lockedUntil?.toISOString(), actor.name).toBe(
          lockedUntil.toISOString()
        );
        expect(row?.twoFactorEnabled, actor.name).toBe(true);
        expect(row?.mustChangePassword, actor.name).toBe(true);
      }
    });
  });

  describe("webhook records of a project", () => {
    it("are read by its administrators, not by its creator once shut out", async () => {
      const event = await db.webhookOutboxEvent.create({
        data: {
          projectId: mineProjectId,
          eventName: "case.created",
          eventId: `${TAG}-event`,
          payload: { marker: `${TAG}-event-payload` },
        },
      });
      const adminEvent = await db.webhookOutboxEvent.create({
        data: {
          projectId: actors.closed.projectId,
          eventName: "case.created",
          eventId: `${TAG}-event-closed`,
          payload: {},
        },
      });

      const projectAdmin = await policyDb(actors.projectAdmin);
      expect(
        await projectAdmin.webhookOutboxEvent.count({
          where: { id: adminEvent.id },
        })
      ).toBe(1);

      const creator = await policyDb(shutOutCreator);
      expect(
        await creator.webhookOutboxEvent.count({ where: { id: event.id } })
      ).toBe(0);
      expect(
        await (
          await policyDb(actors.member)
        ).webhookOutboxEvent.count({ where: { id: adminEvent.id } })
      ).toBe(0);
    });
  });

  describe("a stored secret", () => {
    it("is not read through the model API, even by an administrator", async () => {
      const row = await db.passwordHistory.create({
        data: { userId: actors.member.id, hash: `${TAG}-stored-hash` },
        select: { id: true },
      });
      try {
        const admin = await policyDb(actors.admin);
        const read = (await admin.passwordHistory.findUnique({
          where: { id: row.id },
          select: { id: true, hash: true } as never,
        })) as { id: string; hash?: string | null } | null;

        expect(read?.id).toBe(row.id);
        expect(read?.hash ?? null).toBeNull();
        expect(JSON.stringify(read)).not.toContain(`${TAG}-stored-hash`);
      } finally {
        await db.passwordHistory.deleteMany({ where: { id: row.id } });
      }
    });
  });

  describe("a linked sign-in identity", () => {
    it("is read and removed by its owner, who cannot change it", async () => {
      const make = (suffix: string) =>
        db.account.create({
          data: {
            userId: actors.member.id,
            type: "oauth",
            provider: `${TAG}-provider`,
            providerAccountId: `${TAG}-${suffix}`,
          },
          select: { id: true },
        });
      const kept = await make("kept");
      const removed = await make("removed");
      const owner = await policyDb(actors.member);

      try {
        expect(await owner.account.count({ where: { id: kept.id } })).toBe(1);
        await attempt(() =>
          owner.account.update({
            where: { id: kept.id },
            data: { providerAccountId: `${TAG}-someone-else` },
          })
        );
        expect(
          (await db.account.findUniqueOrThrow({ where: { id: kept.id } }))
            .providerAccountId
        ).toBe(`${TAG}-kept`);

        await attempt(() =>
          owner.account.delete({ where: { id: removed.id } })
        );
        expect(await db.account.count({ where: { id: removed.id } })).toBe(0);

        const colleague = await policyDb(actors.projectAdmin);
        expect(await colleague.account.count({ where: { id: kept.id } })).toBe(
          0
        );
      } finally {
        await db.account.deleteMany({
          where: { provider: `${TAG}-provider` },
        });
      }
    });
  });

  describe("the icon set and the palette", () => {
    it("are added to by administrators only", async () => {
      const member = await policyDb(actors.member);
      await attempt(() =>
        member.fieldIcon.create({ data: { name: `${TAG}-member-icon` } })
      );
      await attempt(() =>
        member.colorFamily.create({ data: { name: `${TAG}-member-family` } })
      );
      expect(
        await db.fieldIcon.count({ where: { name: `${TAG}-member-icon` } })
      ).toBe(0);
      expect(
        await db.colorFamily.count({ where: { name: `${TAG}-member-family` } })
      ).toBe(0);
      // Reading stays open to accounts with an access level.
      expect(await member.fieldIcon.count()).toBeGreaterThan(0);
      expect(await member.color.count()).toBeGreaterThan(0);

      const admin = await policyDb(actors.admin);
      try {
        await admin.fieldIcon.create({ data: { name: `${TAG}-admin-icon` } });
        expect(
          await db.fieldIcon.count({ where: { name: `${TAG}-admin-icon` } })
        ).toBe(1);
      } finally {
        await db.fieldIcon.deleteMany({
          where: { name: { startsWith: `${TAG}-` } },
        });
      }
    });
  });
});
