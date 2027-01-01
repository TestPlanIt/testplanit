import type { UserPreferences } from "~/zenstack/models";
import { withBasePath } from "~/lib/basePath";
import type { DbClient } from "~/lib/zenstack";
import { compare } from "bcrypt";

// Pre-computed bcrypt hash of a random string (cost=10).
// Used for timing-safe comparison when user does not exist (SECURITY-02).
// This is NOT a secret — it only ensures response time is identical
// for real vs non-existent user login attempts.
const TIMING_DUMMY_HASH =
  "$2b$10$Wy0KFTenXNhZR3MCdXuZFeetEARjKRutTNO7YL6Sk8t38PEq2aNXC";
import jwt from "jsonwebtoken";
import {
  getServerSession,
  type DefaultSession,
  type NextAuthOptions,
  type Session,
} from "next-auth";
import AppleProvider from "next-auth/providers/apple";
import AzureADProvider from "next-auth/providers/azure-ad";
import CredentialsProvider from "next-auth/providers/credentials";
import EmailProvider from "next-auth/providers/email";
import GoogleProvider from "next-auth/providers/google";

import { updateAuditContext } from "~/lib/auditContext";
import { authorizePasskey } from "~/lib/passkey";
import { checkRateLimit } from "~/lib/auth-security";
import {
  authorizePasswordlessComplete,
  isMagicLinkSignInEnabled,
  isPasswordlessDeviceBoundEnabled,
} from "~/lib/passwordless";
import { getCachedSessionUser, touchLastActive } from "~/lib/session-cache";
import { auditAuthEvent } from "~/lib/services/auditLog";
import { isEmailDomainAllowed } from "~/lib/utils/email-domain-validation";
import { isForceSsoEnabled } from "~/lib/utils/force-sso";
import {
  needsEmailVerification,
  providerLinkUpdate,
} from "~/lib/auth/emailVerification";
import { withPrimary } from "~/lib/db/routingContext";
import {
  isLocalCredentialProvider,
  PASSKEY_PROVIDER_ID,
} from "~/lib/auth/providers";
import { signSignInToken, verifySignInToken } from "~/lib/auth/signInTokens";
import { passwordChangedSinceIssue } from "~/lib/auth/sessionInvalidation";
import { resolveSsoConfig } from "~/lib/auth/ssoConfig";
import { db } from "~/server/db";
import { createCustomDbAdapter } from "./auth-adapter";
import { registerMagicLinkUser } from "~/lib/auth/magicLinkRegistration";
import { registerLdapUser } from "~/lib/auth/ldapRegistration";
import { LDAP_PROVIDER_ID, authorizeLdap } from "~/lib/auth/ldapSignIn";
import { authCookies, secureAuthCookiesEnabled } from "~/lib/auth/cookieScope";

/**
 * Helper function to generate Apple client secret from database config
 */
function generateAppleClientSecret(config: any): string | null {
  const privateKey = config.privateKey?.replace(/\\n/g, "\n");

  if (!privateKey || !config.keyId || !config.teamId || !config.clientId) {
    return null;
  }

  const now = Math.floor(Date.now() / 1000);
  const expires = now + 86400 * 180; // 6 months

  const claims = {
    iss: config.teamId,
    iat: now,
    exp: expires,
    aud: "https://appleid.apple.com",
    sub: config.clientId,
  };

  try {
    return jwt.sign(claims, privateKey, {
      algorithm: "ES256",
      keyid: config.keyId,
    });
  } catch (error) {
    console.error("Failed to generate Apple client secret:", error);
    return null;
  }
}

/**
 * Helper function to generate Apple client secret from environment variables
 */
function getAppleClientSecret(): string | null {
  const privateKey = process.env.APPLE_PRIVATE_KEY?.replace(/\\n/g, "\n");

  if (
    !privateKey ||
    !process.env.APPLE_KEY_ID ||
    !process.env.APPLE_TEAM_ID ||
    !process.env.APPLE_CLIENT_ID
  ) {
    return null;
  }

  const now = Math.floor(Date.now() / 1000);
  const expires = now + 86400 * 180; // 6 months

  const claims = {
    iss: process.env.APPLE_TEAM_ID,
    iat: now,
    exp: expires,
    aud: "https://appleid.apple.com",
    sub: process.env.APPLE_CLIENT_ID,
  };

  try {
    return jwt.sign(claims, privateKey, {
      algorithm: "ES256",
      keyid: process.env.APPLE_KEY_ID,
    });
  } catch (error) {
    console.error("Failed to generate Apple client secret:", error);
    return null;
  }
}

/**
 * Module augmentation for `next-auth` types. Allows us to add custom properties to the `session`
 * object and keep type safety.
 *
 * @see https://next-auth.js.org/getting-started/typescript#module-augmentation
 */
declare module "next-auth" {
  interface Session extends DefaultSession {
    user: {
      id: string;
      name?: string | null;
      access?: "USER" | "PROJECTADMIN" | "ADMIN" | "NONE" | undefined | null;
      image?: string | null;
      emailVerified?: Date | null;
      authMethod?: "INTERNAL" | "SSO" | "BOTH" | "SCIM" | null;
      preferences?: UserPreferences;
    } & DefaultSession["user"];
  }
}

/**
 * Module augmentation for `next-auth/jwt` types. Allows us to add custom properties to the JWT
 * token for middleware access control.
 */
declare module "next-auth/jwt" {
  interface JWT {
    access?: "USER" | "PROJECTADMIN" | "ADMIN" | "NONE" | null;
    provider?: string;
    isApi?: boolean;
    twoFactorRequired?: boolean;
    twoFactorVerified?: boolean;
    twoFactorSetupRequired?: boolean;
    passwordChangedAt?: string | null; // ISO string — stored as string for JSON serialization safety
    mustChangePassword?: boolean;
    mustChangePasswordReason?: "admin" | "expired";
  }
}

/**
 * Get dynamic providers from database
 */
