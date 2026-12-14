import { rootCertificates } from "node:tls";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface FakeClient {
  options: any;
  calls: Array<[string, ...any[]]>;
}

const fake = vi.hoisted(() => ({
  clients: [] as FakeClient[],
  // Each handler may throw to refuse the step.
  bind: (_client: number, _dn: string, _password: string): void => {},
  search: (_client: number, _base: string, _options: any): any[] => [],
  startTLS: (_client: number): void => {},
}));

vi.mock("ldapts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ldapts")>();
  class Client {
    private index: number;
    constructor(options: any) {
      this.index = fake.clients.length;
      fake.clients.push({ options, calls: [] });
    }
    private record(name: string, ...args: any[]) {
      fake.clients[this.index].calls.push([name, ...args]);
    }
    async startTLS(options: any) {
      this.record("startTLS", options);
      fake.startTLS(this.index);
    }
    async bind(dn: string, password: string) {
      this.record("bind", dn, password);
      fake.bind(this.index, dn, password);
    }
    async search(base: string, options: any) {
      this.record("search", base, options);
      return {
        searchEntries: fake.search(this.index, base, options),
        searchReferences: [],
      };
    }
    async unbind() {
      this.record("unbind");
    }
  }
  return { ...actual, Client };
});

import {
  InvalidCredentialsError,
  ProtocolError,
  SizeLimitExceededError,
} from "ldapts";
import {
  authenticateWithLdap,
  buildUserFilter,
  guardedLookup,
  resolveLdapConnection,
  testLdapConnection,
  type LdapDirectoryConfig,
} from "./ldapDirectory";

const PEM = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----";
const config: LdapDirectoryConfig = {
  url: "ldaps://directory.example.com:636",
  startTls: false,
  caCertificate: null,
  bindDn: "cn=search,dc=example,dc=com",
  bindPassword: "service-secret",
  searchBase: "ou=people,dc=example,dc=com",
  loginAttribute: "uid",
  userFilter: null,
  emailAttribute: "mail",
  nameAttribute: "displayName",
};
const alice = {
  dn: "uid=alice,ou=people,dc=example,dc=com",
  mail: "alice@example.com",
  displayName: "Alice Example",
  cn: "alice",
};
const calls = (client: number) =>
  fake.clients[client].calls.map(([name]) => name);

beforeEach(() => {
  fake.clients.length = 0;
  fake.bind = () => {};
  fake.search = () => [alice];
  fake.startTLS = () => {};
});

describe("resolveLdapConnection", () => {
  const reason = (overrides: Partial<LdapDirectoryConfig>) => {
    const result = resolveLdapConnection({ ...config, ...overrides });
    return result.ok ? "ok" : result.reason;
  };

  it("accepts ldaps, and ldap only with StartTLS", () => {
    expect(reason({})).toBe("ok");
    expect(
      reason({ url: "ldap://directory.example.com", startTls: true })
    ).toBe("ok");
    expect(reason({ url: "ldap://directory.example.com" })).toBe(
      "invalid_config"
    );
    expect(reason({ url: "http://directory.example.com" })).toBe(
      "invalid_config"
    );
    expect(reason({ url: "not a url" })).toBe("invalid_config");
  });

  it("refuses settings that could not form a safe search", () => {
    expect(reason({ searchBase: " " })).toBe("invalid_config");
    expect(reason({ loginAttribute: "uid)(objectClass=*" })).toBe(
      "invalid_config"
    );
    expect(reason({ emailAttribute: "" })).toBe("invalid_config");
    expect(reason({ nameAttribute: "display name" })).toBe("invalid_config");
    expect(reason({ userFilter: "(objectClass=person" })).toBe(
      "invalid_config"
    );
    expect(reason({ userFilter: "(objectClass=person)" })).toBe("ok");
    expect(reason({ caCertificate: "not a certificate" })).toBe(
      "invalid_config"
    );
  });

  it("always verifies the certificate, against the host in the URL", () => {
    const plain = resolveLdapConnection(config);
    const withCa = resolveLdapConnection({ ...config, caCertificate: PEM });
    if (!plain.ok || !withCa.ok) throw new Error("expected a connection");
    expect(plain.tls.host).toBe("directory.example.com");
    expect(plain.tls.minVersion).toBe("TLSv1.2");
    expect(plain.tls.rejectUnauthorized).toBeUndefined();
    // Without a CA the system's authorities apply; a given one is added to them.
    expect(plain.tls.ca).toBeUndefined();
    expect(withCa.tls.ca).toEqual([...rootCertificates, PEM]);
    expect(plain.startTls).toBe(false);
  });
});

