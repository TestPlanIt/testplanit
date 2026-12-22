import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit, getAppBaseUrl } from "~/lib/auth-security";
import { extractAuditContextFromRequest } from "~/lib/auditContext";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { baseDb } from "~/lib/db";
import { isMagicLinkSignInEnabled } from "~/lib/passwordless";
import { auditAuthEvent } from "~/lib/services/auditLog";
import { absoluteAppUrl } from "~/lib/appUrl";
import { withRequestRouting } from "~/lib/db/requestRouting";

const SENT_RESPONSE = {
  success: true,
  message: "If a user with that email exists, a magic link has been sent",
};

/**
 * POST /api/auth/send-magic-link
 *
 * Sends a magic link email to the specified email address.
 * Used by the provisioning worker to send the initial magic link to new trial admins.
 *
 * Body:
 * - email: The email address to send the magic link to
 * - callbackUrl: Optional callback URL (defaults to home page)
 *
 * Anyone can call it, so it works only while Magic Link sign-in is turned on,
 * is throttled per address (sharing the sign-in page's per-address budget),
 * and answers the same whether or not an account exists: the account lookup
 * and the email run after the response.
 */
const handlePOST = withAuditContext(async (req: NextRequest) => {
  let email: unknown;
  let callbackUrl: unknown;
  try {
    ({ email, callbackUrl = "/" } = await req.json());
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  if (typeof email !== "string" || !email.trim()) {
    return NextResponse.json({ error: "Email is required" }, { status: 400 });
  }
  if (typeof callbackUrl !== "string") {
    callbackUrl = "/";
  }

  if (!(await isMagicLinkSignInEnabled(baseDb))) {
    return NextResponse.json(
      { error: "Magic link sign-in is not enabled" },
      { status: 403 }
    );
  }

  const ip = extractAuditContextFromRequest(req).ipAddress ?? "unknown";
  // Both counted every time (see passwordless/request). The per-address key
  // is the sign-in page's, so the two routes share one budget.
  const [ipAllowed, emailAllowed] = await Promise.all([
    checkRateLimit(`magic-link:send:ip:${ip}`, {
      windowMs: 60_000,
      maxAttempts: 10,
    }),
    checkRateLimit(`passwordless:request:email:${email.toLowerCase()}`, {
      windowMs: 60_000,
      maxAttempts: 3,
    }),
  ]);
  if (!ipAllowed || !emailAllowed) {
    return NextResponse.json(
      { error: "Too many requests. Please wait a moment and try again." },
      { status: 429 }
    );
  }

  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) {
    console.error("Failed to send magic link: NEXTAUTH_SECRET is not set");
    return NextResponse.json(
      { error: "Failed to send magic link" },
      { status: 500 }
    );
  }

  const baseUrl = getAppBaseUrl(req);
  void sendMagicLink({
    email,
    callbackUrl: callbackUrl as string,
    baseUrl,
    secret,
  });

  return NextResponse.json(SENT_RESPONSE);
});

/**
 * Looks the account up and emails it a sign-in link. Not awaited by the route,
 * so a real account takes no longer to answer than an unknown one. Never
 * throws: failures are logged.
 */
async function sendMagicLink({
  email,
  callbackUrl,
  baseUrl,
  secret,
}: {
  email: string;
  callbackUrl: string;
  baseUrl: string;
  secret: string;
}): Promise<void> {
  try {
    // Check if user exists and is active. Pull `userPreferences.locale`
    // so the email is rendered in the recipient's language; falls back
    // to en_US. Emails match case-insensitively; an exact-cased row wins
    // when case-variant duplicates exist.
    const select = {
      id: true,
      isActive: true,
      isDeleted: true,
      userPreferences: { select: { locale: true } },
    } as const;
    const user =
      (await baseDb.user.findUnique({ where: { email }, select })) ??
      (await baseDb.user.findFirst({
        where: { email: { equals: email, mode: "insensitive" } },
        select,
      }));

    if (!user || !user.isActive || user.isDeleted) return;

    // Generate a verification token
    const token = crypto.randomBytes(32).toString("hex");
    const expires = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

    // Hash the token before storing - NextAuth uses sha256(token + secret)
    // When user clicks the link, NextAuth hashes the URL token and looks up the hash
    const hashedToken = crypto
      .createHash("sha256")
      .update(`${token}${secret}`)
      .digest("hex");

    // Store the hashed token in the database
    await baseDb.verificationToken.create({
      data: {
        identifier: email,
        token: hashedToken,
        expires,
      },
    });

    // Ensure callbackUrl has a trailing slash for proper routing
    let finalCallbackUrl = absoluteAppUrl(callbackUrl);
    if (!finalCallbackUrl.endsWith("/")) {
      finalCallbackUrl += "/";
    }

    const url = `${baseUrl}/api/auth/callback/email?callbackUrl=${encodeURIComponent(finalCallbackUrl)}&token=${token}&email=${encodeURIComponent(email)}`;

    // Render and send the localized magic-link email via the shared helper.
    const { sendMagicLinkEmail } = await import("~/lib/email/magicLink");
    await sendMagicLinkEmail({
      to: email,
      url,
      locale: user.userPreferences?.locale ?? "en_US",
    });

    // Audit magic-link request (the generated token is NOT logged — only
    // the requested email and auth method).
    await auditAuthEvent("MAGIC_LINK_REQUESTED", user.id, email, {
      requestedEmail: email,
      authMethod: "magic-link",
    });
  } catch (error) {
    console.error("Failed to send magic link:", error);
  }
}

export const POST = withRequestRouting(handlePOST);