async function getDynamicProviders() {
  const providers: any[] = [];

  try {
    // Get all enabled SSO providers from database
    const ssoProviders = await db.ssoProvider.findMany({
      where: { enabled: true },
      select: {
        type: true,
        config: true,
      },
    });

    for (const provider of ssoProviders) {
      let config: Record<string, string> = {};
      if (provider.config) {
        try {
          config = await resolveSsoConfig(provider.config, provider.type);
        } catch (error) {
          console.error(`Failed to read ${provider.type} SSO config:`, error);
          continue;
        }
      }
      if (provider.type === "GOOGLE" && provider.config) {
        if (config.clientId && config.clientSecret) {
          providers.push(
            GoogleProvider({
              clientId: config.clientId,
              clientSecret: config.clientSecret,
              authorization: {
                params: {
                  prompt: "consent",
                  access_type: "offline",
                  response_type: "code",
                },
              },
              allowDangerousEmailAccountLinking: true,
            })
          );
        }
      } else if (provider.type === "APPLE" && provider.config) {
        const clientSecret = generateAppleClientSecret(config);
        if (config.clientId && clientSecret) {
          providers.push(
            AppleProvider({
              clientId: config.clientId,
              clientSecret: clientSecret,
              authorization: {
                params: {
                  scope: "email name",
                  response_mode: "form_post",
                },
              },
              allowDangerousEmailAccountLinking: true,
              checks: [], // Disable all checks due to form_post cookie issues with proxy
            })
          );
        }
      } else if (provider.type === "MICROSOFT" && provider.config) {
        if (config.clientId && config.clientSecret) {
          providers.push(
            AzureADProvider({
              clientId: config.clientId,
              clientSecret: config.clientSecret,
              tenantId: config.tenantId || "common",
              allowDangerousEmailAccountLinking: true,
            })
          );
        }
      } else if (provider.type === "MAGIC_LINK") {
        // Check if email server is configured
        if (
          process.env.EMAIL_SERVER_HOST &&
          process.env.EMAIL_SERVER_PORT &&
          process.env.EMAIL_SERVER_USER &&
          process.env.EMAIL_SERVER_PASSWORD &&
          process.env.EMAIL_FROM
        ) {
          providers.push(
            EmailProvider({
              server: {
                host: process.env.EMAIL_SERVER_HOST,
                port: Number(process.env.EMAIL_SERVER_PORT),
                auth: {
                  user: process.env.EMAIL_SERVER_USER,
                  pass: process.env.EMAIL_SERVER_PASSWORD,
                },
              },
              from: process.env.EMAIL_FROM,
              // Custom sendVerificationRequest that checks user existence
              sendVerificationRequest: async ({
                identifier: email,
                url,
                provider: _provider,
              }) => {
                // Wrap everything in try-catch to ensure we NEVER throw errors
                try {
                  // Check if user exists and is active. Pull
                  // `userPreferences.locale` so the email is rendered
                  // in the recipient's language; fall back to en_US.
                  // Emails match case-insensitively; an exact-cased row
                  // wins when case-variant duplicates exist.
                  const magicLinkUserSelect = {
                    id: true,
                    isActive: true,
                    isDeleted: true,
                    userPreferences: { select: { locale: true } },
                  } as const;
                  const user = await db.user
                    .findUnique({
                      where: { email },
                      select: magicLinkUserSelect,
                    })
                    .then(
                      (found) =>
                        found ??
                        db.user.findFirst({
                          where: {
                            email: { equals: email, mode: "insensitive" },
                          },
                          select: magicLinkUserSelect,
                        })
                    )
                    .catch((err) => {
                      console.error("Database error checking user:", err);
                      return null;
                    });

                  // Only send email if the user exists, is active and is not deleted
                  // This prevents email enumeration attacks
                  if (!user || !user.isActive || user.isDeleted) {
                    // Return successfully without sending email (prevents enumeration)
                    return Promise.resolve();
                  }

                  const { sendMagicLinkEmail } =
                    await import("~/lib/email/magicLink");
                  await sendMagicLinkEmail({
                    to: email,
                    url,
                    locale: user.userPreferences?.locale ?? "en_US",
                  }).catch((err) => {
                    console.error("Error sending magic link email:", err);
                    // Swallow error - we don't want to reveal if email was sent or not
                  });

                  return Promise.resolve();
                } catch (error) {
                  // Catch any errors and log them, but don't throw
                  // This ensures the UI always shows success (prevents enumeration)
                  console.error("Magic Link send error:", error);
                  // Return resolved promise to prevent error from propagating
                  return Promise.resolve();
                }
              },
            })
          );
        }
      }
    }
  } catch (error) {
    console.error("Failed to load dynamic providers:", error);
  }

  return providers;
}

/**
 * Get auth options dynamically
 */
/**
 * The account row a session check decides on. A read that would end the
 * session is repeated on the primary: on a browser GET the first one can come
 * from a read replica that has not yet seen a new or just-changed account.
 */
async function readSessionAccount<
  T extends {
    isActive: boolean;
    isDeleted: boolean;
    emailVerified: Date | string | null;
    authMethod: string | null;
  },
>(read: () => Promise<T | null>): Promise<T | null> {
  const account = await read();
  if (
    account &&
    account.isActive !== false &&
    !account.isDeleted &&
    !needsEmailVerification(account)
  ) {
    return account;
  }
  return withPrimary(read);
}

