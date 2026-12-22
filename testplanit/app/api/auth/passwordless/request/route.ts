import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { extractAuditContextFromRequest } from "~/lib/auditContext";
import {
  checkRateLimit,
  getAppBaseUrl,
  sanitizeCallbackUrl,
} from "~/lib/auth-security";
import {
  checkIpHourlyLimit,
  reportSendCeilingReached,
  reserveNoAccountSend,
} from "~/lib/auth/passwordlessSendLimits";
import {
  createPendingAuth,
  encodeVerifierCookie,
  generatePasswordlessCode,
  getVerifierCookieName,
  getVerifierCookieOptions,
  hashPasswordlessCode,
  isMagicLinkRegistrationEnabled,
  isMagicLinkSignInEnabled,
  isPasswordlessDeviceBoundEnabled,
  parseVerifierFromCookieHeader,
  passwordlessSecretMatches,
  validateNextAuthCsrf,
} from "~/lib/passwordless";
import { auditAuthEvent } from "~/lib/services/auditLog";
import { isEmailDomainAllowed } from "~/lib/utils/email-domain-validation";
import { localeFromPreference } from "~/i18n/navigation";
import { db } from "~/server/db";
import { withRequestRouting } from "~/lib/db/requestRouting";

const RequestSchema = z.object({
  email: z.email().max(320),
  callbackUrl: z.string().max(2000).optional(),
  csrfToken: z.string().min(1),
  locale: z.string().max(16).optional(),
});

const TOO_MANY_REQUESTS = {
  error: "Too many requests. Please wait a moment and try again.",
};

const accountSelect = {
  id: true,
  isActive: true,
  isDeleted: true,
  userPreferences: { select: { locale: true } },
} as const;

async function findAccount(email: string) {
  return (
    (await db.user.findUnique({ where: { email }, select: accountSelect })) ??
    (await db.user.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
      select: accountSelect,
    }))
  );
}

/** The JSON answer plus the verifier cookie that binds this browser. */
function respondWithPending(pending: {
  id: string;
  verifier: string;
  expiresAt: Date;
}): NextResponse {
  const res = NextResponse.json({
    enabled: true,
    pendingId: pending.id,
    expiresAt: pending.expiresAt.toISOString(),
  });
  res.cookies.set(
    getVerifierCookieName(),
    encodeVerifierCookie(pending.id, pending.verifier),
    getVerifierCookieOptions()
  );
  return res;
}

/** Emails the link and code without holding up the response. */
function dispatchEmail(args: {
  req: NextRequest;
  email: string;
  pending: { id: string; linkToken: string; code: string };
  locale: string;
  userId: string | null;
  newAddress: boolean;
}): void {
  void (async () => {
    try {
      const baseUrl = getAppBaseUrl(args.req);
      const url =
        `${baseUrl}/api/auth/passwordless/callback` +
        `?pid=${encodeURIComponent(args.pending.id)}` +
        `&token=${encodeURIComponent(args.pending.linkToken)}` +
        `&code=${encodeURIComponent(args.pending.code)}`;

      const { sendPasswordlessEmail } = await import("~/lib/email/magicLink");
      await sendPasswordlessEmail({
        to: args.email,
        url,
        code: args.pending.code,
        locale: args.locale,
        ...(args.newAddress && { variant: "newAddress" as const }),
      });

      await auditAuthEvent("MAGIC_LINK_REQUESTED", args.userId, args.email, {
        requestedEmail: args.email,
        authMethod: "passwordless-device-bound",
        ...(args.newAddress && { selfRegistration: true }),
      });
    } catch (error) {
      // Never propagate: failures here must not alter the response.
      console.error("Passwordless request email error:", error);
    }
  })();
}

/**
 * The pending sign-in this browser already holds for the same address, if it
 * is still live: its verifier cookie names it and matches its hash.
 */
async function findLiveRequestOfThisBrowser(
  req: NextRequest,
  email: string
): Promise<{ id: string; verifier: string; expiresAt: Date } | null> {
  const bound = parseVerifierFromCookieHeader(req.headers.get("cookie"));
  if (!bound) return null;
  const row = await db.pendingAuth.findUnique({
    where: { id: bound.pendingId },
  });
  if (
    !row ||
    row.status !== "PENDING" ||
    row.expiresAt.getTime() <= Date.now() ||
    row.email.toLowerCase() !== email.toLowerCase() ||
    !passwordlessSecretMatches(row.verifierHash, bound.verifier)
  ) {
    return null;
  }
  return { id: row.id, verifier: bound.verifier, expiresAt: row.expiresAt };
}

/**
 * The request while Magic Link self-registration is on.
 *
 * Checked for every address, with a visible answer: the per-IP limits (a
 * minute and an hour) and the per-address limit, all three counted on every
 * request.
 *
 * Checked only for an address with no account, silently: the allowed domains,
 * then the cooldown, the caps and the tenant ceiling. A dropped send creates
 * no email and supersedes nothing, so the code already in the inbox keeps
 * working; the answer looks the same as a real send.
 */
