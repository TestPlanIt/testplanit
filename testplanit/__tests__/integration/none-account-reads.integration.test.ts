// Live-DB check of what an account with system access NONE reads through the
// access rules: nothing, on every model, but its own account. The models come
// from the schema itself, so a model added later is covered without being
// listed here.
//
// Such an account can keep rows that would grant a project to anyone else:
// its own role row, a group, an assignment, or a project it created. All of
// those are tried.
//
// Run against a scratch database only:
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/none-account-reads.integration.test.ts

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";
import { getAuthDb } from "~/lib/zenstack";
import { schema } from "~/zenstack/schema";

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
const TAG = `nar-${Date.now().toString(36)}`;

/**
 * Models an account with no access level still reads, with what it reads
 * there. Everything else has to come back empty.
 */
const READABLE: Record<string, string> = {
  // Its own account and what hangs off it.
  User: "its own row, and the placeholder row deleted users' content points at",
  UserPreferences: "its own preferences",
  Roles: "its own role, which its profile shows",
  Groups: "the groups it is in, which its profile shows",
  GroupAssignment: "its own memberships",
  Account: "its own linked sign-in identities",
  Passkey: "its own passkeys",
  ApiToken: "its own tokens",
  Notification: "its own notifications",
  // What the sign-in and sign-up pages show before anyone is signed in.
  SamlConfiguration: "public: the sign-in page lists the providers",
  SsoProvider: "public: the sign-in page lists the providers",
  RegistrationSettings: "public: the sign-up page shows the password policy",
  AllowedEmailDomain: "public: the sign-up page checks the address",
  // Instance settings.
  AppConfig: "instance settings, no content",
};

const delegateOf = (model: string) =>
  model.charAt(0).toLowerCase() + model.slice(1);

let actors: AccessActors;

async function policyDb(actor: Actor) {
  const user = await db.user.findUniqueOrThrow({
    where: { id: actor.id },
    include: { role: { include: { rolePermissions: true } } },
  });
  return getAuthDb(user as never);
}

/** Rows of `model` the client returns, or 0 when the rules refuse the read. */
async function countOf(client: unknown, model: string): Promise<number> {
  const delegate = (
    client as Record<string, { count?: () => Promise<number> }>
  )[delegateOf(model)];
  if (!delegate?.count) return 0;
  try {
    return await delegate.count();
  } catch {
    return 0;
  }
}

describeIntegration("an account with no access level (live DB)", () => {
  beforeAll(async () => {
    const [{ current_database: dbName }] = await db.$queryRaw<
      Array<{ current_database: string }>
    >`select current_database()`;
    if (dbName === "ew" || dbName.startsWith("ew_")) {
      throw new Error(`Refusing to run against ${dbName}`);
    }
    actors = await createAccessActors(db, TAG);
    // Something of its own for each account to read.
    await db.userPreferences.createMany({
      data: [actors.none, actors.noneWithRow].map((actor) => ({
        userId: actor.id,
      })),
    });
  }, 120_000);

  afterAll(async () => {
    await cleanupAccessActors(db, actors ?? null);
    await db.$disconnect();
  }, 120_000);

  const noneAccounts = (): Array<[string, Actor]> => [
    ["no grant", actors.none],
    ["kept an own role row", actors.noneWithRow],
    ["still in a granted group", actors.noneInGroup],
    ["still listed on projects", actors.noneAssigned],
    ["created a project", actors.noneCreator],
  ];

  it("reads no row of any model but the ones that are its own", async () => {
    const models = Object.keys(schema.models);
    expect(models.length).toBeGreaterThan(100);

    // Which models hold rows at all: a model with none proves nothing.
    const populated: string[] = [];
    for (const model of models) {
      if ((await countOf(db, model)) > 0) populated.push(model);
    }
    expect(populated.length).toBeGreaterThan(40);
    expect(populated).toEqual(
      expect.arrayContaining([
        "Projects",
        "RepositoryCases",
        "Steps",
        "TestRuns",
        "TestRunResults",
        "Sessions",
        "Milestones",
        "Issue",
        "UserProjectPermission",
        "GroupProjectPermission",
        "ProjectAssignment",
        "Status",
        "Templates",
        "Workflows",
        "RolePermission",
      ])
    );

    for (const [label, actor] of noneAccounts()) {
      const policy = await policyDb(actor);
      const readable: string[] = [];
      for (const model of populated) {
        if (model in READABLE) continue;
        const count = await countOf(policy, model);
        if (count > 0) readable.push(`${model} (${count})`);
      }
      expect.soft(readable, `an account that ${label}`).toEqual([]);
    }
  });

  it("reads of the account models only what is its own", async () => {
    for (const [label, actor] of noneAccounts()) {
      const policy = await policyDb(actor);

      const users = await policy.user.findMany({ select: { id: true } });
      const others = users
        .map((user) => user.id)
        .filter((id) => id !== actor.id && !id.startsWith("system-"));
      expect.soft(others, `${label}: other accounts`).toEqual([]);

      const preferences = await policy.userPreferences.findMany({
        select: { userId: true },
      });
      expect
        .soft(
          preferences.every((row) => row.userId === actor.id),
          `${label}: preferences`
        )
        .toBe(true);

      const roles = await policy.roles.findMany({ select: { id: true } });
      expect
        .soft(
          roles.map((role) => role.id),
          `${label}: roles`
        )
        .toEqual([actors.userRoleId]);

      const memberships = await policy.groupAssignment.findMany({
        select: { userId: true },
      });
      expect
        .soft(
          memberships.every((row) => row.userId === actor.id),
          `${label}: group memberships`
        )
        .toBe(true);

      const groups = await policy.groups.findMany({ select: { id: true } });
      expect
        .soft(
          groups.map((group) => group.id),
          `${label}: groups`
        )
        .toEqual(actor.id === actors.noneInGroup.id ? [actors.groupId] : []);
    }
  });

  it("still opens its own profile and changes its own preferences", async () => {
    const policy = await policyDb(actors.none);

    // What the profile page loads.
    const profile = await policy.user.findUnique({
      where: { id: actors.none.id },
      include: {
        role: true,
        groups: true,
        projects: true,
        userPreferences: true,
      },
    });
    expect(profile?.id).toBe(actors.none.id);
    expect(profile?.role?.id).toBe(actors.userRoleId);
    expect(profile?.userPreferences?.userId).toBe(actors.none.id);
    expect(profile?.projects).toEqual([]);

    // What the first-sign-in dialog and the profile page save.
    await policy.userPreferences.update({
      where: { userId: actors.none.id },
      data: { timezone: "Europe/Vienna" },
    });
    const saved = await db.userPreferences.findUniqueOrThrow({
      where: { userId: actors.none.id },
    });
    expect(saved.timezone).toBe("Europe/Vienna");
  });

  it("cannot change another account's preferences", async () => {
    const policy = await policyDb(actors.none);
    await policy.userPreferences
      .update({
        where: { userId: actors.noneWithRow.id },
        data: { timezone: "Europe/Vienna" },
      })
      .catch(() => null);
    const other = await db.userPreferences.findUniqueOrThrow({
      where: { userId: actors.noneWithRow.id },
    });
    expect(other.timezone).not.toBe("Europe/Vienna");
  });
});