export async function getAuthOptions(): Promise<NextAuthOptions> {
  const dynamicProviders = await getDynamicProviders();

  return {
    session: {
      strategy: "jwt",
    },
    // Scoped to the path prefix on a shared host; undefined at the root.
    cookies: authCookies(secureAuthCookiesEnabled()),
    pages: {
      // next-auth redirects to these literally, so they carry the prefix.
      signIn: withBasePath("/signin"),
      error: withBasePath("/signin"),
    },
    callbacks: {
      async session({ session, token }) {
        if (session.user) {
          session.user.id = token.sub!;
          session.user.name = token.name as string | undefined;

          const user = await getCachedSessionUser(session.user.id);
          if (user) {
            session.user.name = user.name || undefined;
            session.user.access = user.access || undefined;
            session.user.image = user.image || undefined;
            session.user.emailVerified = user.emailVerified
              ? new Date(user.emailVerified)
              : undefined;
            session.user.authMethod = user.authMethod || undefined;
            session.user.preferences = user.preferences || undefined;

            // Throttled lastActiveAt update (fire-and-forget).
            void touchLastActive(session.user.id, user);
          }

          // ONE query for the mid-session guards below.
          //
          // Both MUST read the database directly rather than the projection from
          // getCachedSessionUser: its 60s TTL would let a stale session outlive a
          // password change (SECURITY-03) or a deactivation. That requirement is
          // unchanged — this is still an uncached read on every session check.
          //
          // What changed is that these were two separate findUnique calls
          // against the SAME row, which made them the two highest-count queries
          // on the instance (14.0M calls each, 8/s apiece, together 16% of all
          // query volume). Selecting both columns at once halves that without
          // weakening either guard. passwordChangedAt is now fetched even for
          // auth methods that ignore it, which costs one extra column on a
          // primary-key lookup and saves a whole round trip.
          const freshUser = await readSessionAccount(() =>
            db.user.findUnique({
              where: { id: session.user.id },
              select: {
                passwordChangedAt: true,
                isActive: true,
                isDeleted: true,
                emailVerified: true,
                authMethod: true,
              },
            })
          );

          // SECURITY-03: password changed after this JWT was issued. Only
          // meaningful for credential-based users (SECURITY-04). Evaluated
          // FIRST so its invalidation short-circuits before anything below.
          if (user?.authMethod === "INTERNAL" || user?.authMethod === "BOTH") {
            // A token with no timestamp was issued before the user's first-ever
            // change (nothing stamps passwordChangedAt at account creation), so
            // it counts as older than any DB value — see passwordChangedSinceIssue.
            if (
              passwordChangedSinceIssue(
                freshUser?.passwordChangedAt,
                token.passwordChangedAt
              )
            ) {
              // Password was changed after this JWT was issued — invalidate session.
              // Return empty session to force re-authentication.
              // Cast required: NextAuth types don't allow empty session, but
              // returning {} effectively invalidates the session client-side.
              return {} as Session;
            }
          }

          // Mid-session guard, across ALL authMethods — credential, SSO, and
          // identity-source-provisioned users alike: the account was deactivated
          // or deleted, or its row is gone.
          if (
            !freshUser ||
            freshUser.isActive === false ||
            freshUser.isDeleted
          ) {
            return {} as Session;
          }

          // A session from before sign-in required a confirmed address.
          if (freshUser && needsEmailVerification(freshUser)) {
            return {} as Session;
          }

          // enrich audit-context ALS frame with resolved
          // identity so every downstream audit emission in this request
          // picks up userId/userEmail/userName without per-route
          // boilerplate. No-op when the request is not wrapped in
          // withAuditContext / withActionAuditContext (Bearer-token routes
          // handle enrichment themselves — see Plan 02 via
          // enrichFromApiAuth). Placed AFTER the SECURITY-03
          // invalidation short-circuit so we never enrich a session that
          // will be thrown away.
          updateAuditContext({
            userId: session.user.id,
            userEmail: session.user.email ?? undefined,
            userName: session.user.name ?? undefined,
          });

          // Expose mustChangePasswordReason from JWT in session for UI display
          (session as any).mustChangePasswordReason =
            token.mustChangePasswordReason;
        }
        return session;
      },
      async signIn({ user, account }) {
        // For OAuth/SSO sign-ins
        if (!isLocalCredentialProvider(account?.provider)) {
          // Accounts are matched by address: a profile without one matches none.
          if (!user.email) {
            auditAuthEvent("LOGIN_FAILED", null, "", {
              reason: "no_email",
              provider: account?.provider,
            }).catch(console.error);
            return false;
          }
          // First check if user exists by email (not by ID, since ID might not
          // exist yet). Emails match case-insensitively; an exact-cased row
          // wins when case-variant duplicates exist.
          const signInUserSelect = {
            id: true,
            authMethod: true,
            emailVerified: true,
            isActive: true,
            isDeleted: true,
            email: true,
            name: true,
          } as const;
          const dbUser = user.email
            ? ((await db.user.findUnique({
                where: { email: user.email },
                select: signInUserSelect,
              })) ??
              (await db.user.findFirst({
                where: {
                  email: { equals: user.email, mode: "insensitive" },
                },
                select: signInUserSelect,
              })))
            : null;

          // Prevent inactive and deleted users from signing in
          if (dbUser && (!dbUser.isActive || dbUser.isDeleted)) {
            // Audit failed login - inactive or deleted user
            auditAuthEvent("LOGIN_FAILED", dbUser.id, user.email || "", {
              reason: dbUser.isDeleted ? "user_deleted" : "user_inactive",
              provider: account?.provider,
            }).catch(console.error);
            // Add delay for timing attack protection (make it look like we're processing)
            if (account?.provider === "email") {
              await new Promise((resolve) => setTimeout(resolve, 3000));
            }
            return false;
          }

          // Magic Link (email provider) should ONLY allow existing users to sign in
          if (account?.provider === "email" && !dbUser) {
            // Audit failed login - user not found via magic link
            auditAuthEvent("LOGIN_FAILED", null, user.email || "", {
              reason: "user_not_found",
              provider: "email",
            }).catch(console.error);
            // Add delay for timing attack protection
            await new Promise((resolve) => setTimeout(resolve, 3000));
            return false; // Reject sign-in if user doesn't exist
          }

          // For other OAuth providers (Google, Apple, Microsoft), if this is a new user, check domain restrictions
          if (!dbUser && user.email) {
            const isDomainAllowed = await isEmailDomainAllowed(user.email);
            if (!isDomainAllowed) {
              // Audit failed login - domain not allowed
              auditAuthEvent("LOGIN_FAILED", null, user.email, {
                reason: "domain_not_allowed",
                provider: account?.provider,
              }).catch(console.error);
              return false; // Reject sign-in if domain is not allowed
            }
          }

          if (!dbUser) {
            const registrationSettings =
              await db.registrationSettings.findFirst({
                select: { allowOpenRegistration: true },
              });
            if (!(registrationSettings?.allowOpenRegistration ?? true)) {
              return false;
            }
          }

          if (dbUser) {
            // INTERNAL becomes BOTH, or SSO without its password when the
            // address was never confirmed; SSO and BOTH stay.
            const linkUpdate = providerLinkUpdate(dbUser);
            if (linkUpdate) {
              await db.user.update({
                where: { id: dbUser.id },
                data: linkUpdate,
              });
            }
            // Audit successful OAuth/SSO login
            auditAuthEvent(
              "LOGIN",
              dbUser.id,
              dbUser.email,
              { provider: account?.provider },
              dbUser.name
            ).catch(console.error);
          } else {
            // New user via OAuth - will be created by adapter
            // Audit will happen when user is created via Prisma extension
          }

          return true;
        }

        // For credentials provider, check by user ID
        const dbUser = await db.user.findUnique({
          where: { id: user.id },
          select: {
            authMethod: true,
            isActive: true,
            isDeleted: true,
            email: true,
          },
        });

        // Prevent inactive and deleted users from signing in
        if (dbUser && (!dbUser.isActive || dbUser.isDeleted)) {
          // Already audited in authorize function
          return false;
        }

        // For credentials provider, always allow (already checked and audited in authorize function)
        return true;
      },
      async jwt({ token, account, trigger, session }) {
        // Persist the OAuth account info in the token right after sign in
        if (account) {
          token.provider = account.provider;
        }

        // Two-factor claims are never taken from a session update: the browser
        // controls that payload. The routes that check the code set them.

        // Handle session update to clear mustChangePassword after force-change
        // flow. Deliberately falls through to the DB refresh below: the
        // force-change route also stamped passwordChangedAt, and the session
        // that just changed its password must carry the new timestamp or the
        // SECURITY-03 guard signs it out on its next request.
        if (trigger === "update" && session?.mustChangePasswordCleared) {
          token.mustChangePassword = false;
          token.mustChangePasswordReason = undefined;
        }

        // Fetch and store user access level and isApi flag in JWT for middleware access control
        // Fetch on sign in, explicit update, or if access is missing (for existing tokens)
        if (account || trigger === "update" || !token.access) {
          const user = await db.user.findUnique({
            where: { id: token.sub },
            select: {
              access: true,
              isApi: true,
              twoFactorEnabled: true,
              passwordChangedAt: true,
              mustChangePassword: true,
            },
          });
          if (user) {
            token.access = user.access;
            token.isApi = user.isApi;
            token.passwordChangedAt =
              user.passwordChangedAt?.toISOString() ?? null;
            token.mustChangePassword = user.mustChangePassword ?? false;
          }

          // Determine mustChangePasswordReason when flag is set
          if (user?.mustChangePassword) {
            token.mustChangePasswordReason = "admin"; // default
            if (user.passwordChangedAt) {
              const regSettings = await db.registrationSettings.findFirst({
                select: { passwordExpirationDays: true },
              });
              if (regSettings && regSettings.passwordExpirationDays > 0) {
                const expiresAt = new Date(
                  user.passwordChangedAt.getTime() +
                    regSettings.passwordExpirationDays * 24 * 60 * 60 * 1000
                );
                if (new Date() > expiresAt) {
                  token.mustChangePasswordReason = "expired";
                }
              }
            }
          } else {
            token.mustChangePasswordReason = undefined;
          }

          // Check if 2FA verification is required for SSO logins
          if (account && !isLocalCredentialProvider(account.provider)) {
            const registrationSettings =
              await db.registrationSettings.findFirst();
            if (registrationSettings?.force2FAAllLogins) {
              // Check if user has 2FA enabled
              if (user?.twoFactorEnabled) {
                // User has 2FA, mark as needing verification
                token.twoFactorRequired = true;
                token.twoFactorVerified = false;
              } else {
                // User doesn't have 2FA set up, mark as needing setup
                token.twoFactorSetupRequired = true;
              }
            }
          }
        }

        return token;
      },
    },
    adapter: createCustomDbAdapter(db),
    providers: [
      CredentialsProvider({
        credentials: {
          email: { type: "email" },
          password: { type: "password" },
          twoFactorToken: { type: "text" },
          pendingAuthToken: { type: "text" },
        },
        authorize: authorize(db),
      }),
      // Device-bound passwordless completion (PASSWORDLESS_DEVICE_BOUND).
      // Exchanges a PendingAuth row (verifier cookie + emailed linkToken or
      // relay code) for a session; token consumption happens only here, never
      // on the emailed link's GET, so scanner prefetch cannot burn the link.
      ...(isPasswordlessDeviceBoundEnabled()
        ? [
            CredentialsProvider({
              id: "passwordless-complete",
              name: "Passwordless",
              credentials: {
                pendingId: { type: "text" },
                linkToken: { type: "text" },
                code: { type: "text" },
              },
              // Off while Magic Link is turned off in Admin → Authentication,
              // including for sign-ins requested before it was.
              authorize: async (credentials: any, req: any) =>
                (await isMagicLinkSignInEnabled(db))
                  ? authorizePasswordlessComplete(db, {
                      registerUnknownEmail: registerMagicLinkUser(db),
                    })(credentials, req)
                  : null,
            }),
          ]
        : []),
      // Passkey (WebAuthn) sign-in. The authorizer refuses while passkeys
      // are switched off or Force SSO is on, so the provider is always listed.
      CredentialsProvider({
        id: PASSKEY_PROVIDER_ID,
        name: "Passkey",
        credentials: {
          response: { type: "text" },
          challengeToken: { type: "text" },
        },
        authorize: authorizePasskey(db),
      }),
      // Directory (LDAP) sign-in. The authorizer refuses unless the named
      // directory is configured and switched on, so the provider is always
      // listed. The session callbacks treat it as an identity provider.
      CredentialsProvider({
        id: LDAP_PROVIDER_ID,
        name: "LDAP",
        credentials: {
          providerId: { type: "text" },
          username: { type: "text" },
          password: { type: "password" },
        },
        authorize: authorizeLdap(db, { registerUser: registerLdapUser(db) }),
      }),
      // Dynamic providers from database
      ...dynamicProviders,
      // Fallback Google OAuth Provider from environment variables (for backward compatibility)
      // Only used if not configured in database
      ...(process.env.GOOGLE_CLIENT_ID &&
      process.env.GOOGLE_CLIENT_SECRET &&
      !dynamicProviders.some((p) => p.id === "google")
        ? [
            GoogleProvider({
              clientId: process.env.GOOGLE_CLIENT_ID,
              clientSecret: process.env.GOOGLE_CLIENT_SECRET,
              authorization: {
                params: {
                  prompt: "consent",
                  access_type: "offline",
                  response_type: "code",
                },
              },
              allowDangerousEmailAccountLinking: true,
            }),
          ]
        : []),
      // Fallback Apple OAuth Provider from environment variables
      // Only used if not configured in database
      ...(process.env.APPLE_CLIENT_ID &&
      process.env.APPLE_TEAM_ID &&
      process.env.APPLE_KEY_ID &&
      process.env.APPLE_PRIVATE_KEY &&
      !dynamicProviders.some((p) => p.id === "apple")
        ? [
            AppleProvider({
              clientId: process.env.APPLE_CLIENT_ID,
              clientSecret: getAppleClientSecret() || "",
              authorization: {
                params: {
                  scope: "email name",
                  response_mode: "form_post",
                },
              },
              allowDangerousEmailAccountLinking: true,
              checks: [], // Disable all checks due to form_post cookie issues with proxy
            }),
          ]
        : []),
      // Fallback Microsoft/Azure AD Provider from environment variables
      // Only used if not configured in database
      ...(process.env.AZURE_AD_CLIENT_ID &&
      process.env.AZURE_AD_CLIENT_SECRET &&
      !dynamicProviders.some((p) => p.id === "azure-ad")
        ? [
            AzureADProvider({
              clientId: process.env.AZURE_AD_CLIENT_ID,
              clientSecret: process.env.AZURE_AD_CLIENT_SECRET,
              tenantId: process.env.AZURE_AD_TENANT_ID || "common",
              allowDangerousEmailAccountLinking: true,
            }),
          ]
        : []),
    ] as any[],
  };
}

