// Live-DB check of a person changing their own e-mail address: the new
// address waits until its owner confirms it, signed in as that account. Only
// the session, the outgoing mail and the instance's confirmation setting are
// replaced.
//
// Run against a scratch database only:
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/own-email-change.integration.test.ts

import { NextRequest } from "next/server";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";
import { getAuthDb } from "~/lib/zenstack";

import {
  type AccessActors,
  type Actor,
  cleanupAccessActors,
  createAccessActors,
  sessionOf,
} from "./accessActorsFixture";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const sessionRef: { current: ReturnType<typeof sessionOf> | null } = {
  current: null,
};
const confirmationRequired = { current: true };
const sentLinks: Array<{ to: string; token: string }> = [];
const sentMails: Array<{ to: string; html: string }> = [];

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(async () => sessionRef.current),
}));
vi.mock("~/server/auth", () => ({
  authOptions: {},
  getServerAuthSession: vi.fn(async () => sessionRef.current),
}));
vi.mock("~/lib/session-cache", () => ({
  invalidateSessionUserCache: vi.fn(async () => undefined),
}));
vi.mock("~/lib/auth-security", () => ({
  checkRateLimit: vi.fn(async () => true),
}));
vi.mock("~/lib/email/emailChange", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("~/lib/email/emailChange")>();
  return {
    ...actual,
    ownEmailChangeNeedsConfirmation: async () => confirmationRequired.current,
    sendEmailChangeConfirmation: async (to: string, token: string) => {
      sentLinks.push({ to, token });
    },
  };
});
// The sign-up verification mail, which the resend action sends itself.
vi.mock("nodemailer", () => ({
  default: {
    createTransport: () => ({
      sendMail: async (mail: { to: string; html: string }) => {
        sentMails.push({ to: mail.to, html: mail.html });
      },
    }),
  },
}));

import { PATCH } from "~/app/api/users/[userId]/route";
import { resendVerificationEmail } from "~/components/EmailVerifications";
import { verifyEmail } from "~/lib/verifyEmail";

const db = createRawDbClient();
const TAG = `oec-${Date.now().toString(36)}`;

async function policyDb(actor: Actor) {
  const user = await db.user.findUniqueOrThrow({
    where: { id: actor.id },
    include: { role: { include: { rolePermissions: true } } },
  });
  return getAuthDb(user as never);
}