describe("the addresses a directory may be on", () => {
  const lookupOf = (address: string) =>
    new Promise<string>((resolve) => {
      const fakeDns = ((_host: string, _options: any, done: any) =>
        done(null, [{ address, family: 4 }])) as any;
      guardedLookup(fakeDns)("directory.example.com", {}, ((
        err: Error | null,
        found: string
      ) => resolve(err ? err.message : found)) as any);
    });

  it("never connects to a cloud metadata address", async () => {
    expect(await lookupOf("169.254.169.254")).toContain("cloud metadata");
    expect(
      resolveLdapConnection({ ...config, url: "ldaps://169.254.169.254" })
    ).toMatchObject({ ok: false, reason: "invalid_config" });
  });

  it("reaches a private address, except on a shared installation that has not listed the host", async () => {
    expect(await lookupOf("10.1.2.3")).toBe("10.1.2.3");
    vi.stubEnv("MULTI_TENANT_MODE", "true");
    try {
      expect(await lookupOf("10.1.2.3")).toContain("ALLOWED_PRIVATE_HOSTS");
      expect(
        resolveLdapConnection({ ...config, url: "ldaps://10.1.2.3" })
      ).toMatchObject({ ok: false, reason: "invalid_config" });
      vi.stubEnv("ALLOWED_PRIVATE_HOSTS", "directory.example.com");
      expect(await lookupOf("10.1.2.3")).toBe("10.1.2.3");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("checks the address at connection time, for both ways of connecting", async () => {
    await authenticateWithLdap(config, "alice", "x");
    expect(fake.clients[0].options.tlsOptions.lookup).toBeTypeOf("function");
    fake.clients.length = 0;
    await authenticateWithLdap(
      { ...config, url: "ldap://directory.example.com", startTls: true },
      "alice",
      "x"
    );
    expect(fake.clients[0].options.createConnection).toBeTypeOf("function");
  });
});

describe("buildUserFilter", () => {
  it("escapes the typed username", () => {
    const filter = (username: string) =>
      buildUserFilter(config, username).toString();
    expect(filter("alice")).toBe("(uid=alice)");
    expect(filter("*")).toBe("(uid=\\2a)");
    expect(filter("a)(uid=*")).toBe("(uid=a\\29\\28uid=\\2a)");
    expect(filter("back\\slash")).toBe("(uid=back\\5cslash)");
  });

  it("requires the extra filter as well", () => {
    expect(
      buildUserFilter(
        { ...config, userFilter: "(objectClass=person)" },
        "alice"
      ).toString()
    ).toBe("(&(objectClass=person)(uid=alice))");
  });
});

describe("authenticateWithLdap", () => {
  it("finds the entry as the searching account, then binds as the person", async () => {
    const result = await authenticateWithLdap(config, " alice ", "typed pw ");
    expect(result).toEqual({
      ok: true,
      person: {
        dn: alice.dn,
        email: "alice@example.com",
        name: "Alice Example",
      },
    });
    expect(fake.clients).toHaveLength(2);
    expect(fake.clients[0].calls[0]).toEqual([
      "bind",
      "cn=search,dc=example,dc=com",
      "service-secret",
    ]);
    const [, base, options] = fake.clients[0].calls[1];
    expect(base).toBe("ou=people,dc=example,dc=com");
    expect(options.scope).toBe("sub");
    expect(options.sizeLimit).toBe(2);
    expect(options.filter.toString()).toBe("(uid=alice)");
    // The password is sent as typed, to the person's own entry.
    expect(fake.clients[1].calls[0]).toEqual(["bind", alice.dn, "typed pw "]);
    expect(calls(0).at(-1)).toBe("unbind");
    expect(calls(1).at(-1)).toBe("unbind");
  });

  it("never sends an empty password or username to the directory", async () => {
    for (const [username, password] of [
      ["alice", ""],
      ["  ", "secret"],
    ]) {
      const result = await authenticateWithLdap(config, username, password);
      expect(result).toMatchObject({
        ok: false,
        reason: "invalid_credentials",
      });
    }
    expect(fake.clients).toHaveLength(0);
  });

  it("refuses when the directory rejects the password", async () => {
    fake.bind = (client) => {
      if (client === 1) throw new InvalidCredentialsError();
    };
    expect(await authenticateWithLdap(config, "alice", "wrong")).toMatchObject({
      ok: false,
      reason: "invalid_credentials",
    });
    expect(calls(1).at(-1)).toBe("unbind");
  });

  it("refuses an unknown or an ambiguous username without a second bind", async () => {
    fake.search = () => [];
    expect(await authenticateWithLdap(config, "nobody", "x")).toMatchObject({
      ok: false,
      reason: "user_not_found",
    });
    fake.search = () => [alice, { ...alice, dn: "uid=alice,ou=other" }];
    expect(await authenticateWithLdap(config, "alice", "x")).toMatchObject({
      ok: false,
      reason: "ambiguous_user",
    });
    fake.search = () => {
      throw new SizeLimitExceededError();
    };
    expect(await authenticateWithLdap(config, "alice", "x")).toMatchObject({
      ok: false,
      reason: "ambiguous_user",
    });
    // One client per attempt: the person's bind was never tried.
    expect(fake.clients).toHaveLength(3);
  });

  it("tells a connection fault from the directory's own refusal", async () => {
    fake.bind = () => {
      throw Object.assign(new Error("self-signed certificate"), {
        code: "DEPTH_ZERO_SELF_SIGNED_CERT",
      });
    };
    expect(await authenticateWithLdap(config, "alice", "x")).toMatchObject({
      ok: false,
      reason: "connection_failed",
    });
    fake.bind = () => {
      throw new InvalidCredentialsError();
    };
    expect(await authenticateWithLdap(config, "alice", "x")).toMatchObject({
      ok: false,
      reason: "service_bind_failed",
    });
  });

  it("searches anonymously when no searching account is set", async () => {
    await authenticateWithLdap(
      { ...config, bindDn: null, bindPassword: null },
      "alice",
      "x"
    );
    expect(calls(0)).toEqual(["search", "unbind"]);
  });

  it("falls back to cn for the name, and reports a missing email", async () => {
    fake.search = () => [{ dn: alice.dn, cn: ["Alice C", "alice"] }];
    expect(await authenticateWithLdap(config, "alice", "x")).toMatchObject({
      ok: true,
      person: { email: null, name: "Alice C" },
    });
  });

  it("gives an ldaps client its TLS options, and a StartTLS client only at the upgrade", async () => {
    await authenticateWithLdap(config, "alice", "x");
    expect(fake.clients[0].options.tlsOptions.host).toBe(
      "directory.example.com"
    );
    expect(calls(0)).not.toContain("startTLS");

    fake.clients.length = 0;
    await authenticateWithLdap(
      { ...config, url: "ldap://directory.example.com", startTls: true },
      "alice",
      "x"
    );
    expect(fake.clients[0].options.tlsOptions).toBeUndefined();
    expect(calls(0)[0]).toBe("startTLS");
    expect(calls(1)[0]).toBe("startTLS");
    // Each upgrade gets its own options object.
    expect(fake.clients[0].calls[0][1]).not.toBe(fake.clients[1].calls[0][1]);
    expect(fake.clients[0].calls[0][1].host).toBe("directory.example.com");
  });

  it("closes the connection when the StartTLS upgrade fails", async () => {
    fake.startTLS = () => {
      throw new Error("handshake failed");
    };
    expect(
      await authenticateWithLdap(
        { ...config, url: "ldap://directory.example.com", startTls: true },
        "alice",
        "x"
      )
    ).toMatchObject({ ok: false, reason: "connection_failed" });
    expect(calls(0)).toEqual(["startTLS", "unbind"]);
  });
});

describe("testLdapConnection", () => {
  it("reports each step, and looks a username up without binding as it", async () => {
    const result = await testLdapConnection(config, "alice");
    expect(result).toMatchObject({
      connected: true,
      bound: true,
      searchBaseFound: true,
      lookup: { ok: true, person: { email: "alice@example.com" } },
    });
    const binds = fake.clients.flatMap((client) =>
      client.calls.filter(([name]) => name === "bind").map(([, dn]) => dn)
    );
    expect(new Set(binds)).toEqual(new Set(["cn=search,dc=example,dc=com"]));
  });

  it("stops at the first step that fails", async () => {
    expect(
      await testLdapConnection({ ...config, bindPassword: null })
    ).toMatchObject({
      connected: true,
      bound: false,
      failure: { reason: "service_bind_failed" },
    });
    expect(
      await testLdapConnection({
        ...config,
        url: "ldap://directory.example.com",
      })
    ).toMatchObject({
      connected: false,
      failure: { reason: "invalid_config" },
    });
    fake.search = () => {
      throw Object.assign(new Error("connect ECONNREFUSED"), {
        code: "ECONNREFUSED",
      });
    };
    expect(await testLdapConnection(config)).toMatchObject({
      connected: false,
      failure: { reason: "connection_failed" },
    });
  });

  it("reports a refused StartTLS upgrade as a connection failure", async () => {
    fake.startTLS = () => {
      throw new ProtocolError();
    };
    expect(
      await testLdapConnection({
        ...config,
        url: "ldap://directory.example.com",
        startTls: true,
      })
    ).toMatchObject({
      connected: false,
      bound: false,
      failure: { reason: "connection_failed" },
    });
    expect(calls(0)).toEqual(["startTLS", "unbind"]);
  });
});