/**
 * Static auth options for backward compatibility
 * This is deprecated and will be removed in future versions
 */
export const authOptions: NextAuthOptions = {
  session: {
    strategy: "jwt",
  },
  cookies: authCookies(secureAuthCookiesEnabled()),
  pages: {
    signIn: withBasePath("/signin"),
    error: withBasePath("/signin"),
  },
  callbacks: {
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.sub!;
        session.user.name = token.name as string | undefined;

        const user = await getCachedSessionUser(session.user.id);
        if (user) {
          session.user.name = user.name || undefined;
          session.user.access = user.access || undefined;
          session.user.image = user.image || undefined;
          session.user.emailVerified = user.emailVerified
            ? new Date(user.emailVerified)
            : undefined;
          session.user.authMethod = user.authMethod || undefined;
          session.user.preferences = user.preferences || undefined;

          // Throttled lastActiveAt update (fire-and-forget).
          void touchLastActive(session.user.id, user);
        }

        // ONE query for the mid-session guards below.
        //
        // Both MUST read the database directly rather than the projection from
        // getCachedSessionUser: its 60s TTL would let a stale session outlive a
        // password change (SECURITY-03) or a deactivation. That requirement is
        // unchanged — this is still an uncached read on every session check.
        //
        // What changed is that these were two separate findUnique calls against
        // the SAME row. This callback runs on every getServerSession() across
        // ~176 call sites, which made them the two highest-count queries on the
        // instance (14.0M calls each, 8/s apiece, together 16% of all query
        // volume). Selecting both columns at once halves that without weakening
        // either guard. passwordChangedAt is now fetched even for auth methods
        // that ignore it, which costs one extra column on a primary-key lookup
        // and saves a whole round trip.
        const freshUser = await readSessionAccount(() =>
          db.user.findUnique({
            where: { id: session.user.id },
            select: {
              passwordChangedAt: true,
              isActive: true,
              isDeleted: true,
              emailVerified: true,
              authMethod: true,
            },
          })
        );

        // SECURITY-03: password changed after this JWT was issued. Only
        // meaningful for credential-based users (SECURITY-04). Evaluated FIRST
        // so its invalidation short-circuits before anything below.
        if (user?.authMethod === "INTERNAL" || user?.authMethod === "BOTH") {
          // A token with no timestamp was issued before the user's first-ever
          // change (nothing stamps passwordChangedAt at account creation), so
          // it counts as older than any DB value — see passwordChangedSinceIssue.
          if (
            passwordChangedSinceIssue(
              freshUser?.passwordChangedAt,
              token.passwordChangedAt
            )
          ) {
            // Password was changed after this JWT was issued — invalidate session.
            // Return empty session to force re-authentication.
            // Cast required: NextAuth types don't allow empty session, but
            // returning {} effectively invalidates the session client-side.
            return {} as Session;
          }
        }

        // Mid-session guard, across ALL authMethods — credential, SSO, and
        // identity-source-provisioned users alike: the account was deactivated
        // or deleted, or its row is gone.
        if (!freshUser || freshUser.isActive === false || freshUser.isDeleted) {
          return {} as Session;
        }

        // A session from before sign-in required a confirmed address.
        if (freshUser && needsEmailVerification(freshUser)) {
          return {} as Session;
        }

        // enrich audit-context ALS frame with resolved
        // identity so every downstream audit emission in this request
        // picks up userId/userEmail/userName without per-route
        // boilerplate. No-op when the request is not wrapped in
        // withAuditContext / withActionAuditContext (Bearer-token routes
        // handle enrichment themselves — see Plan 02 via
        // enrichFromApiAuth). Placed AFTER the SECURITY-03
        // invalidation short-circuit so we never enrich a session that
        // will be thrown away.
        updateAuditContext({
          userId: session.user.id,
          userEmail: session.user.email ?? undefined,
          userName: session.user.name ?? undefined,
        });

        // Expose mustChangePasswordReason from JWT in session for UI display
        (session as any).mustChangePasswordReason =
          token.mustChangePasswordReason;
      }
      return session;
    },
    async signIn({ user, account }) {
      // For OAuth/SSO sign-ins
      if (!isLocalCredentialProvider(account?.provider)) {
        // Accounts are matched by address: a profile without one matches none.
        if (!user.email) {
          auditAuthEvent("LOGIN_FAILED", null, "", {
            reason: "no_email",
            provider: account?.provider,
          }).catch(console.error);
          return false;
        }
        // First check if user exists by email (not by ID, since ID might not
        // exist yet). Emails match case-insensitively; an exact-cased row
        // wins when case-variant duplicates exist.
        const signInUserSelect = {
          id: true,
          authMethod: true,
          emailVerified: true,
          isActive: true,
          isDeleted: true,
          email: true,
          twoFactorEnabled: true,
        } as const;
        const dbUser = user.email
          ? ((await db.user.findUnique({
              where: { email: user.email },
              select: signInUserSelect,
            })) ??
            (await db.user.findFirst({
              where: {
                email: { equals: user.email, mode: "insensitive" },
              },
              select: signInUserSelect,
            })))
          : null;

        // Prevent inactive and deleted users from signing in
        if (dbUser && (!dbUser.isActive || dbUser.isDeleted)) {
          // Add delay for timing attack protection (make it look like we're processing)
          if (account?.provider === "email") {
            await new Promise((resolve) => setTimeout(resolve, 3000));
          }
          return false;
        }

        // Magic Link (email provider) should ONLY allow existing users to sign in
        if (account?.provider === "email" && !dbUser) {
          // Add delay for timing attack protection
          await new Promise((resolve) => setTimeout(resolve, 3000));
          return false; // Reject sign-in if user doesn't exist
        }

        // For other OAuth providers (Google, Apple, Microsoft), if this is a new user, check domain restrictions
        if (!dbUser && user.email) {
          const isDomainAllowed = await isEmailDomainAllowed(user.email);
          if (!isDomainAllowed) {
            return false; // Reject sign-in if domain is not allowed
          }
        }

        if (!dbUser) {
          const regSettings = await db.registrationSettings.findFirst({
            select: { allowOpenRegistration: true },
          });
          if (!(regSettings?.allowOpenRegistration ?? true)) {
            return false;
          }
        }

        if (dbUser) {
          // INTERNAL becomes BOTH, or SSO without its password when the
          // address was never confirmed; SSO and BOTH stay.
          const linkUpdate = providerLinkUpdate(dbUser);
          if (linkUpdate) {
            await db.user.update({
              where: { id: dbUser.id },
              data: linkUpdate,
            });
          }
        }

        // Check if 2FA is required for all logins (including SSO)
        const registrationSettings = await db.registrationSettings.findFirst();
        if (registrationSettings?.force2FAAllLogins && dbUser) {
          // Store 2FA requirement in a cookie that the callback will check
          // This will be handled by the callback route
        }

        return true;
      }

      // For credentials provider, check by user ID
      const dbUser = await db.user.findUnique({
        where: { id: user.id },
        select: {
          authMethod: true,
          isActive: true,
          isDeleted: true,
          email: true,
        },
      });

      // Prevent inactive and deleted users from signing in
      if (dbUser && (!dbUser.isActive || dbUser.isDeleted)) {
        return false;
      }

      // For credentials provider, always allow (already checked in authorize function)
      return true;
    },
    async jwt({ token, account, trigger, session }) {
      // Persist the OAuth account info in the token right after sign in
      if (account) {
        token.provider = account.provider;
      }

      // Two-factor claims are never taken from a session update: the browser
      // controls that payload. The routes that check the code set them.

      // Handle session update to clear mustChangePassword after force-change
      // flow. Deliberately falls through to the DB refresh below: the
      // force-change route also stamped passwordChangedAt, and the session
      // that just changed its password must carry the new timestamp or the
      // SECURITY-03 guard signs it out on its next request.
      if (trigger === "update" && session?.mustChangePasswordCleared) {
        token.mustChangePassword = false;
        token.mustChangePasswordReason = undefined;
      }

      // Fetch and store user access level and isApi flag in JWT for middleware access control
      // Fetch on sign in, explicit update, or if access is missing (for existing tokens)
      if (account || trigger === "update" || !token.access) {
        const user = await db.user.findUnique({
          where: { id: token.sub },
          select: {
            access: true,
            isApi: true,
            twoFactorEnabled: true,
            passwordChangedAt: true,
            mustChangePassword: true,
          },
        });
        if (user) {
          token.access = user.access;
          token.isApi = user.isApi;
          token.passwordChangedAt =
            user.passwordChangedAt?.toISOString() ?? null;
          token.mustChangePassword = user.mustChangePassword ?? false;
        }

        // Determine mustChangePasswordReason when flag is set
        if (user?.mustChangePassword) {
          token.mustChangePasswordReason = "admin"; // default
          if (user.passwordChangedAt) {
            const regSettings = await db.registrationSettings.findFirst({
              select: { passwordExpirationDays: true },
            });
            if (regSettings && regSettings.passwordExpirationDays > 0) {
              const expiresAt = new Date(
                user.passwordChangedAt.getTime() +
                  regSettings.passwordExpirationDays * 24 * 60 * 60 * 1000
              );
              if (new Date() > expiresAt) {
                token.mustChangePasswordReason = "expired";
              }
            }
          }
        } else {
          token.mustChangePasswordReason = undefined;
        }

        // Check if 2FA verification is required for SSO logins
        if (account && !isLocalCredentialProvider(account.provider)) {
          const registrationSettings =
            await db.registrationSettings.findFirst();
          if (registrationSettings?.force2FAAllLogins) {
            // Check if user has 2FA enabled
            if (user?.twoFactorEnabled) {
              // User has 2FA, mark as needing verification
              token.twoFactorRequired = true;
              token.twoFactorVerified = false;
            } else {
              // User doesn't have 2FA set up, mark as needing setup
              token.twoFactorSetupRequired = true;
            }
          }
        }
      }

      return token;
    },
  },
  adapter: createCustomDbAdapter(db),
  providers: [
    CredentialsProvider({
      credentials: {
        email: { type: "email" },
        password: { type: "password" },
        twoFactorToken: { type: "text" },
        pendingAuthToken: { type: "text" },
      },
      authorize: authorize(db),
    }),
    // Fallback providers from environment variables
    ...(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
      ? [
          GoogleProvider({
            clientId: process.env.GOOGLE_CLIENT_ID,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET,
            authorization: {
              params: {
                prompt: "consent",
                access_type: "offline",
                response_type: "code",
              },
            },
            allowDangerousEmailAccountLinking: true,
          }),
        ]
      : []),
    ...(process.env.APPLE_CLIENT_ID &&
    process.env.APPLE_TEAM_ID &&
    process.env.APPLE_KEY_ID &&
    process.env.APPLE_PRIVATE_KEY
      ? [
          AppleProvider({
            clientId: process.env.APPLE_CLIENT_ID,
            clientSecret: getAppleClientSecret() || "",
            authorization: {
              params: {
                scope: "email name",
                response_mode: "form_post",
              },
            },
            allowDangerousEmailAccountLinking: true,
            checks: ["state"], // Disable PKCE for Apple Sign In with form_post
          }),
        ]
      : []),
  ] as any[],
};

