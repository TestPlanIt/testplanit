"use server";

import { baseDb } from "~/lib/db";

/**
 * Marks an email address verified when `token` is the one sent to it. A
 * server action takes whatever the caller sends, so both values must be
 * strings: a filter object in place of the token would match any token.
 */
export async function verifyEmail(
  email: unknown,
  token: unknown
): Promise<{ id: string } | Error | string> {
  if (
    typeof email !== "string" ||
    typeof token !== "string" ||
    email.length === 0 ||
    token.length === 0
  ) {
    return new Error("Missing email or token");
  }
  try {
    const user = await baseDb.user.findFirstOrThrow({
      where: {
        email: { equals: email, mode: "insensitive" },
        emailVerifToken: token,
        emailTokenExpires: {
          gte: new Date(),
        },
      },
      select: { id: true },
    });
    return await baseDb.user.update({
      where: { id: user.id, emailVerifToken: token },
      data: {
        emailVerified: new Date(),
        emailVerifToken: null,
      },
      select: { id: true },
    });
  } catch (e: any) {
    return `Error verifying email ${email}: ${e.message}`;
  }
}
