import { clientCookie } from "~/lib/auth/cookieScope";

/**
 * Manually clear NextAuth session cookies via document.cookie
 * This is more reliable than signOut() when the session is corrupted
 * because signOut() itself makes API calls that can fail with 410
 */
export function clearSessionCookies() {
  const cookieNames = [
    "next-auth.session-token",
    "__Secure-next-auth.session-token",
    "next-auth.csrf-token",
    "__Host-next-auth.csrf-token",
    "next-auth.callback-url",
    "__Secure-next-auth.callback-url",
  ];

  for (const name of cookieNames) {
    // Clear for all possible paths
    document.cookie = clientCookie(name, "", [
      "expires=Thu, 01 Jan 1970 00:00:00 GMT",
    ]);
    document.cookie = clientCookie(name, "", [
      "expires=Thu, 01 Jan 1970 00:00:00 GMT",
      `domain=${window.location.hostname}`,
    ]);
  }
}
