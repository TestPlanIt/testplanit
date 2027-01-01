import { getAuditContext } from "~/lib/auditContext";
import {
  LDAP_DEFAULTS,
  authenticateWithLdap,
  type LdapDirectoryConfig,
  type LdapFailureReason,
} from "./ldapDirectory";
import {
  LDAP_ACCESS_LEVELS,
  LDAP_ERRORS,
  LDAP_PROVIDER_TYPE,
  type LdapDefaultAccess,
} from "./ldapConstants";
import { providerLinkUpdate } from "./emailVerification";
import { resolveSsoConfig } from "./ssoConfig";

export {
  LDAP_ACCESS_LEVELS,
  LDAP_ERRORS,
  LDAP_PROVIDER_ID,
  LDAP_PROVIDER_TYPE,
  type LdapDefaultAccess,
} from "./ldapConstants";

/** Failures that mean the directory or its settings are at fault. */
const DIRECTORY_FAULTS: ReadonlySet<LdapFailureReason> = new Set([
  "invalid_config",
  "connection_failed",
  "service_bind_failed",
  "search_failed",
]);

/** The setting names stored in an LDAP provider's config. */
export const LDAP_CONFIG_KEYS = [
  "url",
  "startTls",
  "caCertificate",
  "bindDn",
  "bindPassword",
  "searchBase",
  "loginAttribute",
  "userFilter",
  "emailAttribute",
  "nameAttribute",
  "autoProvisionUsers",
  "defaultAccess",
] as const;

/**
 * A provider's stored config (all strings) as directory settings, with the
 * attribute defaults filled in.
 */
export function parseLdapConfig(
  stored: Record<string, string | undefined>
): LdapDirectoryConfig {
  const text = (key: (typeof LDAP_CONFIG_KEYS)[number]) =>
    (stored[key] ?? "").trim();
  return {
    url: text("url"),
    startTls: text("startTls") === "true",
    caCertificate: text("caCertificate") || null,
    bindDn: text("bindDn") || null,
    // A password is kept exactly as typed.
    bindPassword: stored.bindPassword || null,
    searchBase: text("searchBase"),
    loginAttribute: text("loginAttribute") || LDAP_DEFAULTS.loginAttribute,
    userFilter: text("userFilter") || null,
    emailAttribute: text("emailAttribute") || LDAP_DEFAULTS.emailAttribute,
    nameAttribute: text("nameAttribute") || LDAP_DEFAULTS.nameAttribute,
  };
}

/**
 * Whether the directory creates a TestPlanIt account for a person who signs
 * in and has none, and the system access that account gets.
 */
export function parseLdapProvisioning(
  stored: Record<string, string | undefined>
): { autoProvisionUsers: boolean; defaultAccess: LdapDefaultAccess } {
  const access = (stored.defaultAccess ?? "").trim();
  return {
    autoProvisionUsers: (stored.autoProvisionUsers ?? "").trim() === "true",
    defaultAccess: (LDAP_ACCESS_LEVELS as readonly string[]).includes(access)
      ? (access as LdapDefaultAccess)
      : "USER",
  };
}

export interface LdapConfigSummary {
  url: string;
  startTls: boolean;
  /** A certificate is public, so it is shown and can be edited. */
  caCertificate: string;
  bindDn: string;
  hasBindPassword: boolean;
  searchBase: string;
  loginAttribute: string;
  userFilter: string;
  emailAttribute: string;
  nameAttribute: string;
  autoProvisionUsers: boolean;
  defaultAccess: LdapDefaultAccess;
}

/**
 * What the admin page may show of a directory's settings: everything but the
 * bind password, of which only its presence is told.
 */
export function summarizeLdapConfig(
  stored: Record<string, string | undefined>
): LdapConfigSummary {
  const config = parseLdapConfig(stored);
  return {
    url: config.url,
    startTls: config.startTls,
    caCertificate: config.caCertificate ?? "",
    bindDn: config.bindDn ?? "",
    hasBindPassword: Boolean(config.bindPassword),
    searchBase: config.searchBase,
    loginAttribute: config.loginAttribute,
    userFilter: config.userFilter ?? "",
    emailAttribute: config.emailAttribute,
    nameAttribute: config.nameAttribute,
    ...parseLdapProvisioning(stored),
  };
}

interface LdapSignInUser {
  id: string;
  email: string;
  name: string | null;
  isActive: boolean;
  isDeleted: boolean;
  emailVerified: Date | string | null;
  authMethod: string | null;
}

const USER_SELECT = {
  id: true,
  email: true,
  name: true,
  isActive: true,
  isDeleted: true,
  emailVerified: true,
  authMethod: true,
} as const;

/** The reads and the one write a directory sign-in makes. */
export interface LdapSignInDb {
  ssoProvider: {
    findFirst(args: {
      where: { id: string; type: "LDAP"; enabled: true };
      select: { id: true; name: true; config: true };
    }): Promise<{ id: string; name: string; config: unknown } | null>;
  };
  user: {
    findFirst(args: {
      where:
        { email: string } | { email: { equals: string; mode: "insensitive" } };
      select: typeof USER_SELECT;
    }): Promise<LdapSignInUser | null>;
    update(args: {
      where: { id: string };
      data: {
        name?: string;
        emailVerified?: Date;
        authMethod?: "BOTH" | "SSO";
        password?: null;
      };
    }): Promise<unknown>;
  };
}

/**
 * The NextAuth authorizer for a directory sign-in. It checks the username and
 * password against the chosen directory, then signs in the TestPlanIt user
 * whose email the directory entry carries. When nobody has that email, a
 * directory set to create accounts registers the person; otherwise the
 * sign-in is refused. The password is neither stored nor logged.
 *
 * The session callbacks treat the result as a sign-in through an identity
 * provider, as they do for SAML: the account's sign-in method becomes BOTH,
 * and the second factor follows the rule for all sign-ins.
 */
