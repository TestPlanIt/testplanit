import { getToken } from "next-auth/jwt";
import type { NextRequest } from "next/server";
import {
  getPendingSignInStep,
  type PendingSignInStep,
} from "~/lib/auth/pendingSignIn";

/**
 * Whether the request's session has passed every sign-in step. Routes under
 * /api/auth ask for themselves: the proxy's gate does not cover them.
 */
export async function hasCompletedSignIn(
  request: NextRequest
): Promise<boolean> {
  const token = await getToken({
    req: request,
    secret: process.env.NEXTAUTH_SECRET,
  });
  return !!token && !getPendingSignInStep(token);
}

/**
 * The sign-in step the current request's session cookie still owes, or null.
 * For a page or handler the proxy lets through without its own check, which
 * would otherwise take such a cookie for a full session.
 */
export async function pendingSignInStepOfCookies(): Promise<PendingSignInStep | null> {
  // Loaded here: this module is also imported where no request exists.
  const { cookies } = await import("next/headers");
  const token = await getToken({
    req: {
      cookies: await cookies(),
      headers: new Headers(),
    } as unknown as NextRequest,
    secret: process.env.NEXTAUTH_SECRET,
  });
  return getPendingSignInStep(token);
}

/** One counter for every check of an account's second factor from a session. */
export const secondFactorAttemptKey = (userId: string) =>
  `2fa-verify-sso:${userId}`;
