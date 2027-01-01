import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateWithLdap: vi.fn(),
  resolveSsoConfig: vi.fn(),
  checkRateLimit: vi.fn(),
  auditAuthEvent: vi.fn(),
}));

vi.mock("./ldapDirectory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ldapDirectory")>()),
  authenticateWithLdap: mocks.authenticateWithLdap,
}));
vi.mock("./ssoConfig", () => ({ resolveSsoConfig: mocks.resolveSsoConfig }));
vi.mock("~/lib/auth-security", () => ({
  checkRateLimit: mocks.checkRateLimit,
}));
vi.mock("~/lib/services/auditLog", () => ({
  auditAuthEvent: mocks.auditAuthEvent,
}));
vi.mock("~/lib/auditContext", () => ({
  getAuditContext: () => ({ ipAddress: "203.0.113.9" }),
}));

import {
  LDAP_ERRORS,
  authorizeLdap,
  parseLdapConfig,
  parseLdapProvisioning,
  summarizeLdapConfig,
  type LdapSignInDb,
} from "./ldapSignIn";

const PASSWORD = "correct horse battery staple";
const stored = {
  url: "ldaps://directory.example.com",
  bindDn: "cn=search,dc=example,dc=com",
  bindPassword: " service secret ",
  searchBase: "dc=example,dc=com",
};
const user = {
  id: "user-1",
  email: "alice@example.com",
  name: "Alice",
  isActive: true,
  isDeleted: false,
  emailVerified: new Date("2026-01-01"),
  authMethod: "SSO",
};
const person = {
  dn: "uid=alice,dc=example,dc=com",
  email: "alice@example.com",
  name: "Alice Example",
};

function makeDb(users: Array<typeof user | null> = [user]) {
  const findUser = vi.fn();
  users.forEach((row) => findUser.mockResolvedValueOnce(row));
  findUser.mockResolvedValue(null);
  return {
    ssoProvider: {
      findFirst: vi
        .fn()
        .mockResolvedValue({ id: "p1", name: "Corp", config: { x: 1 } }),
    },
    user: { findFirst: findUser, update: vi.fn().mockResolvedValue({}) },
  };
}
const DEFAULT_CREDENTIALS = {
  providerId: "p1",
  username: "alice",
  password: PASSWORD,
};
const signIn = (
  db: ReturnType<typeof makeDb>,
  credentials: Record<string, string> = DEFAULT_CREDENTIALS,
  deps: Parameters<typeof authorizeLdap>[1] = {}
) => authorizeLdap(db as unknown as LdapSignInDb, deps)(credentials);

let errorLog: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.checkRateLimit.mockResolvedValue(true);
  mocks.resolveSsoConfig.mockResolvedValue(stored);
  mocks.authenticateWithLdap.mockResolvedValue({ ok: true, person });
  mocks.auditAuthEvent.mockResolvedValue(undefined);
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("parseLdapConfig", () => {
  it("fills in the attribute defaults and keeps the password as typed", () => {
    expect(parseLdapConfig(stored)).toEqual({
      url: "ldaps://directory.example.com",
      startTls: false,
      caCertificate: null,
      bindDn: "cn=search,dc=example,dc=com",
      bindPassword: " service secret ",
      searchBase: "dc=example,dc=com",
      loginAttribute: "uid",
      userFilter: null,
      emailAttribute: "mail",
      nameAttribute: "displayName",
    });
    expect(
      parseLdapConfig({
        ...stored,
        startTls: "true",
        loginAttribute: " sAMAccountName ",
      })
    ).toMatchObject({ startTls: true, loginAttribute: "sAMAccountName" });
  });

  it("summarizes the settings without the bind password", () => {
    const summary = summarizeLdapConfig(stored);
    expect(summary).toMatchObject({
      url: "ldaps://directory.example.com",
      hasBindPassword: true,
      caCertificate: "",
    });
    expect(JSON.stringify(summary)).not.toContain("service secret");
  });

  it("creates no accounts unless told to, and gives new ones USER access by default", () => {
    expect(parseLdapProvisioning(stored)).toEqual({
      autoProvisionUsers: false,
      defaultAccess: "USER",
    });
    expect(
      parseLdapProvisioning({
        autoProvisionUsers: "true",
        defaultAccess: "NONE",
      })
    ).toEqual({ autoProvisionUsers: true, defaultAccess: "NONE" });
    // An unknown level never becomes one that grants more.
    expect(
      parseLdapProvisioning({ defaultAccess: "SUPERUSER" }).defaultAccess
    ).toBe("USER");
    expect(summarizeLdapConfig(stored)).toMatchObject({
      autoProvisionUsers: false,
      defaultAccess: "USER",
    });
  });
});

