import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { connect as netConnect, isIP, type LookupFunction } from "node:net";
import { rootCertificates } from "node:tls";
import type { ConnectionOptions } from "node:tls";
import {
  AndFilter,
  Client,
  EqualityFilter,
  FilterParser,
  InvalidCredentialsError,
  ResultCodeError,
  SizeLimitExceededError,
  type Filter,
} from "ldapts";
import { trackerAddressRefusal } from "~/lib/integrations/trackerFetch";

/**
 * How TestPlanIt reaches an LDAP directory (Active Directory, OpenLDAP) and
 * finds a person in it. Stored as an SSO provider's config.
 */
export interface LdapDirectoryConfig {
  /** `ldaps://host[:port]`, or `ldap://host[:port]` with StartTLS. */
  url: string;
  /** Upgrade an `ldap://` connection with StartTLS before anything is sent. */
  startTls: boolean;
  /** PEM certificate(s) of the authority that signed the server's, if private. */
  caCertificate?: string | null;
  /** Account that searches for the person. Empty searches anonymously. */
  bindDn?: string | null;
  bindPassword?: string | null;
  /** Where people are searched for, with every level beneath it. */
  searchBase: string;
  /** Attribute holding what the person types as their username. */
  loginAttribute: string;
  /** Extra filter an entry must also match, such as `(objectClass=person)`. */
  userFilter?: string | null;
  /** Attribute holding the email that names the TestPlanIt user. */
  emailAttribute: string;
  /** Attribute holding the person's display name. */
  nameAttribute: string;
}

export const LDAP_DEFAULTS = {
  loginAttribute: "uid",
  emailAttribute: "mail",
  nameAttribute: "displayName",
} as const;

export type LdapFailureReason =
  /** The settings cannot be used as they are. */
  | "invalid_config"
  /** No answer, a refused connection, or a certificate that does not check out. */
  | "connection_failed"
  /** The directory refused the account that searches. */
  | "service_bind_failed"
  /** The search itself was refused or failed. */
  | "search_failed"
  /** Nobody has that username under the search base. */
  | "user_not_found"
  /** More than one entry has that username. */
  | "ambiguous_user"
  /** The directory refused the person's password. */
  | "invalid_credentials"
  /** The directory refused the sign-in for another reason, such as a locked account. */
  | "bind_refused";

export interface LdapPerson {
  dn: string;
  email: string | null;
  name: string | null;
}

export type LdapResult<T> =
  ({ ok: true } & T) | { ok: false; reason: LdapFailureReason; detail: string };

/**
 * A `dns.lookup` replacement for the directory's socket. It applies the rule
 * the issue trackers' connections follow: never a cloud metadata address, and
 * on a shared installation a private address only when the operator has
 * listed the host. Checked at connection time, so a name cannot be pointed
 * somewhere else after the settings were saved.
 */
export function guardedLookup(
  resolve: typeof dnsLookup = dnsLookup
): LookupFunction {
  return (hostname, options, callback) => {
    resolve(
      hostname,
      { ...options, all: true },
      (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => {
        if (err) {
          callback(err, []);
          return;
        }
        for (const { address } of addresses) {
          const refusal = trackerAddressRefusal(hostname, address);
          if (refusal) {
            callback(new Error(refusal), []);
            return;
          }
        }
        if (options?.all) {
          callback(null, addresses);
          return;
        }
        callback(null, addresses[0].address, addresses[0].family);
      }
    );
  };
}

const CONNECT_TIMEOUT_MS = 5_000;
const OPERATION_TIMEOUT_MS = 10_000;

const fail = (
  reason: LdapFailureReason,
  detail: string
): { ok: false; reason: LdapFailureReason; detail: string } => ({
  ok: false,
  reason,
  detail,
});

/**
 * The client connects on its first request, so a refused connection or a bad
 * certificate surfaces there. Only a result code is the directory's answer.
 */
const answered = (error: unknown): error is ResultCodeError =>
  error instanceof ResultCodeError;

/** A readable reason from a client or socket error. Never holds a password. */
function describeError(error: unknown): string {
  if (error instanceof ResultCodeError) {
    return `${error.name} (code ${error.code})`;
  }
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code ? `${code}: ${error.message}` : error.message;
  }
  return "Unknown error";
}

/**
 * Check the settings and work out the TLS options. The server's certificate is
 * always verified, against the public authorities plus the one given.
 */