async function handleWithRegistration(
  req: NextRequest,
  args: {
    email: string;
    ip: string;
    ipAddress: string | null;
    userAgent: string | null;
    callbackUrl: string;
    pageLocale?: string;
  }
): Promise<NextResponse> {
  const { email, ip } = args;

  const [ipMinuteAllowed, ipHourAllowed, emailAllowed] = await Promise.all([
    checkRateLimit(`passwordless:request:ip:${ip}`, {
      windowMs: 60_000,
      maxAttempts: 10,
    }),
    checkIpHourlyLimit(ip),
    checkRateLimit(`passwordless:request:email:${email.toLowerCase()}`, {
      windowMs: 60_000,
      maxAttempts: 3,
    }),
  ]);
  if (!ipMinuteAllowed || !ipHourAllowed || !emailAllowed) {
    return NextResponse.json(TOO_MANY_REQUESTS, { status: 429 });
  }

  const user = await findAccount(email);

  let dropReason: string | null = null;
  if (!user) {
    if (!(await isEmailDomainAllowed(email))) {
      dropReason = "domain_not_allowed";
    } else {
      const decision = await reserveNoAccountSend(email);
      if (!decision.send) {
        dropReason = decision.reason;
        if (decision.reason === "ceiling") void reportSendCeilingReached();
      }
    }
  }

  const pendingArgs = {
    email,
    callbackUrl: args.callbackUrl,
    requestIp: args.ipAddress,
    requestUserAgent: args.userAgent,
  };

  if (dropReason) {
    console.info(
      `[passwordless] No sign-in email sent to an address with no account: ${dropReason}`
    );
    const live = await findLiveRequestOfThisBrowser(req, email);
    if (live) {
      // Same work as creating a request, so the answer takes as long.
      await hashPasswordlessCode(generatePasswordlessCode());
      return respondWithPending(live);
    }
    const pending = await createPendingAuth(db, {
      ...pendingArgs,
      supersede: false,
    });
    return respondWithPending(pending);
  }

  const pending = await createPendingAuth(db, pendingArgs);

  if (!user) {
    dispatchEmail({
      req,
      email,
      pending,
      locale: localeFromPreference(args.pageLocale),
      userId: null,
      newAddress: true,
    });
  } else if (user.isActive && !user.isDeleted) {
    dispatchEmail({
      req,
      email,
      pending,
      locale: user.userPreferences?.locale ?? "en_US",
      userId: user.id,
      newAddress: false,
    });
  }

  return respondWithPending(pending);
}

/**
 * POST /api/auth/passwordless/request
 *
 * Start a device-bound passwordless sign-in: create a PendingAuth row, bind
 * the requesting browser with an HttpOnly verifier cookie, and email the
 * sign-in link + relay code.
 *
 * Anti-enumeration: the response (shape, status, and timing) is identical for
 * known and unknown emails. A pending row is created either way; the email is
 * dispatched fire-and-forget only for real, active, undeleted accounts, and,
 * while Magic Link self-registration is on, for addresses with no account.
 */
const handlePOST = withAuditContext(async (req: NextRequest) => {
  if (!isPasswordlessDeviceBoundEnabled()) {
    // Client falls back to the stock EmailProvider flow.
    return NextResponse.json({ enabled: false });
  }

  if (!(await isMagicLinkSignInEnabled(db))) {
    return NextResponse.json(
      { error: "Magic link sign-in is not enabled" },
      { status: 403 }
    );
  }

  let body: z.infer<typeof RequestSchema>;
  try {
    body = RequestSchema.parse(await req.json());
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  // Reuse NextAuth's double-submit CSRF token for this out-of-band POST.
  if (!validateNextAuthCsrf(req.headers.get("cookie"), body.csrfToken)) {
    return NextResponse.json({ error: "Invalid CSRF token" }, { status: 403 });
  }

  // Trimmed, then matched case-insensitively — the same lookup behavior as
  // the stock EmailProvider flow and /api/auth/send-magic-link.
  const email = body.email.trim();
  const auditCtx = extractAuditContextFromRequest(req);
  const ip = auditCtx.ipAddress ?? "unknown";

  if (await isMagicLinkRegistrationEnabled(db)) {
    return handleWithRegistration(req, {
      email,
      ip,
      ipAddress: auditCtx.ipAddress ?? null,
      userAgent: auditCtx.userAgent ?? null,
      callbackUrl: sanitizeCallbackUrl(body.callbackUrl),
      pageLocale: body.locale,
    });
  }

  // Throttle before any account lookup so limits apply uniformly to real and
  // unknown emails (no enumeration signal via 429s).
  // Promise.all rather than two sequential awaits so BOTH limiters are always
  // counted — `await a || await b` would short-circuit and leave the per-email
  // counter un-incremented whenever the IP limit already tripped.
  const [ipAllowed, emailAllowed] = await Promise.all([
    checkRateLimit(`passwordless:request:ip:${ip}`, {
      windowMs: 60_000,
      maxAttempts: 10,
    }),
    // Case-folded key so case variants can't sidestep the per-email limit.
    checkRateLimit(`passwordless:request:email:${email.toLowerCase()}`, {
      windowMs: 60_000,
      maxAttempts: 3,
    }),
  ]);
  if (!ipAllowed || !emailAllowed) {
    return NextResponse.json(TOO_MANY_REQUESTS, { status: 429 });
  }

  const callbackUrl = sanitizeCallbackUrl(body.callbackUrl);

  const pending = await createPendingAuth(db, {
    email,
    callbackUrl,
    requestIp: auditCtx.ipAddress ?? null,
    requestUserAgent: auditCtx.userAgent ?? null,
  });

  // Look up the account and dispatch the email without awaiting the SMTP
  // round-trip — awaiting it would make real accounts measurably slower to
  // respond than unknown ones.
  void (async () => {
    try {
      const user = await findAccount(email);
      if (!user || !user.isActive || user.isDeleted) return;
      dispatchEmail({
        req,
        email,
        pending,
        locale: user.userPreferences?.locale ?? "en_US",
        userId: user.id,
        newAddress: false,
      });
    } catch (error) {
      // Never propagate: failures here must not alter the response.
      console.error("Passwordless request email error:", error);
    }
  })();

  return respondWithPending(pending);
});

export const POST = withRequestRouting(handlePOST);
