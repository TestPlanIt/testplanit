import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cookieNames: [] as string[],
  deleteCookie: vi.fn(),
  handler: vi.fn(),
  getServerSession: vi.fn(),
  pendingSignInStepOfCookies: vi.fn(),
  order: [] as string[],
}));

vi.mock("next-auth", () => ({
  default: vi.fn(() => mocks.handler),
  getServerSession: mocks.getServerSession,
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => mocks.cookieNames.map((name) => ({ name, value: "v" })),
    delete: mocks.deleteCookie,
  }),
}));

vi.mock("~/server/auth", () => ({
  getAuthOptions: vi.fn(async () => ({})),
}));

vi.mock("~/lib/auth/completedSignIn", () => ({
  pendingSignInStepOfCookies: mocks.pendingSignInStepOfCookies,
}));

vi.mock("~/lib/auditContext", () => ({
  extractAuditContextFromHeaders: vi.fn(() => ({})),
  runWithAuditContext: (_context: unknown, run: () => unknown) => run(),
}));

vi.mock("~/lib/db/requestRouting", () => ({
  withPrimaryRequestRouting: (handler: unknown) => handler,
  withRequestRouting: (handler: unknown) => handler,
}));

import { GET, POST } from "./route";

const PLAIN = "next-auth.session-token";
const SECURE = "__Secure-next-auth.session-token";

/**
 * `path` is the address as it was requested; `segments` is what the router
 * hands the route as its parameters, and so what NextAuth acts on.
 */
function call(
  method: "GET" | "POST",
  path: string,
  segments = new URL(path, "http://localhost:3000").pathname
    .replace("/api/auth/", "")
    .split("/")
) {
  const request = new Request(`http://localhost:3000${path}`, { method });
  const context = { params: Promise.resolve({ nextauth: segments }) };
  return (method === "GET" ? GET : POST)(request as never, context as never);
}

const droppedCookies = () =>
  mocks.deleteCookie.mock.calls.map(([cookie]) => cookie.name);