const TOO_MANY_2FA_ATTEMPTS = "Too many 2FA attempts";

function authorize(db: DbClient) {
  return async (
    credentials:
      | Record<
          "email" | "password" | "twoFactorToken" | "pendingAuthToken",
          string
        >
      | undefined
  ) => {
    if (!credentials) throw new Error("Missing credentials");

    // Force SSO disables password sign-in
    if (await isForceSsoEnabled()) {
      auditAuthEvent("LOGIN_FAILED", null, credentials.email || "unknown", {
        reason: "force_sso",
        provider: "credentials",
      }).catch(console.error);
      return null;
    }

    // Handle 2FA completion flow
    if (credentials.pendingAuthToken && credentials.twoFactorToken) {
      try {
        const pendingAuth = verifySignInToken<{
          userId: string;
          email: string;
          twoFactorPending: boolean;
        }>("two-factor-pending", credentials.pendingAuthToken);

        if (!pendingAuth?.twoFactorPending) {
          throw new Error("Invalid pending auth token");
        }

        // Five codes a minute per user. The pending token can be replayed for
        // its five minutes, so without a limit a six-digit code falls to
        // guessing. Shares its budget with /api/auth/two-factor/verify, so the
        // two ways in cannot be alternated for more guesses.
        if (
          !(await checkRateLimit(`2fa-verify:${pendingAuth.userId}`, {
            windowMs: 60000,
            maxAttempts: 5,
          }))
        ) {
          auditAuthEvent(
            "LOGIN_FAILED",
            pendingAuth.userId,
            pendingAuth.email,
            { reason: "2fa_rate_limited", provider: "credentials" }
          ).catch(console.error);
          throw new Error(TOO_MANY_2FA_ATTEMPTS);
        }

        const user = await db.user.findUnique({
          where: { id: pendingAuth.userId },
          select: {
            id: true,
            email: true,
            name: true,
            twoFactorEnabled: true,
            twoFactorSecret: true,
            twoFactorBackupCodes: true,
          },
        });

        if (!user || !user.twoFactorEnabled || !user.twoFactorSecret) {
          throw new Error("Invalid 2FA state");
        }

        // Verify TOTP token - dynamic import to avoid circular deps
        const {
          verifyTOTP,
          decryptSecret,
          encryptSecret,
          isLegacyEncryption,
          verifyBackupCode,
        } = await import("~/lib/two-factor");
        const secret = decryptSecret(user.twoFactorSecret);

        // Opportunistically upgrade legacy (v1 / XOR) records to v2 / AES-256-GCM
        // on the login path. Best-effort: a failure here must not block login.
        if (isLegacyEncryption(user.twoFactorSecret)) {
          try {
            const upgraded = encryptSecret(secret);
            await db.user.update({
              where: { id: user.id },
              data: { twoFactorSecret: upgraded },
            });
          } catch (err) {
            console.error(
              "Failed to upgrade legacy 2FA secret for user",
              user.id,
              err
            );
          }
        }

        let verified = await verifyTOTP(credentials.twoFactorToken, secret);

        // Try backup code if TOTP failed
        if (!verified && user.twoFactorBackupCodes) {
          const hashedCodes = JSON.parse(user.twoFactorBackupCodes) as string[];
          const codeIndex = verifyBackupCode(
            credentials.twoFactorToken,
            hashedCodes
          );
          if (codeIndex !== -1) {
            verified = true;
            // Remove used backup code
            hashedCodes.splice(codeIndex, 1);
            await db.user.update({
              where: { id: user.id },
              data: { twoFactorBackupCodes: JSON.stringify(hashedCodes) },
            });
          }
        }

        if (!verified) {
          auditAuthEvent("LOGIN_FAILED", user.id, user.email, {
            reason: "invalid_2fa_token",
            provider: "credentials",
          }).catch(console.error);
          throw new Error("Invalid 2FA code");
        }

        // Audit successful login with 2FA
        auditAuthEvent(
          "LOGIN",
          user.id,
          user.email,
          { provider: "credentials", twoFactor: true },
          user.name
        ).catch(console.error);

        return {
          id: user.id,
          email: user.email,
          name: user.name,
        };
      } catch (error) {
        if (
          error instanceof Error &&
          (error.message === "Invalid 2FA code" ||
            error.message === TOO_MANY_2FA_ATTEMPTS)
        ) {
          throw error;
        }
        throw new Error("2FA verification failed");
      }
    }

    if (!credentials.email || typeof credentials.email !== "string")
      throw new Error('"email" is required in credentials');
    if (!credentials.password || typeof credentials.password !== "string")
      throw new Error('"password" is required in credentials');
    // Emails match case-insensitively; an exact-cased row wins when
    // case-variant duplicates exist (so each keeps its own password).
    const credentialsUserSelect = {
      id: true,
      email: true,
      name: true,
      password: true,
      isActive: true,
      isDeleted: true,
      twoFactorEnabled: true,
      authMethod: true,
      failedLoginAttempts: true,
      lockedUntil: true,
      passwordChangedAt: true,
      emailVerified: true,
    } as const;
    const maybeUser =
      (await db.user.findFirst({
        where: { email: credentials.email },
        select: credentialsUserSelect,
      })) ??
      (await db.user.findFirst({
        where: { email: { equals: credentials.email, mode: "insensitive" } },
        select: credentialsUserSelect,
      }));

    if (!maybeUser?.password) {
      // SECURITY-02: Run dummy bcrypt compare to prevent timing-based account enumeration.
      // This ensures the response time is indistinguishable from a real-user attempt.
      await compare(credentials.password, TIMING_DUMMY_HASH);
      auditAuthEvent("LOGIN_FAILED", null, credentials.email, {
        reason: "user_not_found",
      }).catch(console.error);
      return null;
    }
    // Check that the account is active and not deleted
    if (!maybeUser.isActive || maybeUser.isDeleted) {
      // Audit failed login - inactive or deleted user
      auditAuthEvent("LOGIN_FAILED", maybeUser.id, credentials.email, {
        reason: maybeUser.isDeleted ? "user_deleted" : "user_inactive",
      }).catch(console.error);
      return null;
    }

    // SECURITY-01 + SECURITY-04: Check account lockout (only for credential-based users)
    const isCredentialUser =
      maybeUser.authMethod === "INTERNAL" || maybeUser.authMethod === "BOTH";

    if (isCredentialUser && maybeUser.lockedUntil) {
      const now = new Date();
      if (maybeUser.lockedUntil > now) {
        // Account is still locked — return generic null (don't reveal lock status)
        auditAuthEvent("LOGIN_FAILED", maybeUser.id, credentials.email, {
          reason: "account_locked",
          lockedUntil: maybeUser.lockedUntil.toISOString(),
        }).catch(console.error);
        return null;
      }
      // Lock has expired — will be cleared on successful login below
    }

    // verify the input password with stored hash
    const isValid = await compare(credentials.password, maybeUser.password);
    if (!isValid) {
      if (isCredentialUser) {
        // SECURITY-01: Atomically increment failed login counter
        const settings = await db.registrationSettings.findFirst({
          select: { lockoutThreshold: true, lockoutDurationMinutes: true },
        });
        const threshold = settings?.lockoutThreshold ?? 5;
        const durationMinutes = settings?.lockoutDurationMinutes ?? 15;
        const newCount = maybeUser.failedLoginAttempts + 1;
        const shouldLock = newCount >= threshold;
        const newLockedUntil = shouldLock
          ? new Date(Date.now() + durationMinutes * 60 * 1000)
          : null;

        await db.user.update({
          where: { id: maybeUser.id },
          data: {
            failedLoginAttempts: { increment: 1 },
            ...(newLockedUntil ? { lockedUntil: newLockedUntil } : {}),
          },
        });

        if (shouldLock) {
          auditAuthEvent("ACCOUNT_LOCKED", maybeUser.id, credentials.email, {
            failedAttempts: newCount,
            lockedUntil: newLockedUntil!.toISOString(),
          }).catch(console.error);
        }
      }

      auditAuthEvent("LOGIN_FAILED", maybeUser.id, credentials.email, {
        reason: "invalid_password",
      }).catch(console.error);
      return null;
    }

    // SECURITY-01: Reset lockout state on successful login
    if (
      isCredentialUser &&
      (maybeUser.failedLoginAttempts > 0 || maybeUser.lockedUntil)
    ) {
      const wasLocked =
        maybeUser.lockedUntil && maybeUser.lockedUntil > new Date();
      await db.user.update({
        where: { id: maybeUser.id },
        data: { failedLoginAttempts: 0, lockedUntil: null },
      });
      if (wasLocked) {
        auditAuthEvent("ACCOUNT_UNLOCKED", maybeUser.id, credentials.email, {
          reason: "successful_login",
        }).catch(console.error);
      }
    }

    // Checked after the password, so it reveals nothing to someone without
    // it. The sign-in page sends the user on to verify the address.
    if (needsEmailVerification(maybeUser)) {
      auditAuthEvent("LOGIN_FAILED", maybeUser.id, credentials.email, {
        reason: "email_not_verified",
      }).catch(console.error);
      throw new Error("EMAIL_NOT_VERIFIED");
    }

    // POLICY-04: Check password expiration
    if (isCredentialUser && maybeUser.passwordChangedAt) {
      const registrationSettingsForExpiry =
        await db.registrationSettings.findFirst({
          select: { passwordExpirationDays: true },
        });
      const expirationDays =
        registrationSettingsForExpiry?.passwordExpirationDays ?? 0;
      if (expirationDays > 0) {
        const expiresAt = new Date(
          maybeUser.passwordChangedAt.getTime() +
            expirationDays * 24 * 60 * 60 * 1000
        );
        if (new Date() > expiresAt) {
          // Password has expired — set mustChangePassword flag
          await db.user.update({
            where: { id: maybeUser.id },
            data: { mustChangePassword: true },
          });
        }
      }
    }

    // Check system 2FA settings
    const registrationSettings = await db.registrationSettings.findFirst();
    const force2FANonSSO =
      registrationSettings?.force2FANonSSO ||
      registrationSettings?.force2FAAllLogins ||
      false;

    // Check if 2FA is enabled for this user
    if (maybeUser.twoFactorEnabled) {
      // Generate a pending auth token for 2FA verification
      const pendingAuthToken = signSignInToken(
        "two-factor-pending",
        {
          userId: maybeUser.id,
          email: maybeUser.email,
          twoFactorPending: true,
        },
        { expiresIn: "5m" }
      );
      // Throw error with pending token - frontend will catch this
      throw new Error(`2FA_REQUIRED:${pendingAuthToken}`);
    }

    // If 2FA is required by system settings but user hasn't set it up
    if (force2FANonSSO && !maybeUser.twoFactorEnabled) {
      // Generate a setup required token - frontend will redirect to setup
      const setupRequiredToken = signSignInToken(
        "two-factor-setup",
        {
          userId: maybeUser.id,
          email: maybeUser.email,
          twoFactorSetupRequired: true,
        },
        { expiresIn: "10m" }
      );
      throw new Error(`2FA_SETUP_REQUIRED:${setupRequiredToken}`);
    }

    // Audit successful login
    auditAuthEvent(
      "LOGIN",
      maybeUser.id,
      maybeUser.email,
      { provider: "credentials" },
      maybeUser.name
    ).catch(console.error);
    return {
      id: maybeUser.id,
      email: maybeUser.email,
      name: maybeUser.name,
    };
  };
}

/**
 * Wrapper for `getServerSession` so that you don't need to import the `authOptions` in every file.
 *
 * @see https://next-auth.js.org/configuration/nextjs
 */
export const getServerAuthSession = () => getServerSession(authOptions);
