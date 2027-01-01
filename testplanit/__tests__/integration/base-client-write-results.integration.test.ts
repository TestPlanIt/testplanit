// Live-DB check of what a write through the base client returns. Routes pass
// such a result on to their caller, so it must not carry a field the schema
// marks @omit (a password hash, a token, stored credentials) unless the code
// asked for that field.
//
// Run against a scratch database only:
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/base-client-write-results.integration.test.ts

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { baseDb } from "~/lib/db";
import { createRawDbClient } from "~/lib/rawDbClient";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const db = createRawDbClient();
const TAG = `bcwr-${Date.now().toString(36)}`;
const HIDDEN = [
  "password",
  "emailVerifToken",
  "twoFactorSecret",
  "twoFactorBackupCodes",
] as const;

function expectNoHiddenField(row: unknown) {
  for (const field of HIDDEN) {
    expect(row, field).not.toHaveProperty(field);
  }
}

describeIntegration("what a write through the base client returns", () => {
  let roleId: number;
  let userId: string;

  const secrets = {
    password: "stored-hash",
    emailVerifToken: "stored-token",
    twoFactorSecret: "stored-secret",
    twoFactorBackupCodes: "stored-codes",
  };

  beforeAll(async () => {
    roleId = (await db.roles.findFirstOrThrow({ select: { id: true } })).id;
    const user = await db.user.create({
      data: {
        email: `${TAG}-subject@example.test`,
        name: `${TAG} subject`,
        access: "NONE",
        roleId,
        authMethod: "INTERNAL",
        ...secrets,
      },
      select: { id: true },
    });
    userId = user.id;
  });

  afterAll(async () => {
    await db.user.deleteMany({ where: { email: { startsWith: `${TAG}-` } } });
    await db.$disconnect();
  });

  it("leaves the hidden fields out of an updated row", async () => {
    const row = await baseDb.user.update({
      where: { id: userId },
      data: { name: `${TAG} renamed` },
    });

    expect(row.name).toBe(`${TAG} renamed`);
    expect(row.email).toBe(`${TAG}-subject@example.test`);
    expectNoHiddenField(row);
  });

  it("leaves them out when other fields are selected", async () => {
    const row = await baseDb.user.update({
      where: { id: userId },
      data: { name: `${TAG} selected` },
      select: { id: true },
    });

    expect(row.id).toBe(userId);
    expectNoHiddenField(row);
  });

  it("leaves them out of a row written in a transaction", async () => {
    const row = await baseDb.$transaction((tx) =>
      tx.user.update({
        where: { id: userId },
        data: { name: `${TAG} in transaction` },
        select: { id: true },
      })
    );

    expectNoHiddenField(row);
  });

  it("leaves them out of a created, an upserted and a deleted row", async () => {
    const created = await baseDb.user.create({
      data: {
        email: `${TAG}-created@example.test`,
        name: `${TAG} created`,
        access: "NONE",
        roleId,
        authMethod: "INTERNAL",
        ...secrets,
      },
    });
    const upserted = await baseDb.user.upsert({
      where: { id: created.id },
      create: {
        email: `${TAG}-upserted@example.test`,
        name: `${TAG} upserted`,
        access: "NONE",
        roleId,
        authMethod: "INTERNAL",
      },
      update: { name: `${TAG} upserted` },
    });
    const deleted = await baseDb.user.delete({ where: { id: created.id } });

    expect(created.email).toBe(`${TAG}-created@example.test`);
    expect(upserted.name).toBe(`${TAG} upserted`);
    expect(deleted.id).toBe(created.id);
    for (const row of [created, upserted, deleted]) {
      expectNoHiddenField(row);
    }
  });

  it("returns a hidden field to code that selects it", async () => {
    const row = await baseDb.user.update({
      where: { id: userId },
      data: { name: `${TAG} asked` },
      select: { id: true, password: true },
    });

    expect(row.password).toBe(secrets.password);
    expect(row).not.toHaveProperty("twoFactorSecret");
  });

  it("stores what was written all the same", async () => {
    const row = await db.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        name: true,
        password: true,
        emailVerifToken: true,
        twoFactorSecret: true,
        twoFactorBackupCodes: true,
      },
    });

    expect(row).toEqual({ name: `${TAG} asked`, ...secrets });
  });
});