describe("a provider's return and the session that comes with it", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.order.length = 0;
    mocks.cookieNames = [PLAIN, "next-auth.csrf-token", "NEXT_LOCALE"];
    mocks.pendingSignInStepOfCookies.mockResolvedValue(null);
    mocks.getServerSession.mockResolvedValue({ user: { id: "u1" } });
    mocks.deleteCookie.mockImplementation(() => mocks.order.push("drop"));
    mocks.handler.mockImplementation(async () => {
      mocks.order.push("handle");
      return new Response(null, { status: 200 });
    });
  });

  it.each([
    ["GET", "/api/auth/callback/google?code=abc&state=def"],
    ["GET", "/api/auth/callback/azure-ad?code=abc"],
    ["POST", "/api/auth/callback/apple"],
    ["POST", "/api/auth/callback/credentials"],
  ] as const)(
    "drops a session that still owes a sign-in step before the return is handled (%s %s)",
    async (method, path) => {
      mocks.pendingSignInStepOfCookies.mockResolvedValue("two_factor");

      await call(method, path);

      expect(droppedCookies()).toEqual([PLAIN]);
      expect(mocks.order).toEqual(["drop", "handle"]);
      expect(mocks.getServerSession).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["GET", "/api/auth/callback/google?code=abc"],
    ["POST", "/api/auth/callback/apple"],
  ] as const)(
    "drops a session the server no longer honours (%s %s)",
    async (method, path) => {
      mocks.getServerSession.mockResolvedValue(null);

      await call(method, path);

      expect(droppedCookies()).toEqual([PLAIN]);
      expect(mocks.order).toEqual(["drop", "handle"]);
    }
  );

  it.each([
    ["GET", "/api/auth/callback/google?code=abc&state=def"],
    ["GET", "/api/auth/callback/azure-ad?code=abc&state=def"],
  ] as const)(
    "keeps a finished session the server honours, which the return links to (%s %s)",
    async (method, path) => {
      await call(method, path);

      expect(mocks.deleteCookie).not.toHaveBeenCalled();
      expect(mocks.handler).toHaveBeenCalledTimes(1);
    }
  );

  describe("an Apple return, which nothing ties to the browser that started it", () => {
    it.each([
      ["/api/auth/callback/apple?code=abc", undefined],
      ["/api/auth/callback/apple", undefined],
      ["/api/auth/%63allback/%61pple?code=abc", ["callback", "apple"]],
    ] as const)("is refused as a GET (%s)", async (path, segments) => {
      const response = await call(
        "GET",
        path,
        segments as string[] | undefined
      );

      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
      expect(mocks.handler).not.toHaveBeenCalled();
    });

    it.each([
      ["/api/auth/callback/apple", undefined],
      ["/api/auth/%63allback/%61pple", ["callback", "apple"]],
    ] as const)(
      "never links to a session, a finished one the server honours included (POST %s)",
      async (path, segments) => {
        await call("POST", path, segments as string[] | undefined);

        expect(droppedCookies()).toEqual([PLAIN]);
        expect(mocks.order).toEqual(["drop", "handle"]);
        expect(mocks.getServerSession).not.toHaveBeenCalled();
      }
    );

    it("leaves the start of an Apple sign-in alone", async () => {
      await call("POST", "/api/auth/signin/apple");
      await call("GET", "/api/auth/signin/apple");

      expect(mocks.deleteCookie).not.toHaveBeenCalled();
      expect(mocks.handler).toHaveBeenCalledTimes(2);
    });
  });

  it.each([
    ["GET", "/api/auth/%63allback/google?code=abc"],
    ["GET", "/api/auth/c%61llback/google?code=abc"],
    ["POST", "/api/auth/%63allback/google"],
  ] as const)(
    "goes by the action the router decoded, whatever the address spells (%s %s)",
    async (method, path) => {
      mocks.pendingSignInStepOfCookies.mockResolvedValue("two_factor");

      await call(method, path, ["callback", "google"]);

      expect(droppedCookies()).toEqual([PLAIN]);
      expect(mocks.order).toEqual(["drop", "handle"]);
    }
  );

  it("drops every cookie the session token can be read from, on either name", async () => {
    mocks.cookieNames = [
      PLAIN,
      `${PLAIN}.0`,
      `${PLAIN}.1`,
      SECURE,
      `${SECURE}.0`,
      "next-auth.csrf-token",
      "next-auth.callback-url",
      "next-auth.state",
      "NEXT_LOCALE",
    ];
    mocks.pendingSignInStepOfCookies.mockResolvedValue("two_factor");

    await call("GET", "/api/auth/callback/google?code=abc");

    expect(droppedCookies()).toEqual([
      PLAIN,
      `${PLAIN}.0`,
      `${PLAIN}.1`,
      SECURE,
      `${SECURE}.0`,
    ]);
    expect(mocks.order.at(-1)).toBe("handle");
  });

  it.each([
    ["GET", "/api/auth/session"],
    ["GET", "/api/auth/csrf"],
    ["GET", "/api/auth/signin/google"],
    ["POST", "/api/auth/signin/google"],
    ["POST", "/api/auth/signout"],
  ] as const)(
    "leaves any session alone on %s %s, which is no return",
    async (method, path) => {
      mocks.pendingSignInStepOfCookies.mockResolvedValue("two_factor");
      mocks.getServerSession.mockResolvedValue(null);

      await call(method, path);

      expect(mocks.deleteCookie).not.toHaveBeenCalled();
      expect(mocks.pendingSignInStepOfCookies).not.toHaveBeenCalled();
      expect(mocks.getServerSession).not.toHaveBeenCalled();
      expect(mocks.handler).toHaveBeenCalledTimes(1);
    }
  );

  it("does not take an address that merely contains the word for a return", async () => {
    mocks.pendingSignInStepOfCookies.mockResolvedValue("two_factor");

    await call("GET", "/api/auth/signin/callback/x", [
      "signin",
      "callback",
      "x",
    ]);

    expect(mocks.deleteCookie).not.toHaveBeenCalled();
  });

  it.each([
    ["/api/auth/callback/email?token=abc&email=a%40b.example", undefined],
    ["/api/auth/callback/email", undefined],
    ["/api/auth/%63allback/email?token=abc", ["callback", "email"]],
  ] as const)(
    "clears any session for a Magic Link return, a finished one included (%s)",
    async (path, segments) => {
      await call("GET", path, segments as string[] | undefined);

      expect(droppedCookies()).toContain(PLAIN);
      expect(mocks.order.at(-1)).toBe("handle");
    }
  );
});
