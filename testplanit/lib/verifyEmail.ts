"use server";

import { baseDb } from "~/lib/db";

/**
 * Confirms an email address when `token` is the one sent to it. A server
 * action takes whatever the caller sends, so both values must be strings: a
 * filter object in place of the token would match any token. A change of
 * address is confirmed only for the account that asked for it, signed in.
 */
export async function verifyEmail(
  email: unknown,
  token: unknown
): Promise<
  | { id: string }
  | { signInRequired: true }
  | { otherAccount: true }
  | Error
  | string
> {
  if (
    typeof email !== "string" ||
    typeof token !== "string" ||
    email.length === 0 ||
    token.length === 0
  ) {
    return new Error("Missing email or token");
  }
  try {
    const changing = await baseDb.user.findFirst({
      where: {
        pendingEmail: { equals: email, mode: "insensitive" },
        pendingEmailToken: token,
        pendingEmailExpires: { gte: new Date() },
        isDeleted: false,
      },
      select: {
        id: true,
        pendingEmail: true,
        authMethod: true,
        scimGivenName: true,
      },
    });
    if (changing?.pendingEmail) {
      if (
        changing.authMethod === "SSO" ||
        changing.authMethod === "SCIM" ||
        changing.scimGivenName !== null
      ) {
        return "Error verifying email: the address is managed by a provider";
      }
      return await confirmEmailChange(
        changing.id,
        changing.pendingEmail,
        token
      );
    }

    const user = await baseDb.user.findFirst({
      where: {
        email: { equals: email, mode: "insensitive" },
        emailVerifToken: token,
        emailTokenExpires: {
          gte: new Date(),
        },
      },
      select: { id: true },
    });
    if (user) {
      await baseDb.user.update({
        where: { id: user.id, emailVerifToken: token },
        data: {
          emailVerified: new Date(),
          emailVerifToken: null,
        },
        select: { id: true },
      });
      return { id: user.id };
    }

    const confirmed = await confirmedAccountOfSession(email);
    if (confirmed) return confirmed;
    return `Error verifying email ${email}: no link matches`;
  } catch (e: any) {
    return `Error verifying email ${email}: ${e.message}`;
  }
}

// A link the signed-in account has used already leaves `email` as its
// confirmed address with no change waiting: opening the link again is
// answered like the first time.
async function confirmedAccountOfSession(
  email: string
): Promise<{ id: string } | null> {
  const { getServerAuthSession } = await import("~/server/auth");
  const session = await getServerAuthSession();
  if (!session?.user?.id) return null;
  return baseDb.user.findFirst({
    where: {
      id: session.user.id,
      email: { equals: email, mode: "insensitive" },
      emailVerified: { not: null },
      pendingEmail: null,
      isDeleted: false,
    },
    select: { id: true },
  });
}

async function confirmEmailChange(
  userId: string,
  newEmail: string,
  token: string
): Promise<
  { id: string } | { signInRequired: true } | { otherAccount: true } | string
> {
  // Loaded here: the verify page imports this action, and the auth module
  // pulls in the whole server.
  const { getServerAuthSession } = await import("~/server/auth");
  const session = await getServerAuthSession();
  if (!session?.user?.id) {
    return { signInRequired: true };
  }
  if (session.user.id !== userId) {
    return { otherAccount: true };
  }

  const taken = await baseDb.user.findFirst({
    where: {
      id: { not: userId },
      email: { equals: newEmail, mode: "insensitive" },
    },
    select: { id: true },
  });
  if (taken) {
    return "Error verifying email: the address is in use";
  }

  try {
    await baseDb.user.update({
      where: { id: userId, pendingEmailToken: token },
      data: {
        email: newEmail,
        emailVerified: new Date(),
        pendingEmail: null,
        pendingEmailToken: null,
        pendingEmailExpires: null,
      },
      select: { id: true },
    });
  } catch (error) {
    // The same link was confirmed a moment ago, in another tab.
    const confirmed = await confirmedAccountOfSession(newEmail);
    if (confirmed) return confirmed;
    throw error;
  }
  const { invalidateSessionUserCache } = await import("~/lib/session-cache");
  await invalidateSessionUserCache(userId);
  return { id: userId };
}
