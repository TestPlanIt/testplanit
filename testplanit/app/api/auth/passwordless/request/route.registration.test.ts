// @vitest-environment node
/**
 * POST /api/auth/passwordless/request while Magic Link self-registration is
 * on: the per-IP hourly limit, the silent limits on addresses with no account,
 * and the new-address email.
 */
import { createHash } from "crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.NEXTAUTH_SECRET = "test-secret-key-at-least-32-chars-long";
  process.env.NEXTAUTH_URL = "https://app.example.com";
  process.env.PASSWORDLESS_DEVICE_BOUND = "true";
  process.env.EMAIL_SERVER_HOST = "smtp.example.com";
  process.env.EMAIL_SERVER_PORT = "587";
  process.env.EMAIL_SERVER_USER = "user";
  process.env.EMAIL_SERVER_PASSWORD = "password";
  process.env.EMAIL_FROM = "noreply@example.com";
});

vi.mock("~/lib/valkey", () => ({ default: null }));

const { sendPasswordlessEmail } = vi.hoisted(() => ({
  sendPasswordlessEmail: vi.fn(async (_args: any) => undefined),
}));
vi.mock("~/lib/email/magicLink", () => ({ sendPasswordlessEmail }));

const { auditAuthEvent } = vi.hoisted(() => ({
  auditAuthEvent: vi.fn(async (..._args: any[]) => undefined),
}));
vi.mock("~/lib/services/auditLog", () => ({ auditAuthEvent }));

const { reportSendCeilingReached } = vi.hoisted(() => ({
  reportSendCeilingReached: vi.fn(async () => undefined),
}));
vi.mock("~/lib/auth/passwordlessSendLimits", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("~/lib/auth/passwordlessSendLimits")
  >()),
  reportSendCeilingReached,
}));

const { fakeDb, rows, users, settings, allowedDomains } = vi.hoisted(() => {
  const rows = new Map<string, any>();
  const users = new Map<string, any>();
  const settings = {
    allowOpenRegistration: true,
    allowMagicLinkRegistration: true,
    restrictEmailDomains: false,
  };
  const allowedDomains = new Set<string>();
  let seq = 0;
  const findUser = (email: string) =>
    users.get(email) ??
    [...users.entries()].find(
      ([key]) => key.toLowerCase() === email.toLowerCase()
    )?.[1] ??
    null;
  const fakeDb = {
    ssoProvider: {
      findFirst: async ({ where }: any) =>
        where.type === "MAGIC_LINK" ? { id: "magic-link" } : null,
    },
    registrationSettings: {
      findFirst: async () => ({ ...settings }),
    },
    allowedEmailDomain: {
      findFirst: async ({ where }: any) =>
        allowedDomains.has(where.domain) ? { id: 1 } : null,
    },
    pendingAuth: {
      create: async ({ data }: any) => {
        const row = {
          id: `pa_${++seq}`,
          status: "PENDING",
          attempts: 0,
          createdAt: new Date(),
          consumedAt: null,
          ...data,
        };
        rows.set(row.id, row);
        return { ...row };
      },
      findUnique: async ({ where }: any) => {
        const row = rows.get(where.id);
        return row ? { ...row } : null;
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const row of rows.values()) {
          if (where.email && row.email !== where.email) continue;
          if (where.status && row.status !== where.status) continue;
          Object.assign(row, data);
          count++;
        }
        return { count };
      },
      deleteMany: async () => ({ count: 0 }),
    },
    user: {
      findUnique: async ({ where }: any) => users.get(where.email) ?? null,
      findFirst: async ({ where }: any) =>
        typeof where.email === "object" ? findUser(where.email.equals) : null,
    },
  };
  return { fakeDb, rows, users, settings, allowedDomains };
});

vi.mock("~/server/db", () => ({ db: fakeDb }));

import { _resetSendLimitsForTesting } from "~/lib/auth/passwordlessSendLimits";
import { POST } from "./route";

const SECRET = "test-secret-key-at-least-32-chars-long";
const CSRF_TOKEN = "csrf-token-value";
const CSRF_COOKIE = `next-auth.csrf-token=${encodeURIComponent(
  `${CSRF_TOKEN}|${createHash("sha256")
    .update(`${CSRF_TOKEN}${SECRET}`)
    .digest("hex")}`
)}`;

