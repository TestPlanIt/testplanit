/**
 * What a sign-in through a provider (SSO, SAML, LDAP, a magic link) does to
 * the password account it lands on, or null when nothing changes.
 *
 * A confirmed account keeps its password next to the provider. An account
 * whose address was never confirmed was registered by someone who has not
 * shown they own it: the provider's proof takes the account over, and the
 * password that person chose goes.
 */
export function providerLinkUpdate(user: {
  emailVerified: Date | string | null;
  authMethod: string | null;
}):
  | { authMethod: "BOTH" }
  | { authMethod: "SSO"; password: null; emailVerified: Date }
  | null {
  if (user.authMethod !== "INTERNAL" && user.authMethod !== "BOTH") return null;
  if (!user.emailVerified) {
    return { authMethod: "SSO", password: null, emailVerified: new Date() };
  }
  return user.authMethod === "INTERNAL" ? { authMethod: "BOTH" } : null;
}

/**
 * Whether an account must confirm its email address before it may sign in:
 * a password account whose address is still unconfirmed. Accounts from SSO
 * or SCIM are confirmed by their identity provider.
 */
export function needsEmailVerification(user: {
  emailVerified: Date | string | null;
  authMethod: string | null;
}): boolean {
  return (
    !user.emailVerified &&
    (user.authMethod === "INTERNAL" || user.authMethod === null)
  );
}
