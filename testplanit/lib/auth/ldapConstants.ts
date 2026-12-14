// Safe to import from the browser: no directory client, no database.

/** NextAuth provider id of the directory (LDAP) sign-in. */
export const LDAP_PROVIDER_ID = "ldap";

/** The SSO provider type that holds a directory's settings. */
export const LDAP_PROVIDER_TYPE = "LDAP";

/**
 * What the sign-in page is told. The first three say nothing about whether
 * the username exists; the rest are only reached once the directory has
 * accepted the password.
 */
export const LDAP_ERRORS = {
  failed: "LDAP_SIGNIN_FAILED",
  rate_limited: "LDAP_RATE_LIMITED",
  unavailable: "LDAP_UNAVAILABLE",
  no_email: "LDAP_NO_EMAIL",
  no_account: "LDAP_NO_ACCOUNT",
  account_disabled: "LDAP_ACCOUNT_DISABLED",
  domain_not_allowed: "LDAP_DOMAIN_NOT_ALLOWED",
} as const;

/** The system access a directory may give the accounts it creates. */
export const LDAP_ACCESS_LEVELS = [
  "NONE",
  "USER",
  "PROJECTADMIN",
  "ADMIN",
] as const;
export type LdapDefaultAccess = (typeof LDAP_ACCESS_LEVELS)[number];
