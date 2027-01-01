// @vitest-environment node
/**
 * ACCEPTANCE #1 (claims parity): a sign-in through the passwordless-complete
 * provider must produce a session equivalent to today's email (magic-link)
 * sign-in — the authorization gate reads token.access (and role/2FA claims)
 * from the JWT, so these must not regress.
 *
 * Both providers return the same { id, email, name } user object and flow
 * through the same jwt/session callbacks; these tests pin that equivalence
 * by running the real callbacks side by side.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.NEXTAUTH_SECRET = "test-secret-key-at-least-32-chars-long";
  process.env.NEXTAUTH_URL = "https://app.example.com";
  process.env.PASSWORDLESS_DEVICE_BOUND = "true";
});

const findUniqueMock = vi.fn();
const userUpdateMock = vi.fn();
const registrationSettingsMock = vi.fn();
const getCachedSessionUserMock = vi.fn();
const ssoProviderFindFirstMock = vi.fn();

vi.mock("~/server/db", () => ({
  db: {
    user: {
      findUnique: (...args: unknown[]) => findUniqueMock(...args),
      update: (...args: unknown[]) => userUpdateMock(...args),
    },
    ssoProvider: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: (...args: unknown[]) => ssoProviderFindFirstMock(...args),
    },
    registrationSettings: {
      findFirst: (...args: unknown[]) => registrationSettingsMock(...args),
    },
  },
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
  auditAuthEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/lib/utils/email-domain-validation", () => ({
  isEmailDomainAllowed: vi.fn().mockResolvedValue(true),
}));

import { authOptions, getAuthOptions } from "./auth";

const jwtCallback = authOptions.callbacks!.jwt!;
const sessionCallback = authOptions.callbacks!.session!;
const signInCallback = authOptions.callbacks!.signIn!;

const dbUser = {
  access: "USER",
  isApi: false,
  twoFactorEnabled: false,
  passwordChangedAt: null,
  mustChangePassword: false,
};

const signedInUser = { id: "user-1", email: "user@example.com", name: "User" };

function setupJwtMocks() {
  findUniqueMock.mockResolvedValue(dbUser);
  registrationSettingsMock.mockResolvedValue({
    force2FAAllLogins: false,
    passwordExpirationDays: 0,
    allowOpenRegistration: false,
  });
}

async function runJwtFor(provider: string) {
  const token: Record<string, unknown> = {
    sub: "user-1",
    name: "User",
    email: "user@example.com",
  };
  return (await jwtCallback({
    token: token as any,
    account: { provider, type: "credentials" } as any,
    user: signedInUser as any,
  } as any)) as Record<string, unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  setupJwtMocks();
});

describe("JWT claims parity: passwordless-complete vs email", () => {
  it("produces identical claims apart from the provider label", async () => {
    const emailToken = await runJwtFor("email");
    const passwordlessToken = await runJwtFor("passwordless-complete");

    expect(emailToken.provider).toBe("email");
    expect(passwordlessToken.provider).toBe("passwordless-complete");

    const { provider: _p1, ...emailClaims } = emailToken;
    const { provider: _p2, ...passwordlessClaims } = passwordlessToken;
    expect(passwordlessClaims).toEqual(emailClaims);

    // The claims the authorization gate depends on.
    expect(passwordlessToken.access).toBe("USER");
    expect(passwordlessToken.isApi).toBe(false);
    expect(passwordlessToken.mustChangePassword).toBe(false);
  });

  it("applies force-2FA-on-all-logins identically to both providers", async () => {
    registrationSettingsMock.mockResolvedValue({
      force2FAAllLogins: true,
      passwordExpirationDays: 0,
    });
    findUniqueMock.mockResolvedValue({ ...dbUser, twoFactorEnabled: true });

    const emailToken = await runJwtFor("email");
    const passwordlessToken = await runJwtFor("passwordless-complete");
    for (const token of [emailToken, passwordlessToken]) {
      expect(token.twoFactorRequired).toBe(true);
      expect(token.twoFactorVerified).toBe(false);
    }
  });
});

describe("session parity", () => {
  it("the session callback resolves the same session from either provider's token", async () => {
    const cached = {
      name: "User",
      access: "USER",
      image: null,
      emailVerified: null,
      authMethod: "SSO",
      preferences: undefined,
    };
    getCachedSessionUserMock.mockResolvedValue(cached);
    findUniqueMock.mockResolvedValue({ isActive: true });

    const makeSession = () => ({
      user: { id: "", email: "user@example.com" },
      expires: "2099-01-01T00:00:00.000Z",
    });

    const emailToken = await runJwtFor("email");
    const passwordlessToken = await runJwtFor("passwordless-complete");

    const viaEmail = await sessionCallback({
      session: makeSession() as any,
      token: emailToken as any,
    } as any);
    const viaPasswordless = await sessionCallback({
      session: makeSession() as any,
      token: passwordlessToken as any,
    } as any);

    expect(viaPasswordless).toEqual(viaEmail);
    expect((viaPasswordless as any).user.access).toBe("USER");
  });
});

describe("signIn callback treats passwordless-complete like the email provider", () => {
  it("rejects inactive users", async () => {
    findUniqueMock.mockResolvedValue({
      id: "user-1",
      authMethod: "INTERNAL",
      isActive: false,
      email: "user@example.com",
      name: "User",
    });
    const allowed = await signInCallback({
      user: signedInUser as any,
      account: { provider: "passwordless-complete" } as any,
    } as any);
    expect(allowed).toBe(false);
  });

  it("rejects deleted users", async () => {
    findUniqueMock.mockResolvedValue({
      id: "user-1",
      authMethod: "INTERNAL",
      isActive: true,
      isDeleted: true,
      email: "user@example.com",
      name: "User",
    });
    const allowed = await signInCallback({
      user: signedInUser as any,
      account: { provider: "passwordless-complete" } as any,
    } as any);
    expect(allowed).toBe(false);
    expect(userUpdateMock).not.toHaveBeenCalled();
  });

  it("upgrades INTERNAL users to BOTH, exactly as the email provider does", async () => {
    findUniqueMock.mockResolvedValue({
      id: "user-1",
      authMethod: "INTERNAL",
      emailVerified: new Date("2026-01-01T00:00:00.000Z"),
      isActive: true,
      email: "user@example.com",
      name: "User",
    });
    userUpdateMock.mockResolvedValue({});

    const allowed = await signInCallback({
      user: signedInUser as any,
      account: { provider: "passwordless-complete" } as any,
    } as any);
    expect(allowed).toBe(true);
    expect(userUpdateMock).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { authMethod: "BOTH" },
    });
  });

  it("takes over a password account whose address was never confirmed, exactly as the email provider does", async () => {
    findUniqueMock.mockResolvedValue({
      id: "user-1",
      authMethod: "INTERNAL",
      emailVerified: null,
      isActive: true,
      email: "user@example.com",
      name: "User",
    });
    userUpdateMock.mockResolvedValue({});

    const allowed = await signInCallback({
      user: signedInUser as any,
      account: { provider: "passwordless-complete" } as any,
    } as any);
    expect(allowed).toBe(true);
    expect(userUpdateMock).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: {
        authMethod: "SSO",
        password: null,
        emailVerified: expect.any(Date),
      },
    });
  });
});

describe("signIn callback and accounts matched by address", () => {
  it.each(["azure-ad", "apple", "google", "passwordless-complete"])(
    "refuses a %s sign-in whose profile carries no address, without looking anybody up",
    async (provider) => {
      for (const email of [undefined, null, ""]) {
        const allowed = await signInCallback({
          user: { ...signedInUser, email } as any,
          account: { provider } as any,
        } as any);
        expect(allowed).toBe(false);
      }
      expect(findUniqueMock).not.toHaveBeenCalled();
      expect(userUpdateMock).not.toHaveBeenCalled();
    }
  );

  it("takes over an account linked earlier whose address was never confirmed", async () => {
    findUniqueMock.mockResolvedValue({
      id: "user-1",
      authMethod: "BOTH",
      emailVerified: null,
      isActive: true,
      email: "user@example.com",
      name: "User",
    });
    userUpdateMock.mockResolvedValue({});

    const allowed = await signInCallback({
      user: signedInUser as any,
      account: { provider: "google" } as any,
    } as any);

    expect(allowed).toBe(true);
    expect(userUpdateMock).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: {
        authMethod: "SSO",
        password: null,
        emailVerified: expect.any(Date),
      },
    });
  });
});

describe("passwordless-complete follows the Magic Link switch", () => {
  async function completeSignIn() {
    const options = await getAuthOptions();
    // NextAuth keeps a credentials provider's own id under `options`.
    const provider = options.providers.find(
      (p) => (p as any).options?.id === "passwordless-complete"
    ) as unknown as {
      options: {
        authorize: (credentials: unknown, req: unknown) => Promise<unknown>;
      };
    };
    // No link token or code: the flow itself refuses with PASSWORDLESS_INVALID.
    return provider.options.authorize({ pendingId: "pa_1" }, { headers: {} });
  }

  it("signs nobody in while Magic Link is turned off", async () => {
    ssoProviderFindFirstMock.mockResolvedValue(null);

    await expect(completeSignIn()).resolves.toBeNull();
    expect(ssoProviderFindFirstMock).toHaveBeenCalledWith({
      where: { type: "MAGIC_LINK", enabled: true },
      select: { id: true },
    });
  });

  it("runs the sign-in while Magic Link is on", async () => {
    ssoProviderFindFirstMock.mockResolvedValue({ id: "magic-link" });

    await expect(completeSignIn()).rejects.toThrow("PASSWORDLESS_INVALID");
  });
});
