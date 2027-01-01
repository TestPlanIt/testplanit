import NextAuth, { getServerSession, type AuthOptions } from "next-auth";
import { cookies } from "next/headers";
import {
  extractAuditContextFromHeaders,
  runWithAuditContext,
} from "~/lib/auditContext";
import { pendingSignInStepOfCookies } from "~/lib/auth/completedSignIn";
import { getAuthOptions } from "~/server/auth";
import { COOKIE_PATH } from "~/lib/basePath";
import {
  withPrimaryRequestRouting,
  withRequestRouting,
} from "~/lib/db/requestRouting";

/**
 * Clear existing session cookies to prevent conflicts when signing in
 * This solves the issue where clicking a magic link in a browser with
 * an existing session doesn't work properly.
 */
async function clearSessionCookies() {
  const cookieStore = await cookies();

  // NextAuth session cookie names (both secure and non-secure variants).
  // NextAuth reads every cookie whose name starts with one of them: a long
  // token is split over "<name>.0", "<name>.1" and so on.
  const sessionCookieNames = [
    "next-auth.session-token",
    "__Secure-next-auth.session-token",
  ];

  for (const { name } of cookieStore.getAll()) {
    if (!sessionCookieNames.some((prefix) => name.startsWith(prefix))) {
      continue;
    }
    try {
      cookieStore.delete({ name, path: COOKIE_PATH });
    } catch {
      // Cookie might not exist, that's fine
    }
  }
}

/**
 * A provider's return that arrives with a session links the provider account
 * to that session's user. Only a session the server still honours, with every
 * sign-in step passed, is one to link to. Any other is dropped first, and the
 * return is an ordinary sign-in.
 */
async function keepOnlyALinkableSession(authOptions: AuthOptions) {
  const linkable =
    !(await pendingSignInStepOfCookies()) &&
    Boolean(await getServerSession(authOptions));
  if (!linkable) await clearSessionCookies();
}

// Create handlers dynamically to load providers from database
// Note: In Next.js 15+, params is a Promise that must be awaited
async function handleGET(
  req: Request,
  context: { params: Promise<{ nextauth: string[] }> }
) {
  const url = new URL(req.url);
  // Await params before passing to NextAuth (Next.js 15+ requirement). They
  // are what NextAuth acts on: the request's own path can spell the same
  // action in another way.
  const resolvedContext = {
    params: await context.params,
  };
  const [action, provider] = resolvedContext.params.nextauth ?? [];
  const isCallback = action === "callback";

  // Apple returns by form post only, and nothing ties its return to a browser.
  if (isCallback && provider === "apple") {
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }

  // Check if this is an email callback (magic link)
  // Clear existing session to prevent conflicts with the new sign-in
  if (isCallback && (provider === "email" || url.searchParams.has("token"))) {
    await clearSessionCookies();
  }

  const authOptions = await getAuthOptions();
  if (isCallback) await keepOnlyALinkableSession(authOptions);
  const handler = NextAuth(authOptions);

  // Seed the audit-context ALS frame so signIn/signOut callbacks in
  // server/auth.ts inherit ipAddress/userAgent/requestId for LOGIN /
  // LOGIN_FAILED audit rows.
  const auditCtx = extractAuditContextFromHeaders(req.headers);
  return runWithAuditContext(auditCtx, () => handler(req, resolvedContext));
}

export const GET = withPrimaryRequestRouting(handleGET);

async function handlePOST(
  req: Request,
  context: { params: Promise<{ nextauth: string[] }> }
) {
  // Await params before passing to NextAuth (Next.js 15+ requirement)
  const resolvedContext = {
    params: await context.params,
  };

  const [action, provider] = resolvedContext.params.nextauth ?? [];

  const authOptions = await getAuthOptions();
  if (action === "callback") {
    // An Apple return signs in; it never links to a session that comes with it.
    if (provider === "apple") await clearSessionCookies();
    else await keepOnlyALinkableSession(authOptions);
  }
  const handler = NextAuth(authOptions);

  const auditCtx = extractAuditContextFromHeaders(req.headers);
  return runWithAuditContext(auditCtx, () => handler(req, resolvedContext));
}

export const POST = withRequestRouting(handlePOST);
