import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  findFirst: vi.fn(),
  resolveSsoConfig: vi.fn(),
  testLdapConnection: vi.fn(),
}));
vi.mock("~/server/auth", () => ({ getServerAuthSession: mocks.session }));
vi.mock("~/lib/db", () => ({
  baseDb: { ssoProvider: { findFirst: mocks.findFirst } },
}));
vi.mock("~/lib/auth/ssoConfig", () => ({
  resolveSsoConfig: mocks.resolveSsoConfig,
}));
vi.mock("~/lib/auth/ldapDirectory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/auth/ldapDirectory")>()),
  testLdapConnection: mocks.testLdapConnection,
}));

import { POST } from "./route";

const post = (body: unknown) =>
  POST(
    new NextRequest("http://localhost/api/admin/sso/ldap/test", {
      method: "POST",
      body: JSON.stringify(body),
    })
  );
const form = {
  url: "ldaps://directory.example.com",
  searchBase: "dc=example,dc=com",
  bindDn: "cn=search,dc=example,dc=com",
  bindPassword: "",
};
const ok = { connected: true, bound: true, searchBaseFound: true };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.mockResolvedValue({ user: { access: "ADMIN" } });
  mocks.findFirst.mockResolvedValue({ id: "p1", config: { encrypted: "x" } });
  mocks.resolveSsoConfig.mockResolvedValue({
    url: "ldaps://old.example.com",
    bindPassword: "stored-secret",
  });
  mocks.testLdapConnection.mockResolvedValue(ok);
});

describe("POST /api/admin/sso/ldap/test", () => {
  it("tries the form's settings with the stored password when none is typed", async () => {
    const response = await post({
      providerId: "p1",
      config: form,
      username: "alice",
    });
    expect(await response.json()).toEqual(ok);
    const [config, username] = mocks.testLdapConnection.mock.calls[0];
    expect(config).toMatchObject({
      url: "ldaps://directory.example.com",
      bindDn: "cn=search,dc=example,dc=com",
      bindPassword: "stored-secret",
      loginAttribute: "uid",
    });
    expect(username).toBe("alice");
    expect(mocks.findFirst).toHaveBeenCalledWith({
      where: { id: "p1", type: "LDAP" },
      select: { id: true, config: true },
    });
  });

  it("uses a newly typed password, and only the directory's own settings", async () => {
    await post({
      providerId: "p1",
      config: { ...form, bindPassword: "typed", somethingElse: "x" },
    });
    const [config] = mocks.testLdapConnection.mock.calls[0];
    expect(config.bindPassword).toBe("typed");
    expect(config).not.toHaveProperty("somethingElse");
  });

  it("never returns the bind password", async () => {
    const response = await post({ providerId: "p1", config: form });
    expect(JSON.stringify(await response.json())).not.toContain(
      "stored-secret"
    );
  });

  it("refuses anyone but an admin", async () => {
    mocks.session.mockResolvedValue({ user: { access: "PROJECTADMIN" } });
    expect((await post({ providerId: "p1", config: form })).status).toBe(401);
    mocks.session.mockResolvedValue(null);
    expect((await post({ providerId: "p1", config: form })).status).toBe(401);
    expect(mocks.testLdapConnection).not.toHaveBeenCalled();
  });

  it("refuses a malformed request and an unknown directory", async () => {
    expect((await post({ config: form })).status).toBe(400);
    expect((await post("nonsense")).status).toBe(400);
    mocks.findFirst.mockResolvedValue(null);
    expect((await post({ providerId: "p2", config: form })).status).toBe(404);
    expect(mocks.testLdapConnection).not.toHaveBeenCalled();
  });
});