describeIntegration("a person changing their own e-mail address", () => {
  let actors: AccessActors;
  let usedToken = "";

  const addressOf = (label: string) => `${TAG}-${label}@example.test`;

  async function requestChange(actor: Actor, body: Record<string, unknown>) {
    sessionRef.current = sessionOf(actor);
    const response = await PATCH(
      new NextRequest(`http://localhost/api/users/${actor.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ userId: actor.id }) }
    );
    return { status: response.status, body: await response.json() };
  }

  const stored = (actor: Actor) =>
    db.user.findUniqueOrThrow({
      where: { id: actor.id },
      select: {
        email: true,
        emailVerified: true,
        emailVerifToken: true,
        pendingEmail: true,
        pendingEmailToken: true,
        pendingEmailExpires: true,
      },
    });

  async function confirm(as: Actor | null, email: string, token: string) {
    sessionRef.current = as ? sessionOf(as) : null;
    return verifyEmail(email, token);
  }

  beforeAll(async () => {
    actors = await createAccessActors(db, TAG);
  });

  beforeEach(() => {
    confirmationRequired.current = true;
    sentLinks.length = 0;
    sentMails.length = 0;
  });

  afterAll(async () => {
    await cleanupAccessActors(db, actors);
    await db.$disconnect();
  });

  it("keeps the old address in force and stores the new one as pending", async () => {
    const before = await stored(actors.member);

    const { status, body } = await requestChange(actors.member, {
      email: addressOf("member-new"),
    });

    expect(status).toBe(200);
    const row = await stored(actors.member);
    expect(row.email).toBe(actors.member.email);
    expect(row.emailVerified).toEqual(before.emailVerified);
    expect(row.emailVerifToken).toBeNull();
    expect(row.pendingEmail).toBe(addressOf("member-new"));
    expect(row.pendingEmailToken).toMatch(/^[0-9a-f]{64}$/);
    expect(row.pendingEmailExpires!.getTime()).toBeGreaterThan(
      Date.now() + 23 * 60 * 60 * 1000
    );
    expect(sentLinks).toEqual([
      { to: addressOf("member-new"), token: row.pendingEmailToken },
    ]);
    // The account never gets to see the token that went to the new address.
    expect(JSON.stringify(body)).not.toContain(row.pendingEmailToken as string);
    expect(body.data).not.toHaveProperty("pendingEmailToken");
    expect(body.data.email).toBe(actors.member.email);
    expect(body.data.pendingEmail).toBe(addressOf("member-new"));
  });

  it("keeps the token out of the change log that audit entries are built from", async () => {
    const { pendingEmailToken } = await stored(actors.member);

    const rows = await db.$queryRaw<
      Array<{ changed_cols: Record<string, unknown> | null }>
    >`
      SELECT changed_cols FROM "DataChangeLog"
       WHERE "table" = 'User' AND pk = ${actors.member.id}
    `;

    expect(rows.some((row) => "pendingEmail" in (row.changed_cols ?? {}))).toBe(
      true
    );
    expect(JSON.stringify(rows)).not.toContain(pendingEmailToken as string);
  });

  it("shows the pending address to the account and to administrators only, and the token to nobody", async () => {
    const read = async (actor: Actor) =>
      (await policyDb(actor)).user.findUnique({
        where: { id: actors.member.id },
        select: {
          id: true,
          email: true,
          pendingEmail: true,
          pendingEmailExpires: true,
          pendingEmailToken: true,
        } as never,
      }) as Promise<Record<string, unknown> | null>;

    for (const actor of [actors.member, actors.admin]) {
      const row = await read(actor);
      expect(row?.pendingEmail, actor.name).toBe(addressOf("member-new"));
      expect(row?.pendingEmailExpires, actor.name).toBeInstanceOf(Date);
      expect(row?.pendingEmailToken ?? null, actor.name).toBeNull();
    }
    const colleague = await read(actors.projectAdmin);
    expect(colleague?.email).toBe(actors.member.email);
    expect(colleague?.pendingEmail ?? null).toBeNull();
    expect(colleague?.pendingEmailExpires ?? null).toBeNull();
    expect(colleague?.pendingEmailToken ?? null).toBeNull();
  });

  it("does not let the account write the pending address or its token through the model API", async () => {
    const own = await policyDb(actors.member);
    const before = await stored(actors.member);

    await expect(
      own.user.update({
        where: { id: actors.member.id },
        data: { pendingEmail: addressOf("member-forged") },
      })
    ).rejects.toThrow();
    await expect(
      own.user.update({
        where: { id: actors.member.id },
        data: { pendingEmailToken: "f".repeat(64) } as never,
      })
    ).rejects.toThrow();

    const row = await stored(actors.member);
    expect(row.pendingEmail).toBe(addressOf("member-new"));
    expect(row.pendingEmailToken).toBe(before.pendingEmailToken);
  });

  it("is not confirmed by a visitor who is not signed in", async () => {
    const { pendingEmailToken } = await stored(actors.member);

    const result = await confirm(
      null,
      addressOf("member-new"),
      pendingEmailToken as string
    );

    expect(result).toEqual({ signInRequired: true });
    expect((await stored(actors.member)).email).toBe(actors.member.email);
  });

  it("is not confirmed by another signed-in account", async () => {
    const { pendingEmailToken } = await stored(actors.member);

    const result = await confirm(
      actors.outsider,
      addressOf("member-new"),
      pendingEmailToken as string
    );

    expect(result).toEqual({ otherAccount: true });
    const row = await stored(actors.member);
    expect(row.email).toBe(actors.member.email);
    expect(row.pendingEmail).toBe(addressOf("member-new"));
  });

  it("is not confirmed with another token, nor through the old address", async () => {
    const { pendingEmailToken } = await stored(actors.member);

    const wrongToken = await confirm(
      actors.member,
      addressOf("member-new"),
      "0".repeat(64)
    );
    const oldAddress = await confirm(
      actors.member,
      actors.member.email,
      pendingEmailToken as string
    );

    expect(typeof wrongToken).toBe("string");
    expect(typeof oldAddress).toBe("string");
    const row = await stored(actors.member);
    expect(row.email).toBe(actors.member.email);
    expect(row.pendingEmail).toBe(addressOf("member-new"));
    expect(row.pendingEmailToken).toBe(pendingEmailToken);
  });

  it("replaces the address once the account itself opens the link", async () => {
    const before = await stored(actors.member);
    usedToken = before.pendingEmailToken as string;

    const result = await confirm(
      actors.member,
      addressOf("member-new"),
      usedToken
    );

    expect(result).toEqual({ id: actors.member.id });
    const row = await stored(actors.member);
    expect(row.email).toBe(addressOf("member-new"));
    expect(row.pendingEmail).toBeNull();
    expect(row.pendingEmailToken).toBeNull();
    expect(row.pendingEmailExpires).toBeNull();
    expect(row.emailVerified!.getTime()).toBeGreaterThanOrEqual(
      before.emailVerified!.getTime()
    );
  });

  it("does nothing a second time: the account hears its address is confirmed, anyone else is refused", async () => {
    expect(usedToken).toMatch(/^[0-9a-f]{64}$/);
    const before = await stored(actors.member);

    const again = await confirm(
      actors.member,
      addressOf("member-new"),
      usedToken
    );
    const outsider = await confirm(
      actors.outsider,
      addressOf("member-new"),
      usedToken
    );
    const signedOut = await confirm(null, addressOf("member-new"), usedToken);

    expect(again).toEqual({ id: actors.member.id });
    expect(typeof outsider).toBe("string");
    expect(typeof signedOut).toBe("string");
    expect(await stored(actors.member)).toEqual(before);
  });

  it("is refused when the link has expired", async () => {
    await requestChange(actors.denied, { email: addressOf("denied-new") });
    await db.user.update({
      where: { id: actors.denied.id },
      data: { pendingEmailExpires: new Date(Date.now() - 60_000) },
    });

    const result = await confirm(
      actors.denied,
      addressOf("denied-new"),
      sentLinks[0].token
    );

    expect(typeof result).toBe("string");
    expect((await stored(actors.denied)).email).toBe(actors.denied.email);
  });

  it("is refused when another account took the address in the meantime", async () => {
    await requestChange(actors.outsider, { email: addressOf("contested") });
    await db.user.update({
      where: { id: actors.deniedInGroup.id },
      data: { email: addressOf("contested") },
    });

    const result = await confirm(
      actors.outsider,
      addressOf("contested"),
      sentLinks[0].token
    );

    expect(typeof result).toBe("string");
    expect((await stored(actors.outsider)).email).toBe(actors.outsider.email);
  });

  it("is refused once the account takes its address from a provider", async () => {
    await requestChange(actors.noneAssigned, { email: addressOf("moved") });
    await db.user.update({
      where: { id: actors.noneAssigned.id },
      data: { authMethod: "SSO" },
    });

    const result = await confirm(
      actors.noneAssigned,
      addressOf("moved"),
      sentLinks[0].token
    );

    expect(typeof result).toBe("string");
    expect((await stored(actors.noneAssigned)).email).toBe(
      actors.noneAssigned.email
    );
  });

  it("is not confirmed with a token the resend action mailed to the old address", async () => {
    // An account that signs in while its own address was never confirmed.
    const account = actors.noneCreator;
    await db.user.update({
      where: { id: account.id },
      data: { authMethod: "BOTH", emailVerified: null },
    });
    await requestChange(account, { email: addressOf("not-mine") });
    const pending = await stored(account);
    expect(pending.pendingEmail).toBe(addressOf("not-mine"));

    await resendVerificationEmail(account.email);

    expect(sentMails.map((mail) => mail.to)).toEqual([account.email]);
    const resent = /token=([0-9a-f]+)/.exec(sentMails[0].html)?.[1] as string;
    expect(resent).toMatch(/^[0-9a-f]{64}$/);
    const result = await confirm(account, addressOf("not-mine"), resent);

    expect(typeof result).toBe("string");
    const row = await stored(account);
    expect(row.email).toBe(account.email);
    expect(row.pendingEmailToken).toBe(pending.pendingEmailToken);
  });

  it("does not reserve the address: a second account can ask for the same one", async () => {
    const first = await requestChange(actors.projectAdmin, {
      email: addressOf("wanted"),
    });
    const second = await requestChange(actors.noneWithRow, {
      email: addressOf("wanted"),
    });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect((await stored(actors.projectAdmin)).pendingEmail).toBe(
      addressOf("wanted")
    );
    expect((await stored(actors.noneWithRow)).pendingEmail).toBe(
      addressOf("wanted")
    );
  });

  describe("an administrator editing the account", () => {
    const adminPatch = async (body: Record<string, unknown>) => {
      sessionRef.current = sessionOf(actors.admin);
      const response = await PATCH(
        new NextRequest(
          `http://localhost/api/users/${actors.projectAdmin.id}`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }
        ),
        { params: Promise.resolve({ userId: actors.projectAdmin.id }) }
      );
      return response.status;
    };

    it("leaves a pending address alone when the address is not changed", async () => {
      const status = await adminPatch({
        email: actors.projectAdmin.email,
        name: `${TAG} renamed`,
      });

      expect(status).toBe(200);
      const row = await stored(actors.projectAdmin);
      expect(row.pendingEmail).toBe(addressOf("wanted"));
      expect(row.pendingEmailToken).not.toBeNull();
    });

    it("sets a new address at once, which drops the pending one", async () => {
      const status = await adminPatch({ email: addressOf("set-by-admin") });

      expect(status).toBe(200);
      const row = await stored(actors.projectAdmin);
      expect(row.email).toBe(addressOf("set-by-admin"));
      expect(row.pendingEmail).toBeNull();
      expect(row.pendingEmailToken).toBeNull();
      expect(row.pendingEmailExpires).toBeNull();
      expect(sentLinks).toEqual([]);
    });
  });

  it("takes effect at once where the instance does not confirm addresses", async () => {
    confirmationRequired.current = false;

    const { status } = await requestChange(actors.noneInGroup, {
      email: addressOf("direct"),
    });

    expect(status).toBe(200);
    const row = await stored(actors.noneInGroup);
    expect(row.email).toBe(addressOf("direct"));
    expect(row.pendingEmail).toBeNull();
    expect(sentLinks).toEqual([]);
  });

  it("confirms the first link of a new account whose address differs only in case from the signed-in account's", async () => {
    const token = "b".repeat(64);
    const twin = await db.user.create({
      data: {
        email: actors.outsider.email.toUpperCase(),
        name: `${TAG} twin`,
        access: "NONE",
        roleId: actors.userRoleId,
        authMethod: "INTERNAL",
        password: "stored-hash",
        emailVerified: null,
        emailVerifToken: token,
        emailTokenExpires: new Date(Date.now() + 60 * 60 * 1000),
      },
      select: { id: true, email: true },
    });

    try {
      expect(twin.email).not.toBe(actors.outsider.email);

      const result = await confirm(actors.outsider, twin.email, token);

      expect(result).toEqual({ id: twin.id });
      const row = await db.user.findUniqueOrThrow({
        where: { id: twin.id },
        select: { emailVerified: true, emailVerifToken: true },
      });
      expect(row.emailVerified).not.toBeNull();
      expect(row.emailVerifToken).toBeNull();
    } finally {
      await db.user.delete({ where: { id: twin.id } }).catch(() => undefined);
    }
  });

  it("still confirms the address of a new account without a session, and answers with the id alone", async () => {
    const token = "a".repeat(64);
    const fresh = await db.user.create({
      data: {
        email: addressOf("fresh"),
        name: `${TAG} fresh`,
        access: "NONE",
        roleId: actors.userRoleId,
        authMethod: "INTERNAL",
        password: "stored-hash",
        emailVerified: null,
        emailVerifToken: token,
        emailTokenExpires: new Date(Date.now() + 60 * 60 * 1000),
      },
      select: { id: true },
    });

    const result = await confirm(null, addressOf("fresh"), token);

    expect(result).toEqual({ id: fresh.id });
    const row = await db.user.findUniqueOrThrow({
      where: { id: fresh.id },
      select: { emailVerified: true, emailVerifToken: true },
    });
    expect(row.emailVerified).not.toBeNull();
    expect(row.emailVerifToken).toBeNull();
  });
});