export function resolveLdapConnection(
  config: LdapDirectoryConfig
): LdapResult<{ url: string; startTls: boolean; tls: ConnectionOptions }> {
  let parsed: URL;
  try {
    parsed = new URL(config.url.trim());
  } catch {
    return fail("invalid_config", "The server URL is not a valid URL.");
  }
  if (parsed.protocol !== "ldaps:" && parsed.protocol !== "ldap:") {
    return fail(
      "invalid_config",
      "The server URL must start with ldaps:// or ldap://."
    );
  }
  if (!parsed.hostname) {
    return fail("invalid_config", "The server URL has no host.");
  }
  const startTls = parsed.protocol === "ldap:" && config.startTls;
  if (parsed.protocol === "ldap:" && !startTls) {
    return fail(
      "invalid_config",
      "An ldap:// server needs StartTLS. Passwords are never sent over an unencrypted connection."
    );
  }
  if (!config.searchBase?.trim()) {
    return fail("invalid_config", "The search base is required.");
  }
  if (!isAttributeName(config.loginAttribute)) {
    return fail(
      "invalid_config",
      "The login attribute is not a valid attribute name."
    );
  }
  if (!isAttributeName(config.emailAttribute)) {
    return fail(
      "invalid_config",
      "The email attribute is not a valid attribute name."
    );
  }
  if (!isAttributeName(config.nameAttribute)) {
    return fail(
      "invalid_config",
      "The name attribute is not a valid attribute name."
    );
  }
  if (config.userFilter?.trim()) {
    try {
      FilterParser.parseString(config.userFilter.trim());
    } catch {
      return fail(
        "invalid_config",
        "The user filter is not a valid LDAP filter."
      );
    }
  }

  // The host is named explicitly so the certificate is checked against it on
  // a StartTLS upgrade too, where there is no new connection to take it from.
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  // An address written out never reaches the lookup, so it is checked here.
  if (isIP(hostname)) {
    const refusal = trackerAddressRefusal(hostname, hostname);
    if (refusal) return fail("invalid_config", refusal);
  }
  const tls: ConnectionOptions = {
    minVersion: "TLSv1.2",
    host: hostname,
    lookup: guardedLookup(),
  };
  const ca = config.caCertificate?.trim();
  if (ca) {
    if (!ca.includes("-----BEGIN CERTIFICATE-----")) {
      return fail(
        "invalid_config",
        "The CA certificate must be in PEM format."
      );
    }
    tls.ca = [...rootCertificates, ca];
  }
  const port = parsed.port ? `:${parsed.port}` : "";
  return {
    ok: true,
    url: `${parsed.protocol}//${parsed.host.replace(/:\d+$/, "")}${port}`,
    startTls,
    tls,
  };
}

const isAttributeName = (value: string | null | undefined): boolean =>
  typeof value === "string" && /^[A-Za-z][A-Za-z0-9-]*$/.test(value.trim());

/** The filter for one username. The value is escaped by the filter object. */
export function buildUserFilter(
  config: Pick<LdapDirectoryConfig, "loginAttribute" | "userFilter">,
  username: string
): Filter {
  const byLogin = new EqualityFilter({
    attribute: config.loginAttribute.trim(),
    value: username,
  });
  const extra = config.userFilter?.trim();
  if (!extra) return byLogin;
  return new AndFilter({
    filters: [FilterParser.parseString(extra), byLogin],
  });
}

const firstText = (value: unknown): string | null => {
  const first = Array.isArray(value) ? value[0] : value;
  if (typeof first !== "string") return null;
  const text = first.trim();
  return text === "" ? null : text;
};

async function openClient(connection: {
  url: string;
  startTls: boolean;
  tls: ConnectionOptions;
}): Promise<Client> {
  // The client treats any TLS options given here as "connect with TLS at
  // once", so a StartTLS connection gets them only at the upgrade. Each call
  // gets its own copy: the client writes the socket into the object.
  const client = new Client({
    url: connection.url,
    connectTimeout: CONNECT_TIMEOUT_MS,
    timeout: OPERATION_TIMEOUT_MS,
    ...(connection.startTls
      ? {
          createConnection: ((port: number, host: string) =>
            netConnect({
              port,
              host,
              lookup: connection.tls.lookup,
            })) as typeof netConnect,
        }
      : { tlsOptions: { ...connection.tls } }),
  });
  if (connection.startTls) {
    try {
      await client.startTLS({ ...connection.tls });
    } catch (error) {
      await client.unbind().catch(() => {});
      throw error;
    }
  }
  return client;
}

const close = (client: Client | null) =>
  client ? client.unbind().catch(() => {}) : Promise.resolve();

/**
 * Find the one entry with this username, as the searching account.
 */