export function authorizeLdap(
  db: LdapSignInDb,
  deps: {
    /** Creates the account of a person the directory accepted. */
    registerUser?: (person: {
      email: string;
      name: string | null;
      access: LdapDefaultAccess;
    }) => Promise<
      | { user: { id: string; email: string; name: string | null } }
      | { refused: "domain_not_allowed" }
    >;
  } = {}
) {
  return async (
    credentials:
      | Partial<Record<"providerId" | "username" | "password", string>>
      | undefined
  ): Promise<{ id: string; email: string; name: string | null } | null> => {
    const [{ checkRateLimit }, { auditAuthEvent }] = await Promise.all([
      import("~/lib/auth-security"),
      import("~/lib/services/auditLog"),
    ]);
    const providerId = credentials?.providerId?.trim() ?? "";
    const username = credentials?.username?.trim() ?? "";
    const password = credentials?.password ?? "";
    if (!providerId || !username || !password) {
      throw new Error(LDAP_ERRORS.failed);
    }

    // Per address, and per username so that guesses made here cannot lock
    // the person's directory account.
    const ip = getAuditContext()?.ipAddress ?? "unknown";
    const [ipAllowed, userAllowed] = await Promise.all([
      checkRateLimit(`ldap:signin:ip:${ip}`, {
        windowMs: 60_000,
        maxAttempts: 10,
      }),
      checkRateLimit(
        `ldap:signin:user:${providerId}:${username.toLowerCase()}`,
        { windowMs: 5 * 60_000, maxAttempts: 5 }
      ),
    ]);
    if (!ipAllowed || !userAllowed) {
      throw new Error(LDAP_ERRORS.rate_limited);
    }

    const provider = await db.ssoProvider.findFirst({
      where: { id: providerId, type: LDAP_PROVIDER_TYPE, enabled: true },
      select: { id: true, name: true, config: true },
    });
    if (!provider) {
      throw new Error(LDAP_ERRORS.unavailable);
    }
    const auditProvider = `ldap-${provider.name}`;
    const refuse = (
      code: string,
      reason: string,
      user?: { id: string; email: string } | null
    ): Error => {
      auditAuthEvent("LOGIN_FAILED", user?.id ?? null, user?.email ?? "", {
        provider: auditProvider,
        reason,
        username,
      }).catch(console.error);
      return new Error(code);
    };

    let config: LdapDirectoryConfig;
    let provisioning: ReturnType<typeof parseLdapProvisioning>;
    try {
      const stored = await resolveSsoConfig(
        provider.config,
        LDAP_PROVIDER_TYPE
      );
      config = parseLdapConfig(stored);
      provisioning = parseLdapProvisioning(stored);
    } catch (error) {
      console.error(
        `LDAP settings for ${provider.name} cannot be read:`,
        error
      );
      throw refuse(LDAP_ERRORS.unavailable, "ldap_config_unreadable");
    }

    const checked = await authenticateWithLdap(config, username, password);
    if (!checked.ok) {
      if (DIRECTORY_FAULTS.has(checked.reason)) {
        console.error(
          `LDAP sign-in through ${provider.name} failed (${checked.reason}): ${checked.detail}`
        );
        throw refuse(LDAP_ERRORS.unavailable, `ldap_${checked.reason}`);
      }
      throw refuse(LDAP_ERRORS.failed, `ldap_${checked.reason}`);
    }

    const email = checked.person.email;
    if (!email) {
      throw refuse(LDAP_ERRORS.no_email, "ldap_no_email");
    }
    // Emails match case-insensitively; an exact-cased row wins when
    // case-variant duplicates exist.
    const user =
      (await db.user.findFirst({ where: { email }, select: USER_SELECT })) ??
      (await db.user.findFirst({
        where: { email: { equals: email, mode: "insensitive" } },
        select: USER_SELECT,
      }));
    if (!user) {
      if (!provisioning.autoProvisionUsers || !deps.registerUser) {
        throw refuse(LDAP_ERRORS.no_account, "user_not_found");
      }
      const registered = await deps.registerUser({
        email,
        name: checked.person.name,
        access: provisioning.defaultAccess,
      });
      if ("refused" in registered) {
        throw refuse(LDAP_ERRORS.domain_not_allowed, "domain_not_allowed");
      }
      auditAuthEvent(
        "LOGIN",
        registered.user.id,
        registered.user.email,
        { provider: auditProvider, registered: true },
        registered.user.name
      ).catch(console.error);
      return registered.user;
    }
    if (!user.isActive || user.isDeleted) {
      throw refuse(
        LDAP_ERRORS.account_disabled,
        user.isDeleted ? "user_deleted" : "user_inactive",
        user
      );
    }

    // The display name is the user's own once set. The directory vouches for
    // the address, so an unverified one counts as verified.
    const updates: {
      name?: string;
      emailVerified?: Date;
      authMethod?: "BOTH" | "SSO";
      password?: null;
    } = {};
    if (checked.person.name && !user.name?.trim()) {
      updates.name = checked.person.name;
    }
    if (!user.emailVerified) {
      Object.assign(
        updates,
        providerLinkUpdate(user) ?? { emailVerified: new Date() }
      );
    }
    if (Object.keys(updates).length > 0) {
      await db.user.update({ where: { id: user.id }, data: updates });
    }

    auditAuthEvent(
      "LOGIN",
      user.id,
      user.email,
      { provider: auditProvider },
      updates.name ?? user.name
    ).catch(console.error);
    return {
      id: user.id,
      email: user.email,
      name: updates.name ?? user.name,
    };
  };
}