describe("authorizeLdap", () => {
  it("signs in the user whose email the directory entry carries", async () => {
    const db = makeDb();
    expect(await signIn(db)).toEqual({
      id: "user-1",
      email: "alice@example.com",
      name: "Alice",
    });
    expect(db.ssoProvider.findFirst).toHaveBeenCalledWith({
      where: { id: "p1", type: "LDAP", enabled: true },
      select: { id: true, name: true, config: true },
    });
    expect(mocks.authenticateWithLdap).toHaveBeenCalledWith(
      expect.objectContaining({ url: stored.url }),
      "alice",
      PASSWORD
    );
    // The name is the user's own, and the address was already verified.
    expect(db.user.update).not.toHaveBeenCalled();
    expect(mocks.auditAuthEvent).toHaveBeenCalledWith(
      "LOGIN",
      "user-1",
      "alice@example.com",
      { provider: "ldap-Corp" },
      "Alice"
    );
  });

  it("matches the email in any letter case, an exact match first", async () => {
    const db = makeDb([null, user]);
    mocks.authenticateWithLdap.mockResolvedValue({
      ok: true,
      person: { ...person, email: "Alice@Example.com" },
    });
    expect(await signIn(db)).toMatchObject({ id: "user-1" });
    expect(db.user.findFirst.mock.calls.map(([args]) => args.where)).toEqual([
      { email: "Alice@Example.com" },
      { email: { equals: "Alice@Example.com", mode: "insensitive" } },
    ]);
  });

  it("fills in an empty name and counts the address as verified", async () => {
    const db = makeDb([{ ...user, name: " ", emailVerified: null as any }]);
    expect(await signIn(db)).toMatchObject({ name: "Alice Example" });
    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { name: "Alice Example", emailVerified: expect.any(Date) },
    });
  });

  it("takes over a password account whose address was never confirmed", async () => {
    const db = makeDb([
      { ...user, emailVerified: null as any, authMethod: "INTERNAL" },
    ]);
    expect(await signIn(db)).toMatchObject({ id: "user-1" });
    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: {
        authMethod: "SSO",
        password: null,
        emailVerified: expect.any(Date),
      },
    });
  });

  it("leaves a confirmed password account for the sign-in callback", async () => {
    const db = makeDb([{ ...user, authMethod: "INTERNAL" }]);
    await signIn(db);
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("refuses incomplete credentials before anything else", async () => {
    const db = makeDb();
    for (const credentials of [
      { providerId: "p1", username: "alice", password: "" },
      { providerId: "p1", username: " ", password: PASSWORD },
      { providerId: "", username: "alice", password: PASSWORD },
    ]) {
      await expect(signIn(db, credentials)).rejects.toThrow(LDAP_ERRORS.failed);
    }
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.authenticateWithLdap).not.toHaveBeenCalled();
  });

  it("limits attempts per address and per username", async () => {
    const db = makeDb();
    await signIn(db, {
      providerId: "p1",
      username: "Alice",
      password: PASSWORD,
    });
    expect(mocks.checkRateLimit.mock.calls.map(([key]) => key)).toEqual([
      "ldap:signin:ip:203.0.113.9",
      "ldap:signin:user:p1:alice",
    ]);
    mocks.checkRateLimit
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    await expect(signIn(db)).rejects.toThrow(LDAP_ERRORS.rate_limited);
    expect(mocks.authenticateWithLdap).toHaveBeenCalledTimes(1);
  });

  it("refuses when the directory is switched off or missing", async () => {
    const db = makeDb();
    db.ssoProvider.findFirst.mockResolvedValue(null);
    await expect(signIn(db)).rejects.toThrow(LDAP_ERRORS.unavailable);
    expect(mocks.authenticateWithLdap).not.toHaveBeenCalled();
  });

  it("gives one answer for a wrong password, an unknown and an ambiguous username", async () => {
    const db = makeDb();
    for (const reason of [
      "invalid_credentials",
      "user_not_found",
      "ambiguous_user",
      "bind_refused",
    ]) {
      mocks.authenticateWithLdap.mockResolvedValue({
        ok: false,
        reason,
        detail: "x",
      });
      await expect(signIn(db)).rejects.toThrow(LDAP_ERRORS.failed);
      expect(mocks.auditAuthEvent).toHaveBeenLastCalledWith(
        "LOGIN_FAILED",
        null,
        "",
        { provider: "ldap-Corp", reason: `ldap_${reason}`, username: "alice" }
      );
    }
    expect(db.user.findFirst).not.toHaveBeenCalled();
  });

  it("says the directory is unavailable when it or its settings fail", async () => {
    const db = makeDb();
    for (const reason of [
      "invalid_config",
      "connection_failed",
      "service_bind_failed",
      "search_failed",
    ]) {
      mocks.authenticateWithLdap.mockResolvedValue({
        ok: false,
        reason,
        detail: "ECONNREFUSED",
      });
      await expect(signIn(db)).rejects.toThrow(LDAP_ERRORS.unavailable);
    }
    mocks.resolveSsoConfig.mockRejectedValue(new Error("cannot decrypt"));
    await expect(signIn(db)).rejects.toThrow(LDAP_ERRORS.unavailable);
  });

  it("refuses a directory account with no email, no user, or a disabled user", async () => {
    mocks.authenticateWithLdap.mockResolvedValue({
      ok: true,
      person: { ...person, email: null },
    });
    await expect(signIn(makeDb())).rejects.toThrow(LDAP_ERRORS.no_email);

    mocks.authenticateWithLdap.mockResolvedValue({ ok: true, person });
    const none = makeDb([null, null]);
    await expect(signIn(none)).rejects.toThrow(LDAP_ERRORS.no_account);
    expect(none.user.update).not.toHaveBeenCalled();

    for (const row of [
      { ...user, isActive: false },
      { ...user, isDeleted: true },
    ]) {
      const db = makeDb([row]);
      await expect(signIn(db)).rejects.toThrow(LDAP_ERRORS.account_disabled);
      expect(db.user.update).not.toHaveBeenCalled();
    }
    expect(mocks.auditAuthEvent).not.toHaveBeenCalledWith(
      "LOGIN",
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything()
    );
  });

  describe("a person with no TestPlanIt account", () => {
    const registerUser = vi.fn();
    const created = {
      id: "new-1",
      email: "alice@example.com",
      name: "Alice Example",
    };

    beforeEach(() => {
      registerUser.mockReset().mockResolvedValue({ user: created });
    });

    it("is refused while the directory does not create accounts", async () => {
      await expect(
        signIn(makeDb([null, null]), DEFAULT_CREDENTIALS, { registerUser })
      ).rejects.toThrow(LDAP_ERRORS.no_account);
      expect(registerUser).not.toHaveBeenCalled();
    });

    it("gets an account with the directory's access when it does", async () => {
      mocks.resolveSsoConfig.mockResolvedValue({
        ...stored,
        autoProvisionUsers: "true",
        defaultAccess: "NONE",
      });
      const db = makeDb([null, null]);
      expect(await signIn(db, DEFAULT_CREDENTIALS, { registerUser })).toEqual(
        created
      );
      expect(registerUser).toHaveBeenCalledWith({
        email: "alice@example.com",
        name: "Alice Example",
        access: "NONE",
      });
      expect(mocks.auditAuthEvent).toHaveBeenCalledWith(
        "LOGIN",
        "new-1",
        "alice@example.com",
        { provider: "ldap-Corp", registered: true },
        "Alice Example"
      );
    });

    it("is refused when the email domain is not allowed", async () => {
      mocks.resolveSsoConfig.mockResolvedValue({
        ...stored,
        autoProvisionUsers: "true",
      });
      registerUser.mockResolvedValue({ refused: "domain_not_allowed" });
      await expect(
        signIn(makeDb([null, null]), DEFAULT_CREDENTIALS, { registerUser })
      ).rejects.toThrow(LDAP_ERRORS.domain_not_allowed);
    });

    it("is never registered before the directory accepts the password", async () => {
      mocks.resolveSsoConfig.mockResolvedValue({
        ...stored,
        autoProvisionUsers: "true",
      });
      mocks.authenticateWithLdap.mockResolvedValue({
        ok: false,
        reason: "invalid_credentials",
        detail: "x",
      });
      await expect(
        signIn(makeDb([null, null]), DEFAULT_CREDENTIALS, { registerUser })
      ).rejects.toThrow(LDAP_ERRORS.failed);
      expect(registerUser).not.toHaveBeenCalled();
    });

    it("does not register an existing user who is deactivated", async () => {
      mocks.resolveSsoConfig.mockResolvedValue({
        ...stored,
        autoProvisionUsers: "true",
      });
      await expect(
        signIn(makeDb([{ ...user, isActive: false }]), DEFAULT_CREDENTIALS, {
          registerUser,
        })
      ).rejects.toThrow(LDAP_ERRORS.account_disabled);
      expect(registerUser).not.toHaveBeenCalled();
    });
  });

  it("never writes the password to the audit log or the server log", async () => {
    const db = makeDb([null, null]);
    await expect(signIn(db)).rejects.toThrow();
    mocks.authenticateWithLdap.mockResolvedValue({
      ok: false,
      reason: "connection_failed",
      detail: "ECONNREFUSED",
    });
    await expect(signIn(makeDb())).rejects.toThrow();
    mocks.authenticateWithLdap.mockResolvedValue({ ok: true, person });
    await signIn(makeDb());
    const written = JSON.stringify([
      mocks.auditAuthEvent.mock.calls,
      errorLog.mock.calls.map((call: unknown[]) => call.map(String)),
    ]);
    expect(mocks.auditAuthEvent).toHaveBeenCalled();
    expect(errorLog).toHaveBeenCalled();
    expect(written).not.toContain(PASSWORD);
    expect(written).not.toContain("service secret");
  });
});