async function findPerson(
  config: LdapDirectoryConfig,
  connection: { url: string; startTls: boolean; tls: ConnectionOptions },
  username: string
): Promise<LdapResult<{ person: LdapPerson }>> {
  let client: Client | null = null;
  try {
    try {
      client = await openClient(connection);
    } catch (error) {
      return fail("connection_failed", describeError(error));
    }
    const bindDn = config.bindDn?.trim();
    if (bindDn) {
      if (!config.bindPassword) {
        return fail("service_bind_failed", "The bind password is not set.");
      }
      try {
        await client.bind(bindDn, config.bindPassword);
      } catch (error) {
        return fail(
          answered(error) ? "service_bind_failed" : "connection_failed",
          describeError(error)
        );
      }
    }
    const emailAttribute = config.emailAttribute.trim();
    const nameAttribute = config.nameAttribute.trim();
    let entries;
    try {
      ({ searchEntries: entries } = await client.search(
        config.searchBase.trim(),
        {
          scope: "sub",
          filter: buildUserFilter(config, username),
          attributes: [emailAttribute, nameAttribute, "cn"],
          sizeLimit: 2,
        }
      ));
    } catch (error) {
      if (error instanceof SizeLimitExceededError) {
        return fail("ambiguous_user", "More than one entry has this username.");
      }
      return fail(
        answered(error) ? "search_failed" : "connection_failed",
        describeError(error)
      );
    }
    if (entries.length === 0) {
      return fail("user_not_found", "No entry has this username.");
    }
    if (entries.length > 1) {
      return fail("ambiguous_user", "More than one entry has this username.");
    }
    const entry = entries[0] as Record<string, unknown> & { dn: string };
    return {
      ok: true,
      person: {
        dn: entry.dn,
        email: firstText(entry[emailAttribute]),
        name: firstText(entry[nameAttribute]) ?? firstText(entry.cn),
      },
    };
  } finally {
    await close(client);
  }
}

/**
 * Check a username and password against the directory: find the person's
 * entry, then bind as that entry with the password they typed. The password
 * goes to the directory and nowhere else.
 */
export async function authenticateWithLdap(
  config: LdapDirectoryConfig,
  username: string,
  password: string
): Promise<LdapResult<{ person: LdapPerson }>> {
  const login = username.trim();
  // A bind with an empty password succeeds on many servers without proving
  // anything (an "unauthenticated bind"), so it never reaches the directory.
  if (!login || !password) {
    return fail(
      "invalid_credentials",
      "A username and a password are required."
    );
  }
  const connection = resolveLdapConnection(config);
  if (!connection.ok) return connection;

  const found = await findPerson(config, connection, login);
  if (!found.ok) return found;

  let client: Client | null = null;
  try {
    try {
      client = await openClient(connection);
    } catch (error) {
      return fail("connection_failed", describeError(error));
    }
    try {
      await client.bind(found.person.dn, password);
    } catch (error) {
      if (error instanceof InvalidCredentialsError) {
        return fail("invalid_credentials", describeError(error));
      }
      return fail(
        answered(error) ? "bind_refused" : "connection_failed",
        describeError(error)
      );
    }
    return found;
  } finally {
    await close(client);
  }
}

export interface LdapConnectionTest {
  /** The server answered over a verified TLS connection. */
  connected: boolean;
  /** The searching account was accepted (or the search is anonymous). */
  bound: boolean;
  /** The search base exists and can be read. */
  searchBaseFound: boolean;
  /** Set when a username was given: what the search found for it. */
  lookup?: LdapResult<{ person: LdapPerson }>;
  failure?: { reason: LdapFailureReason; detail: string };
}

/**
 * Try the settings without signing anyone in: connect, bind the searching
 * account, read the search base, and optionally look one username up.
 */
export async function testLdapConnection(
  config: LdapDirectoryConfig,
  username?: string
): Promise<LdapConnectionTest> {
  const result: LdapConnectionTest = {
    connected: false,
    bound: false,
    searchBaseFound: false,
  };
  const connection = resolveLdapConnection(config);
  if (!connection.ok) {
    return { ...result, failure: connection };
  }
  const unreachable = (error: unknown): LdapConnectionTest => ({
    ...result,
    failure: { reason: "connection_failed", detail: describeError(error) },
  });
  let opened: Client;
  try {
    // Includes the StartTLS upgrade, which a server may refuse outright.
    opened = await openClient(connection);
  } catch (error) {
    return unreachable(error);
  }
  const client = opened;
  try {
    try {
      // Reading the server's own entry needs no account, and makes the
      // client connect now, so a connection fault is reported as one.
      await client.search("", { scope: "base", attributes: ["1.1"] });
    } catch (error) {
      // A result code means the server answered, even if it will not show
      // its own entry.
      if (!answered(error)) return unreachable(error);
    }
    result.connected = true;
    const bindDn = config.bindDn?.trim();
    if (bindDn) {
      if (!config.bindPassword) {
        return {
          ...result,
          failure: {
            reason: "service_bind_failed",
            detail: "The bind password is not set.",
          },
        };
      }
      try {
        await client.bind(bindDn, config.bindPassword);
      } catch (error) {
        return {
          ...result,
          failure: {
            reason: answered(error)
              ? "service_bind_failed"
              : "connection_failed",
            detail: describeError(error),
          },
        };
      }
    }
    result.bound = true;
    try {
      await client.search(config.searchBase.trim(), {
        scope: "base",
        attributes: ["1.1"],
      });
      result.searchBaseFound = true;
    } catch (error) {
      return {
        ...result,
        failure: { reason: "search_failed", detail: describeError(error) },
      };
    }
  } finally {
    await close(client);
  }
  const login = username?.trim();
  if (login) {
    result.lookup = await findPerson(config, connection, login);
  }
  return result;
}
