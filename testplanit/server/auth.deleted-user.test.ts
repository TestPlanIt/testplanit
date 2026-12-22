// @vitest-environment node
/**
 * A deleted account cannot sign in or keep a session, and a session whose
 * account row no longer exists is ended. Both copies of the callbacks are
 * exercised: the static `authOptions` behind getServerSession and the
 * `getAuthOptions()` builder behind the NextAuth route handler.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getRoutingContext } from "~/lib/db/routingContext";

vi.hoisted(() => {
  process.env.NEXTAUTH_SECRET = "test-secret-key-at-least-32-chars-long";
  process.env.NEXTAUTH_URL = "https://app.example.com";
});

const {
  userFindFirstMock,
  userFindUniqueMock,
  userUpdateMock,
  compareMock,
  auditAuthEventMock,
  getCachedSessionUserMock,
} = vi.hoisted(() => ({
  userFindFirstMock: vi.fn(),
  userFindUniqueMock: vi.fn(),
  userUpdateMock: vi.fn(),
  compareMock: vi.fn(),
  auditAuthEventMock: vi.fn(),
  getCachedSessionUserMock: vi.fn(),
}));

vi.mock("~/server/db", () => ({
  db: {
    user: {
      findFirst: (...args: unknown[]) => userFindFirstMock(...args),
      findUnique: (...args: unknown[]) => userFindUniqueMock(...args),
      update: (...args: unknown[]) => userUpdateMock(...args),
    },
    ssoProvider: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
    },
    registrationSettings: {
      findFirst: vi.fn().mockResolvedValue(null),
    },
  },
}));

vi.mock("bcrypt", () => ({
  compare: (...args: unknown[]) => compareMock(...args),
  hash: vi.fn(),
}));

vi.mock("~/lib/session-cache", () => ({
  getCachedSessionUser: (...args: unknown[]) =>
    getCachedSessionUserMock(...args),
  touchLastActive: vi.fn(),
}));

vi.mock("~/lib/auditContext", () => ({
  updateAuditContext: vi.fn(),
}));

vi.mock("~/lib/services/auditLog", () => ({
  auditAuthEvent: (...args: unknown[]) => auditAuthEventMock(...args),
}));

vi.mock("~/lib/utils/email-domain-validation", () => ({
  isEmailDomainAllowed: vi.fn().mockResolvedValue(true),
}));

import type { NextAuthOptions, Session } from "next-auth";
import { authOptions, getAuthOptions } from "./auth";

type Credentials = Partial<
  Record<"email" | "password" | "twoFactorToken" | "pendingAuthToken", string>
>;

const account = {
  id: "user-1",
  email: "user@example.com",
  name: "User One",
  password: "hashed-password",
  isActive: true,
  isDeleted: false,
  twoFactorEnabled: false,
  authMethod: "INTERNAL",
  failedLoginAttempts: 0,
  lockedUntil: null,
  passwordChangedAt: null,
  emailVerified: new Date("2026-01-01T00:00:00Z"),
};

const freshRow = {
  passwordChangedAt: null,
  isActive: true,
  isDeleted: false,
  emailVerified: new Date("2026-01-01T00:00:00Z"),
  authMethod: "SSO",
};

const copies: [string, () => Promise<NextAuthOptions>][] = [
  ["authOptions", async () => authOptions],
  ["getAuthOptions()", () => getAuthOptions()],
];

beforeEach(() => {
  vi.clearAllMocks();
  auditAuthEventMock.mockResolvedValue(undefined);
  compareMock.mockResolvedValue(true);
  userUpdateMock.mockResolvedValue({});
  getCachedSessionUserMock.mockResolvedValue({
    name: "User One",
    access: "USER",
    image: null,
    emailVerified: "2026-01-01T00:00:00.000Z",
    authMethod: "SSO",
    preferences: null,
  });
});

describe.each(copies)("%s", (_name, load) => {
  async function passwordSignIn() {
    const options = await load();
    // The password provider is the credentials provider with no id of its own.
    const provider = options.providers.find(
      (p) =>
        p.id === "credentials" &&
        ((p as { options?: { id?: string } }).options?.id ?? "credentials") ===
          "credentials"
    ) as unknown as {
      options: { authorize: (credentials: Credentials) => Promise<unknown> };
    };
    return provider.options.authorize({
      email: account.email,
      password: "correct-password",
    });
  }

  async function signInCallback(provider: string) {
    const options = await load();
    return options.callbacks!.signIn!({
      user: { id: account.id, email: account.email, name: account.name },
      account: { provider },
    } as never);
  }

  async function sessionCallback() {
    const options = await load();
    return options.callbacks!.session!({
      session: {
        user: { id: account.id, email: account.email },
        expires: "2099-01-01T00:00:00Z",
      } as Session,
      token: { sub: account.id },
    } as never) as Promise<Session>;
  }

  describe("password sign-in", () => {
    it("refuses a deleted account before comparing the password, and audits why", async () => {
      userFindFirstMock.mockResolvedValue({ ...account, isDeleted: true });

      await expect(passwordSignIn()).resolves.toBeNull();

      expect(compareMock).not.toHaveBeenCalled();
      expect(auditAuthEventMock).toHaveBeenCalledWith(
        "LOGIN_FAILED",
        account.id,
        account.email,
        { reason: "user_deleted" }
      );
    });

    it("refuses a deactivated account, and audits why", async () => {
      userFindFirstMock.mockResolvedValue({ ...account, isActive: false });

      await expect(passwordSignIn()).resolves.toBeNull();

      expect(compareMock).not.toHaveBeenCalled();
      expect(auditAuthEventMock).toHaveBeenCalledWith(
        "LOGIN_FAILED",
        account.id,
        account.email,
        { reason: "user_inactive" }
      );
    });

    it("lets an active account that is not deleted in", async () => {
      userFindFirstMock.mockResolvedValue(account);

      await expect(passwordSignIn()).resolves.toMatchObject({
        id: account.id,
      });
    });
  });

  describe("signIn callback", () => {
    it("refuses a deleted account on the credentials branch", async () => {
      userFindUniqueMock.mockResolvedValue({
        authMethod: "INTERNAL",
        isActive: true,
        isDeleted: true,
        email: account.email,
      });

      await expect(signInCallback("credentials")).resolves.toBe(false);
    });

    it("refuses a deleted account on the OAuth branch and leaves the row alone", async () => {
      userFindUniqueMock.mockResolvedValue({
        id: account.id,
        authMethod: "INTERNAL",
        isActive: true,
        isDeleted: true,
        email: account.email,
        name: account.name,
      });

      await expect(signInCallback("google")).resolves.toBe(false);
      expect(userUpdateMock).not.toHaveBeenCalled();
    });

    it("lets an active account that is not deleted through on both branches", async () => {
      userFindUniqueMock.mockResolvedValue({
        id: account.id,
        authMethod: "SSO",
        isActive: true,
        isDeleted: false,
        email: account.email,
        name: account.name,
      });

      await expect(signInCallback("credentials")).resolves.toBe(true);
      await expect(signInCallback("google")).resolves.toBe(true);
    });
  });

  describe("session callback", () => {
    it("ends the session of a deleted account", async () => {
      userFindUniqueMock.mockResolvedValue({ ...freshRow, isDeleted: true });

      expect(await sessionCallback()).toEqual({});
    });

    it("ends a session whose account row is gone", async () => {
      userFindUniqueMock.mockResolvedValue(null);

      expect(await sessionCallback()).toEqual({});
    });

    it("keeps the session of an active account that is not deleted", async () => {
      userFindUniqueMock.mockResolvedValue(freshRow);

      expect((await sessionCallback()).user).toMatchObject({ id: account.id });
    });

    it("asks the primary before ending a session, so a replica behind on a new account cannot", async () => {
      const readOnPrimary: boolean[] = [];
      userFindUniqueMock.mockImplementation(async () => {
        const onPrimary = getRoutingContext()?.forcePrimary === true;
        readOnPrimary.push(onPrimary);
        return onPrimary ? freshRow : null;
      });

      expect((await sessionCallback()).user).toMatchObject({ id: account.id });
      expect(readOnPrimary).toEqual([false, true]);
    });

    it("ends the session when the primary agrees the account is gone", async () => {
      userFindUniqueMock.mockResolvedValue(null);

      expect(await sessionCallback()).toEqual({});
      expect(userFindUniqueMock).toHaveBeenCalledTimes(2);
    });

    it("reads the account once when the session stands", async () => {
      userFindUniqueMock.mockResolvedValue(freshRow);

      await sessionCallback();
      expect(userFindUniqueMock).toHaveBeenCalledTimes(1);
    });
  });
});
