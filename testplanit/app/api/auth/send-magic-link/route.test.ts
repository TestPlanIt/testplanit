// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.NEXTAUTH_SECRET = "test-secret-key-at-least-32-chars-long";
  process.env.NEXTAUTH_URL = "https://app.example.com";
});

vi.mock("~/lib/valkey", () => ({ default: null }));
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: unknown) => handler,
}));

const { db, sendMagicLinkEmail, auditAuthEvent } = vi.hoisted(() => ({
  db: {
    ssoProvider: { findFirst: vi.fn() },
    user: { findUnique: vi.fn(), findFirst: vi.fn() },
    verificationToken: { create: vi.fn() },
  },
  sendMagicLinkEmail: vi.fn(),
  auditAuthEvent: vi.fn(),
}));

vi.mock("~/lib/db", () => ({ baseDb: db }));
vi.mock("~/lib/email/magicLink", () => ({ sendMagicLinkEmail }));
vi.mock("~/lib/services/auditLog", () => ({ auditAuthEvent }));

import { _resetRateLimitForTesting } from "~/lib/auth-security";
import { POST } from "./route";

const activeUser = {
  id: "user-1",
  isActive: true,
  userPreferences: { locale: "fr_FR" },
};

let ipSeq = 0;
function post(body: unknown, ip = `10.1.0.${++ipSeq}`) {
  return new NextRequest("https://app.example.com/api/auth/send-magic-link", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
  });
}

// The lookup and the email run after the response.
const flush = () => new Promise((resolve) => setTimeout(resolve, 25));

describe("POST /api/auth/send-magic-link", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetRateLimitForTesting();
    db.ssoProvider.findFirst.mockResolvedValue({ id: "magic-link" });
    db.user.findUnique.mockResolvedValue(null);
    db.user.findFirst.mockResolvedValue(null);
    db.verificationToken.create.mockResolvedValue({});
    sendMagicLinkEmail.mockResolvedValue(undefined);
    auditAuthEvent.mockResolvedValue(undefined);
  });

  it("emails an active account a sign-in link", async () => {
    db.user.findUnique.mockResolvedValue(activeUser);

    const res = await POST(
      post({
        email: "admin@example.com",
        callbackUrl: "https://app.example.com",
      })
    );
    await flush();

    expect(res.status).toBe(200);
    expect(db.verificationToken.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ identifier: "admin@example.com" }),
    });
    expect(sendMagicLinkEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "admin@example.com",
        locale: "fr_FR",
        url: expect.stringContaining("/api/auth/callback/email?"),
      })
    );
  });

  it("answers exactly the same for an address with no account", async () => {
    db.user.findUnique.mockResolvedValue(activeUser);
    const real = await POST(post({ email: "admin@example.com" }));

    db.user.findUnique.mockResolvedValue(null);
    const ghost = await POST(post({ email: "ghost@example.com" }));
    await flush();

    expect(ghost.status).toBe(real.status);
    expect(await ghost.json()).toEqual(await real.json());
    expect(sendMagicLinkEmail).toHaveBeenCalledTimes(1);
  });

  it("answers the same when the email cannot be sent", async () => {
    db.user.findUnique.mockResolvedValue(activeUser);
    sendMagicLinkEmail.mockRejectedValue(new Error("SMTP 535 bad login"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(post({ email: "admin@example.com" }));
    const body = await res.json();
    await flush();

    expect(res.status).toBe(200);
    expect(JSON.stringify(body)).not.toContain("SMTP");
  });

  it("sends nothing to an inactive account", async () => {
    db.user.findUnique.mockResolvedValue({ ...activeUser, isActive: false });

    const res = await POST(post({ email: "admin@example.com" }));
    await flush();

    expect(res.status).toBe(200);
    expect(sendMagicLinkEmail).not.toHaveBeenCalled();
  });

  it("sends nothing to a deleted account", async () => {
    db.user.findUnique.mockResolvedValue({ ...activeUser, isDeleted: true });

    const res = await POST(post({ email: "admin@example.com" }));
    await flush();

    expect(res.status).toBe(200);
    expect(sendMagicLinkEmail).not.toHaveBeenCalled();
  });

  it("refuses while Magic Link sign-in is turned off", async () => {
    db.ssoProvider.findFirst.mockResolvedValue(null);
    db.user.findUnique.mockResolvedValue(activeUser);

    const res = await POST(post({ email: "admin@example.com" }));
    await flush();

    expect(res.status).toBe(403);
    expect(db.ssoProvider.findFirst).toHaveBeenCalledWith({
      where: { type: "MAGIC_LINK", enabled: true },
      select: { id: true },
    });
    expect(db.verificationToken.create).not.toHaveBeenCalled();
    expect(sendMagicLinkEmail).not.toHaveBeenCalled();
  });

  it("throttles one address to three requests a minute, from any client", async () => {
    db.user.findUnique.mockResolvedValue(activeUser);

    for (let i = 0; i < 3; i++) {
      expect((await POST(post({ email: "admin@example.com" }))).status).toBe(
        200
      );
    }
    const res = await POST(post({ email: "ADMIN@example.com" }));
    await flush();

    expect(res.status).toBe(429);
    expect(sendMagicLinkEmail).toHaveBeenCalledTimes(3);
  });

  it("throttles one client to ten requests a minute", async () => {
    for (let i = 0; i < 10; i++) {
      await POST(post({ email: `user${i}@example.com` }, "203.0.113.5"));
    }
    const res = await POST(
      post({ email: "user10@example.com" }, "203.0.113.5")
    );

    expect(res.status).toBe(429);
  });

  it("returns 400 without an email address", async () => {
    expect((await POST(post({}))).status).toBe(400);
    expect((await POST(post({ email: { contains: "@" } }))).status).toBe(400);
  });
});