let ipSeq = 0;
function makePost(
  body: Record<string, unknown>,
  opts?: { ip?: string; cookie?: string }
) {
  const ip = opts?.ip ?? `10.1.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;
  return new NextRequest(
    "https://app.example.com/api/auth/passwordless/request",
    {
      method: "POST",
      body: JSON.stringify({ csrfToken: CSRF_TOKEN, ...body }),
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": ip,
        cookie: opts?.cookie ? `${CSRF_COOKIE}; ${opts.cookie}` : CSRF_COOKIE,
      },
    }
  );
}

/** The verifier cookie a response set, as a request cookie pair. */
function verifierCookieOf(res: Response): string {
  const header = res.headers
    .getSetCookie()
    .find((c) => c.startsWith("__Secure-tpi.passwordless-verifier="));
  if (!header) throw new Error("no verifier cookie");
  return header.split(";")[0];
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 25));

let emailSeq = 0;
const newAddress = () => `new-${++emailSeq}@example.com`;

beforeEach(() => {
  rows.clear();
  users.clear();
  allowedDomains.clear();
  settings.allowOpenRegistration = true;
  settings.allowMagicLinkRegistration = true;
  settings.restrictEmailDomains = false;
  delete process.env.PASSWORDLESS_IP_LIMIT_PER_HOUR;
  delete process.env.PASSWORDLESS_SEND_CEILING_PER_HOUR;
  _resetSendLimitsForTesting();
  sendPasswordlessEmail.mockClear();
  auditAuthEvent.mockClear();
  reportSendCeilingReached.mockClear();
  vi.spyOn(console, "info").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("new address", () => {
  it("sends the new-address email in the page's language", async () => {
    const email = newAddress();
    const res = await POST(makePost({ email, locale: "fr-FR" }));
    await flush();

    expect(res.status).toBe(200);
    expect(sendPasswordlessEmail).toHaveBeenCalledTimes(1);
    expect(sendPasswordlessEmail.mock.calls[0][0]).toMatchObject({
      to: email,
      locale: "fr-FR",
      variant: "newAddress",
    });
    expect(auditAuthEvent).toHaveBeenCalledWith(
      "MAGIC_LINK_REQUESTED",
      null,
      email,
      expect.objectContaining({ selfRegistration: true })
    );
  });

  it("falls back to the default language for an unknown page locale", async () => {
    await POST(makePost({ email: newAddress(), locale: "../../etc" }));
    await flush();

    expect(sendPasswordlessEmail.mock.calls[0][0].locale).toBe("en-US");
  });

  it("sends an existing account the usual email in its own language", async () => {
    users.set("member@example.com", {
      id: "user-1",
      isActive: true,
      isDeleted: false,
      userPreferences: { locale: "de_DE" },
    });

    await POST(makePost({ email: "member@example.com", locale: "fr-FR" }));
    await flush();

    const args = sendPasswordlessEmail.mock.calls[0][0];
    expect(args.locale).toBe("de_DE");
    expect(args.variant).toBeUndefined();
  });

  it("answers an existing, a new and a dropped address alike", async () => {
    users.set("member@example.com", {
      id: "user-1",
      isActive: true,
      isDeleted: false,
      userPreferences: null,
    });
    const repeated = newAddress();
    await POST(makePost({ email: repeated }));

    const responses = await Promise.all([
      POST(makePost({ email: "member@example.com" })),
      POST(makePost({ email: newAddress() })),
      POST(makePost({ email: repeated })),
    ]);
    const bodies = await Promise.all(responses.map((r) => r.json()));

    for (const res of responses) expect(res.status).toBe(200);
    const shapes = bodies.map((b) => Object.keys(b).sort().join());
    expect(new Set(shapes).size).toBe(1);
    for (const res of responses) {
      expect(res.headers.getSetCookie().join()).toContain(
        "tpi.passwordless-verifier="
      );
    }
  });
});

describe("silent limits on addresses with no account", () => {
  it("drops a repeat within the cooldown without superseding the first link", async () => {
    const email = newAddress();
    const first = await POST(makePost({ email }));
    const firstBody = await first.json();
    await flush();

    const second = await POST(makePost({ email }));
    const secondBody = await second.json();
    await flush();

    expect(second.status).toBe(200);
    expect(sendPasswordlessEmail).toHaveBeenCalledTimes(1);
    expect(secondBody.pendingId).not.toBe(firstBody.pendingId);
    expect(rows.get(firstBody.pendingId)!.status).toBe("PENDING");
  });

  it("hands the same browser back its live request on a dropped repeat", async () => {
    const email = newAddress();
    const first = await POST(makePost({ email }));
    const firstBody = await first.json();
    const cookie = verifierCookieOf(first);

    const second = await POST(makePost({ email }, { cookie }));
    const secondBody = await second.json();

    expect(secondBody.pendingId).toBe(firstBody.pendingId);
    expect(verifierCookieOf(second)).toBe(cookie);
    expect(rows.size).toBe(1);
  });

  it("does not hand back a request for another address", async () => {
    const first = await POST(makePost({ email: newAddress() }));
    const cookie = verifierCookieOf(first);
    const other = newAddress();
    await POST(makePost({ email: other }));

    const res = await POST(makePost({ email: other }, { cookie }));
    const body = await res.json();

    expect(body.pendingId).not.toBe((await first.json()).pendingId);
  });

  it("caps an address at three emails an hour", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = new Date("2026-12-05T10:00:00Z");
    vi.setSystemTime(start);
    const email = newAddress();

    for (let i = 0; i < 4; i++) {
      vi.setSystemTime(new Date(start.getTime() + i * 61_000));
      await POST(makePost({ email }));
    }
    await flush();

    expect(sendPasswordlessEmail).toHaveBeenCalledTimes(3);
  });

  it("drops the email to an address outside the allowed domains", async () => {
    settings.restrictEmailDomains = true;
    allowedDomains.add("allowed.example");

    const res = await POST(makePost({ email: "someone@other.example" }));
    await POST(makePost({ email: "someone@allowed.example" }));
    await flush();

    expect(res.status).toBe(200);
    expect(sendPasswordlessEmail).toHaveBeenCalledTimes(1);
    expect(sendPasswordlessEmail.mock.calls[0][0].to).toBe(
      "someone@allowed.example"
    );
  });

  it("stops at the tenant ceiling and reports it", async () => {
    process.env.PASSWORDLESS_SEND_CEILING_PER_HOUR = "2";

    await POST(makePost({ email: newAddress() }));
    await POST(makePost({ email: newAddress() }));
    const res = await POST(makePost({ email: newAddress() }));
    await flush();

    expect(res.status).toBe(200);
    expect(sendPasswordlessEmail).toHaveBeenCalledTimes(2);
    expect(reportSendCeilingReached).toHaveBeenCalledTimes(1);
  });

  it("keeps emailing existing accounts past the ceiling", async () => {
    process.env.PASSWORDLESS_SEND_CEILING_PER_HOUR = "1";
    users.set("member@example.com", {
      id: "user-1",
      isActive: true,
      isDeleted: false,
      userPreferences: null,
    });

    await POST(makePost({ email: newAddress() }));
    await POST(makePost({ email: newAddress() }));
    await POST(makePost({ email: "member@example.com" }));
    await flush();

    expect(sendPasswordlessEmail.mock.calls.map((c) => c[0].to)).toContain(
      "member@example.com"
    );
  });
});

describe("per-IP hourly limit", () => {
  it("refuses requests past the limit with a 429", async () => {
    process.env.PASSWORDLESS_IP_LIMIT_PER_HOUR = "2";
    const ip = "192.0.2.10";

    const a = await POST(makePost({ email: newAddress() }, { ip }));
    const b = await POST(makePost({ email: newAddress() }, { ip }));
    const c = await POST(makePost({ email: newAddress() }, { ip }));

    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(c.status).toBe(429);
  });
});

describe("per-address request limit", () => {
  it("refuses a fourth request for one address within a minute", async () => {
    const email = newAddress();
    const statuses = [];
    for (let i = 0; i < 4; i++) {
      statuses.push((await POST(makePost({ email }))).status);
    }

    expect(statuses).toEqual([200, 200, 200, 429]);
  });
});

describe("with the setting off", () => {
  it("emails no address without an account", async () => {
    settings.allowMagicLinkRegistration = false;

    const res = await POST(makePost({ email: newAddress() }));
    await flush();

    expect(res.status).toBe(200);
    expect(sendPasswordlessEmail).not.toHaveBeenCalled();
  });

  it("stays off while Allow Self-Registration is off", async () => {
    settings.allowOpenRegistration = false;

    await POST(makePost({ email: newAddress() }));
    await flush();

    expect(sendPasswordlessEmail).not.toHaveBeenCalled();
  });
});
