import { getToken, type JWT } from "next-auth/jwt";
import createMiddleware from "next-intl/middleware";
import { NextRequest, NextResponse } from "next/server";
import {
  isReplicaRoutingEnabled,
  primaryStickyCookie,
} from "~/lib/db/replicaConfig";
import { checkApiRateLimit, type RateLimitResult } from "~/lib/api-rate-limit";
import { extractBearerToken, isLiveApiToken } from "~/lib/api-token-auth";
import { isLinkPreviewBot, matchPreviewRoute } from "~/lib/linkPreview";
import { normalizeRecordKeyPath } from "~/lib/recordKeyRoutes";
import { sanitizeCallbackUrl } from "~/lib/auth-security";
import { withBasePath } from "~/lib/basePath";
import {
  buildContentSecurityPolicy,
  CSP_HEADER,
  CSP_NONCE_HEADER,
  CSP_REPORT_PATH,
  cspHeaderName,
  generateCspNonce,
  getCspMode,
} from "~/lib/contentSecurityPolicy";
import {
  getPendingSignInStep,
  isApiOpenDuringSignInStep,
} from "~/lib/auth/pendingSignIn";
import { isPublicPath } from "~/lib/auth/publicRoutes";
import { isSessionEnded } from "~/lib/auth/sessionInvalidation";
import { getCachedSessionUser } from "~/lib/session-cache";
import { defaultLocale, locales } from "./i18n/navigation";

const middleware = createMiddleware({
  // A list of all locales that are supported
  locales,

  // Used when no locale matches
  defaultLocale,

  localePrefix: "always",
});

/**
 * Check if the request has an API token (Bearer token with tpi_ prefix)
 * These requests will be authenticated by the API routes themselves
 */
function hasApiToken(request: NextRequest): boolean {
  const authHeader = request.headers.get("authorization");
  return authHeader?.startsWith("Bearer tpi_") ?? false;
}

/**
 * Determines if a request is coming from an external API client (not a browser on the same origin).
 *
 * This checks for browser-specific headers that indicate the request originated from a
 * same-origin browser context. External API clients (curl, Postman, scripts, etc.) won't
 * have these headers.
 */
function isExternalApiRequest(request: NextRequest): boolean {
  // Check Sec-Fetch-Site header - browsers set this for all requests
  // "same-origin" means the request came from the same origin (browser app)
  // External API clients don't set this header
  const secFetchSite = request.headers.get("sec-fetch-site");
  if (secFetchSite === "same-origin" || secFetchSite === "same-site") {
    return false;
  }

  // Check Origin header - if it matches our host, it's same-origin
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (origin && host) {
    try {
      const originUrl = new URL(origin);
      if (originUrl.host === host) {
        return false;
      }
    } catch {
      // Invalid URL, treat as external
    }
  }

  // Check Referer header - if it matches our host, likely same-origin browser request
  const referer = request.headers.get("referer");
  if (referer && host) {
    try {
      const refererUrl = new URL(referer);
      if (refererUrl.host === host) {
        return false;
      }
    } catch {
      // Invalid URL, treat as external
    }
  }

  // No browser-specific headers found - treat as external API request
  return true;
}

/**
 * Matches the OAuth "connect an integration" routes (e.g.
 * /api/integrations/oauth/jira/auth and /api/integrations/oauth/jira/callback).
 *
 * The callback leg is hit via a genuine cross-site browser redirect: the
 * provider (auth.atlassian.com, github.com, etc.) navigates the user's
 * browser back to us with Origin/Referer set to the provider's own domain,
 * not ours. That trips isExternalApiRequest() even though this is an
 * ordinary session-cookie-authenticated browser flow, not a programmatic
 * API call — the route itself still enforces auth via getServerSession.
 * Both legs are exempted for symmetry.
 */
function isOAuthIntegrationRoute(pathname: string): boolean {
  return /^\/api\/integrations\/oauth\/[^/]+\/(auth|callback)$/.test(pathname);
}

function signInIncompleteResponse(): NextResponse {
  return NextResponse.json(
    {
      error: "Finish signing in before using the API",
      code: "SIGN_IN_INCOMPLETE",
    },
    { status: 403 }
  );
}

/**
 * Where a session that still owes a sign-in step is sent instead of the page
 * it asked for. Null when it owes none, or is on that step's page already.
 */
function signInStepRedirect(
  request: NextRequest,
  token: JWT,
  pathWithoutLocale: string
): NextResponse | null {
  const pathname = request.nextUrl.pathname;
  const locale = localeOfRequest(request);
  const stepPage = (page: string) => {
    const redirectUrl = request.nextUrl.clone();
    redirectUrl.pathname = `/${locale}/auth/${page}`;
    // The link's address and token stay out of the step page's URL, where
    // the setup page reads a `token` of its own.
    if (isConfirmationPage(pathname, pathWithoutLocale)) {
      redirectUrl.search = "";
    }
    return redirectUrl;
  };

  // Check if 2FA verification is required for SSO users
  if (token.twoFactorRequired && !token.twoFactorVerified) {
    return NextResponse.redirect(stepPage("two-factor-verify"));
  }

  // Check if 2FA setup is required for SSO users who haven't set it up
  if (token.twoFactorSetupRequired) {
    const redirectUrl = stepPage("two-factor-setup");
    redirectUrl.searchParams.set("sso", "true");
    return NextResponse.redirect(redirectUrl);
  }

  // Check if password change is required (mirrors 2FA pattern)
  if (token.mustChangePassword) {
    // Don't redirect if already on the force-change page. Its API routes are
    // answered in the API section and never come here.
    const isForceChangePath =
      pathWithoutLocale === "/auth/force-change-password" ||
      pathWithoutLocale.startsWith("/auth/force-change-password/");

    if (!isForceChangePath) {
      return NextResponse.redirect(stepPage("force-change-password"));
    }
  }

  return null;
}

/**
 * The supported locale Accept-Language asks for first, by exact tag or by
 * language. Null when the header names none.
 */
function localeFromAcceptLanguage(request: NextRequest): string | null {
  const acceptLanguage = request.headers.get("accept-language");
  if (!acceptLanguage) return null;
  // Parse the Accept-Language header (e.g., "en-US,en;q=0.9,es;q=0.8")
  const preferredLang = acceptLanguage.split(",")[0]?.split(";")[0]?.trim();
  if (!preferredLang) return null;
  // Check if the preferred language is in our supported locales
  if (locales.includes(preferredLang as any)) return preferredLang;
  // Try to match just the language code (e.g., "en" from "en-GB")
  const langCode = preferredLang.split("-")[0];
  return locales.find((loc) => loc.startsWith(langCode)) ?? null;
}

/**
 * The locale a redirect from this request stays in: the path's own when it
 * has one, else the visitor's, as a mailed link and a provider's return carry
 * none.
 */
function localeOfRequest(request: NextRequest): string {
  const first = request.nextUrl.pathname.split("/").filter(Boolean)[0];
  if (locales.includes(first as any)) return first;
  const cookieLocale = request.cookies.get("NEXT_LOCALE")?.value;
  if (cookieLocale && locales.includes(cookieLocale as any)) {
    return cookieLocale;
  }
  return localeFromAcceptLanguage(request) ?? defaultLocale;
}

/**
 * A read of one of the files the app serves beside its pages: one path
 * segment with an extension (public/ and the app icon), or the icons folder.
 * Nothing else skips the proxy, and no other method does: a write to any
 * page path can be a server action.
 */
function isStaticFileRequest(request: NextRequest): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  const { pathname } = request.nextUrl;
  // Next's development server answers this one itself, after the proxy.
  if (
    process.env.NODE_ENV === "development" &&
    pathname === "/.well-known/appspecific/com.chrome.devtools.json"
  ) {
    return true;
  }
  return /^\/(?:icons\/)?[^/]+\.[^/]+$/.test(pathname);
}

/**
 * The sign-in page for a session the server no longer honours. A confirmation
 * link stays the way back; any other page is not returned to.
 */
function sessionEndedRedirect(
  request: NextRequest,
  pathWithoutLocale: string
): NextResponse {
  const { pathname, search } = request.nextUrl;
  const first = pathname.split("/").filter(Boolean)[0];
  const locale = locales.includes(first as any) ? first : defaultLocale;
  const redirectUrl = request.nextUrl.clone();
  redirectUrl.pathname = `/${locale}/signin`;
  redirectUrl.search = "";
  redirectUrl.searchParams.set("error", "SessionEnded");
  if (isConfirmationPage(pathname, pathWithoutLocale)) {
    redirectUrl.searchParams.set("callbackUrl", `/verify-email${search}`);
  }
  redirectUrl.hash = "";
  return NextResponse.redirect(redirectUrl);
}

/** The page that confirms an e-mail address, with or without its locale. */
function isConfirmationPage(
  pathname: string,
  pathWithoutLocale: string
): boolean {
  return pathWithoutLocale === "/verify-email" || pathname === "/verify-email";
}

async function middlewareWithPreferences(request: NextRequest) {
  // request.nextUrl has Next's basePath already removed, so every path check
  // below sees the same paths at the root and under a prefix. Redirects are
  // built from clone(), which puts the prefix back when the URL is formatted.
  // Parsing request.url instead would keep the prefix in pathname and drop it
  // from every redirect.
  const url = request.nextUrl;
  const pathname = url.pathname;

  // A server action is a POST to any page route, public ones included, and
  // authenticates from the session alone. Refused here, not redirected: the
  // browser would repeat a redirected POST at the public page it lands on.
  if (
    !pathname.startsWith("/api/") &&
    request.method !== "GET" &&
    request.method !== "HEAD"
  ) {
    const token = await getToken({
      req: request,
      secret: process.env.NEXTAUTH_SECRET,
    });
    if (getPendingSignInStep(token)) {
      return signInIncompleteResponse();
    }
  }

  // Cosmetic project-prefixed record keys: if a detail-route URL carries a
  // prefixed key (e.g. /projects/repository/5/PROJECT-TC-1234),
  // redirect to the canonical numeric URL (/projects/repository/5/1234) before
  // anything else runs. The number is embedded in the key, so this is a pure
  // string transform — no DB lookup. Browser routes only (never /api/*).
  if (!pathname.startsWith("/api/")) {
    const firstSegment = pathname.split("/")[1] ?? "";
    const hasLocale = (locales as readonly string[]).includes(firstSegment);
    const localePrefix = hasLocale ? `/${firstSegment}` : "";
    const pathAfterLocale = pathname.slice(localePrefix.length);
    const normalized = normalizeRecordKeyPath(pathAfterLocale);
    if (normalized) {
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = `${localePrefix}${normalized}`;
      return NextResponse.redirect(redirectUrl);
    }
  }

  // Handle /share and /passwordless routes - redirect to localized version
  // These are entered from emailed (locale-less) URLs, so we redirect to the
  // localized version based on user preference or browser Accept-Language
  // header. Without this, the auth guard below would misparse the first path
  // segment as a locale.
  if (pathname.startsWith("/share/") || pathname.startsWith("/passwordless/")) {
    // Get user's session to check their preferred locale
    const token = await getToken({
      req: request,
      secret: process.env.NEXTAUTH_SECRET,
    });

    // Use authenticated user's preferred locale; for anonymous users,
    // detect from Accept-Language header
    const targetLocale: string =
      token?.locale && typeof token.locale === "string"
        ? token.locale
        : (localeFromAcceptLanguage(request) ?? defaultLocale);

    // Redirect to localized share URL
    const redirectUrl = request.nextUrl.clone();
    redirectUrl.pathname = `/${targetLocale}${pathname}`;
    return NextResponse.redirect(redirectUrl);
  }

  // Check if this is an API route (excluding auth routes which need to remain accessible)
  const isApiRoute = pathname.startsWith("/api/");
  const isAuthRoute = pathname.startsWith("/api/auth/");

  // Auth, health, version, share and CSP-report routes should pass through
  // without any middleware processing. Browsers post CSP violation reports
  // without the headers the external-API check looks for.
  const isShareRoute = pathname.startsWith("/api/share/");
  if (
    isAuthRoute ||
    isShareRoute ||
    pathname === "/api/health" ||
    pathname === "/api/version" ||
    pathname === CSP_REPORT_PATH
  ) {
    return NextResponse.next();
  }

  if (isApiRoute) {
    // A suspended hosted instance (non-payment or ended subscription) serves
    // no data at all. Auth, health, version and share passed through above so
    // sign-out and the provisioner's health poll keep working. Expired trials
    // keep their API on purpose (exports, integrations) and are only
    // redirected in the browser, below.
    if (process.env.INSTANCE_SUSPENDED === "true") {
      return NextResponse.json(
        {
          error:
            "This instance is suspended. The instance administrator can restore access from the billing portal.",
        },
        { status: 403 }
      );
    }

    // Rate limit only applies to API token requests (Bearer tpi_*), and only
    // to live tokens: a made-up token must not use up the instance's quota.
    // The route still answers it, with the precise reason it was refused.
    const bearer = hasApiToken(request) ? extractBearerToken(request) : null;
    const isProgrammatic = bearer !== null && (await isLiveApiToken(bearer));

    // Check rate limit for programmatic API requests
    let rateLimit: RateLimitResult | null = null;
    if (isProgrammatic) {
      rateLimit = await checkApiRateLimit();

      if (!rateLimit.allowed) {
        const retryAfter = Math.max(
          0,
          rateLimit.resetAt - Math.floor(Date.now() / 1000)
        );
        return new NextResponse(
          JSON.stringify({
            error: "Rate limit exceeded",
            message: `API rate limit of ${rateLimit.limit} requests per hour exceeded. Try again in ${retryAfter} seconds.`,
          }),
          {
            status: 429,
            headers: {
              "Content-Type": "application/json",
              "X-RateLimit-Limit": String(rateLimit.limit),
              "X-RateLimit-Remaining": "0",
              "X-RateLimit-Reset": String(rateLimit.resetAt),
              "Retry-After": String(retryAfter),
            },
          }
        );
      }
    }

    // Helper to attach rate limit headers to a response
    const withRateLimitHeaders = (response: NextResponse): NextResponse => {
      if (rateLimit) {
        response.headers.set("X-RateLimit-Limit", String(rateLimit.limit));
        response.headers.set(
          "X-RateLimit-Remaining",
          String(rateLimit.remaining)
        );
        response.headers.set("X-RateLimit-Reset", String(rateLimit.resetAt));
      }
      return response;
    };

    // Get the JWT token for API routes (session-based auth). It is read even
    // when the request also carries an API token: routes that accept both
    // answer with the session, so the session checks below apply to it.
    const token = await getToken({
      req: request,
      secret: process.env.NEXTAUTH_SECRET,
    });

    // No session: an API token request (the route validates the token with
    // authenticateApiToken()), or a request the route refuses with a 401.
    if (!token) {
      return withRateLimitHeaders(NextResponse.next());
    }

    // A session that still owes a sign-in step is redirected on pages further
    // down; the API has to refuse it here, administrators included.
    const pendingStep = getPendingSignInStep(token);
    if (pendingStep && !isApiOpenDuringSignInStep(pathname, pendingStep)) {
      return signInIncompleteResponse();
    }

    // ADMINs always have API access
    if (token.access === "ADMIN") {
      return withRateLimitHeaders(NextResponse.next());
    }

    // Check if this is an external API request
    // Share API routes are exempt. (Internal shared-report fetches no longer
    // need an exemption here: they carry no cookies, so they fall through the
    // no-token branch above and are authorized by the report routes via the
    // internal bypass token.)
    const isShareBypass = pathname.startsWith("/api/share/");
    const isOAuthBypass = isOAuthIntegrationRoute(pathname);
    if (!isShareBypass && !isOAuthBypass && isExternalApiRequest(request)) {
      // For external API requests, user must have isApi enabled
      let hasApiAccess = token.isApi === true;

      // token.isApi is baked into the JWT at login/refresh time and can lag
      // a DB grant for the life of the session (its JWT is only refreshed on
      // sign-in or an explicit client-side update — enabling the admin
      // toggle doesn't touch a user's existing session). Before blocking,
      // re-check against the same short-TTL cache the session callback uses
      // (see lib/session-cache.ts), so a grant takes effect within seconds
      // instead of requiring the user to log out and back in.
      if (!hasApiAccess && token.sub) {
        const cached = await getCachedSessionUser(token.sub);
        hasApiAccess = cached?.isApi === true;
      }

      if (!hasApiAccess) {
        return NextResponse.json(
          { error: "External API access not enabled for this account" },
          { status: 403 }
        );
      }
    }

    // Allow the request
    return withRateLimitHeaders(NextResponse.next());
  }

  // Instance lock: an expired trial, or a hosted instance the control plane
  // has suspended (INSTANCE_SUSPENDED=true in the instance env; set for
  // non-payment or an ended subscription, cleared when it is paid or
  // restarted). Both land on the same public notice page; `reason` picks the
  // copy. Data is never touched by either state.
  const trialEndDate = process.env.TRIAL_END_DATE;
  const isTrialInstance = process.env.IS_TRIAL_INSTANCE === "true";
  const isSuspended = process.env.INSTANCE_SUSPENDED === "true";
  const trialExpired =
    isTrialInstance && !!trialEndDate && new Date() > new Date(trialEndDate);

  if (isSuspended || trialExpired) {
    // Extract the route path without locale
    const pathWithoutLocale = pathname.replace(/^\/[^/]+/, "");

    // Only redirect routes that are not already the notice page
    if (!pathWithoutLocale.startsWith("/trial-expired")) {
      const pathSegments = pathname.split("/").filter(Boolean);
      const locale = pathSegments[0] || defaultLocale;
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = `/${locale}/trial-expired`;
      if (isSuspended) {
        redirectUrl.search = "";
        redirectUrl.searchParams.set("reason", "suspended");
      }
      return NextResponse.redirect(redirectUrl);
    }
  }

  // Extract the route path without locale (e.g., /en-US/signin -> /signin)
  const pathWithoutLocale = pathname.replace(/^\/[^/]+/, "");

  // Handle malformed double paths (e.g., /en-US/signin/signin)
  // This can happen if redirects are misconfigured somewhere
  if (
    pathWithoutLocale.match(
      /^\/(signin|signup|verify-email)\/(signin|signup|verify-email)/
    )
  ) {
    const pathSegments = pathname.split("/").filter(Boolean);
    const locale = pathSegments[0] || defaultLocale;
    const correctRoute = pathSegments[1]; // Get the first route segment
    const redirectUrl = request.nextUrl.clone();
    redirectUrl.pathname = `/${locale}/${correctRoute}`;
    // Preserve error parameter from NextAuth (e.g., expired magic link)
    const errorParam = url.searchParams.get("error");
    if (errorParam) {
      redirectUrl.searchParams.set("error", errorParam);
    }
    redirectUrl.hash = ""; // Clear any hash
    return NextResponse.redirect(redirectUrl);
  }

  // A signed-in visitor has no business on the sign-in page: send them into
  // the app (or to the sanitized callbackUrl), as GitHub, Atlassian and Linear
  // do. Left alone, the page's corrupt-cookie recovery wipes the live session
  // underneath a header that still shows the user as signed in. A session the
  // server no longer honours is sent back here with the reason attached and
  // then rendered, so the page's cookie wipe runs for a now-anonymous visitor.
  // Other `error` params are NextAuth's own error redirects and show the page.
  //
  // Nothing here deletes the cookie: the cookie on THIS request may be older
  // than the one the browser now holds (the change-password response re-issues
  // it), and a request that raced it must not wipe the newer one. That is also
  // why a valid session arriving with `error=SessionEnded` goes home.
  if (pathWithoutLocale === "/signin") {
    const error = url.searchParams.get("error");
    const token =
      error === null || error === "SessionEnded"
        ? await getToken({ req: request, secret: process.env.NEXTAUTH_SECRET })
        : null;
    if (token) {
      const first = pathname.split("/").filter(Boolean)[0];
      const locale = locales.includes(first as any) ? first : defaultLocale;
      const cached = token.sub ? await getCachedSessionUser(token.sub) : null;
      // A token whose account row is gone is an ended session too.
      const ended = cached === null || isSessionEnded(token, cached);
      if (ended && error !== "SessionEnded") {
        const redirectUrl = request.nextUrl.clone();
        const callbackUrl = sanitizeCallbackUrl(
          url.searchParams.get("callbackUrl")
        );
        redirectUrl.search = "";
        redirectUrl.searchParams.set("error", "SessionEnded");
        if (callbackUrl !== "/") {
          redirectUrl.searchParams.set("callbackUrl", callbackUrl);
        }
        redirectUrl.hash = "";
        return NextResponse.redirect(redirectUrl);
      }
      if (!ended) {
        // Before the way back: a public page it leads to would send a
        // session that owes a step here again.
        const stepRedirect = signInStepRedirect(
          request,
          token,
          pathWithoutLocale
        );
        if (stepRedirect) return stepRedirect;
        const target = sanitizeCallbackUrl(url.searchParams.get("callbackUrl"));
        return NextResponse.redirect(
          new URL(
            withBasePath(
              target === "/" ? `/${locale}/` : target,
              request.nextUrl.basePath
            ),
            request.url
          )
        );
      }
    }
  }

  // Check if this is a public route
  const isPublicRoute = isPublicPath(pathWithoutLocale);

  // The confirmation page acts for the signed-in account through a server
  // action, and every action of a session that still owes a sign-in step is
  // refused above: a live one goes to its step first, as on a protected page.
  if (pathWithoutLocale === "/verify-email") {
    const signedIn = await getToken({
      req: request,
      secret: process.env.NEXTAUTH_SECRET,
    });
    if (signedIn?.sub && getPendingSignInStep(signedIn)) {
      const cached = await getCachedSessionUser(signedIn.sub);
      if (cached === null || isSessionEnded(signedIn, cached)) {
        return sessionEndedRedirect(request, pathWithoutLocale);
      }
      const stepRedirect = signInStepRedirect(
        request,
        signedIn,
        pathWithoutLocale
      );
      if (stepRedirect) return stepRedirect;
    }
  }

  // Get the JWT token from the request for all protected routes
  let token = null;
  if (!isPublicRoute) {
    token = await getToken({
      req: request,
      secret: process.env.NEXTAUTH_SECRET,
    });

    // For unauthenticated users trying to access protected routes
    if (!token) {
      const pathSegments = pathname.split("/").filter(Boolean);
      const locale = pathSegments[0] || defaultLocale;

      // Link unfurlers (Slack, Teams, iMessage, …) fetch the URL with no
      // cookies. Redirecting them to /signin makes every shared deep link
      // preview as the sign-in page's metadata — one generic card for the whole
      // app. Rewrite to a metadata-only document instead so the card reflects
      // what was actually shared. The rewrite keeps the URL and status, renders
      // none of the app shell, and reads no record data unless the instance
      // opted in via LINK_PREVIEW_MODE.
      if (isLinkPreviewBot(request.headers.get("user-agent"))) {
        const { entity, id } = matchPreviewRoute(pathWithoutLocale);

        // The handler still sees the *incoming* URL after a rewrite, so the
        // destination's query string never reaches it — pass what it needs as
        // request headers, which Next does propagate to rewrite destinations.
        const previewHeaders = new Headers(request.headers);
        previewHeaders.set("x-link-preview-entity", entity);
        previewHeaders.set("x-link-preview-locale", locale);
        previewHeaders.set("x-link-preview-path", pathname);
        if (id !== null) previewHeaders.set("x-link-preview-id", String(id));

        const previewUrl = request.nextUrl.clone();
        previewUrl.pathname = "/api/link-preview";
        return NextResponse.rewrite(previewUrl, {
          request: { headers: previewHeaders },
        });
      }

      // Redirect to signin page
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = `/${locale}/signin`;
      // Preserve error parameter from NextAuth (e.g., expired magic link)
      const errorParam = url.searchParams.get("error");
      if (errorParam) {
        redirectUrl.searchParams.set("error", errorParam);
      }
      redirectUrl.hash = ""; // Clear any hash
      return NextResponse.redirect(redirectUrl);
    }

    // A session cookie stays cryptographically valid after the server has
    // stopped honouring it (password changed in another browser, account
    // deactivated or deleted, account row gone): the session callback then
    // returns an empty session, page
    // queries fail, and the browser falls through to a 404 instead of being
    // asked to sign in. Catch it here against the short-TTL user cache — the
    // password routes and the user PATCH route invalidate it, so for those
    // this is immediate — and send the browser to sign-in with a reason. The
    // session callback's uncached read remains the authoritative guard.
    //
    // The cookie is deliberately NOT cleared here. A request already in flight
    // with the old cookie can reach this point after the change-password
    // response re-issued a newer one; clearing would wipe that newer cookie
    // and sign out the very browser that made the change. The sign-in branch
    // above sends a browser that still holds a valid cookie straight home, and
    // the page itself clears the cookies of one that does not.
    if (token.sub) {
      const cached = await getCachedSessionUser(token.sub);
      if (cached === null || isSessionEnded(token, cached)) {
        return sessionEndedRedirect(request, pathWithoutLocale);
      }
    }

    const stepRedirect = signInStepRedirect(request, token, pathWithoutLocale);
    if (stepRedirect) return stepRedirect;
  }

  // Check if this is an admin route
  // Admin routes follow the pattern: /[locale]/admin/*
  const adminRouteMatch = pathname.match(/^\/[^/]+\/admin(\/|$)/);

  if (adminRouteMatch) {
    // Check if user has ADMIN access
    // The access level is stored in the JWT token
    if (token?.access !== "ADMIN") {
      // Redirect non-admin users to home page
      const pathSegments = pathname.split("/").filter(Boolean);
      const locale = pathSegments[0] || defaultLocale;
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = `/${locale}/`;
      redirectUrl.search = ""; // Clear any query params
      redirectUrl.hash = ""; // Clear any hash
      return NextResponse.redirect(redirectUrl);
    }
  }
  // Check for locale preference in cookie
  const cookieLocale = request.cookies.get("NEXT_LOCALE")?.value;

  if (cookieLocale && locales.includes(cookieLocale as any)) {
    const currentLocale = pathname.split("/")[1];

    // If URL doesn't start with preferred locale, redirect
    if (!currentLocale || currentLocale !== cookieLocale) {
      // Check if current path already starts with a locale
      const startsWithLocale = locales.includes(currentLocale as any);

      const localeRedirectUrl = request.nextUrl.clone();
      if (startsWithLocale) {
        // Replace existing locale
        localeRedirectUrl.pathname = `/${cookieLocale}${pathname.replace(/^\/[^/]*/, "")}`;
      } else {
        // Add locale prefix to path that doesn't have one
        localeRedirectUrl.pathname = `/${cookieLocale}${pathname}`;
      }
      return NextResponse.redirect(localeRedirectUrl);
    }
  }

  return middleware(request);
}

/**
 * Every page response carries a Content-Security-Policy whose script-src
 * trusts a nonce minted here. Next reads the nonce from the request's
 * Content-Security-Policy header to stamp its own inline scripts, the root
 * layout reads it from x-nonce for the one inline script of ours, and the
 * finished policy goes on the response. API routes return JSON and get none.
 */
export default async function proxy(request: NextRequest) {
  if (isStaticFileRequest(request)) return NextResponse.next();
  const response = await proxyWithPolicy(request);
  pinReadsAfterServerAction(request, response);
  return response;
}

/**
 * A server action may have written, and the page then refetches through
 * requests of its own. With read replicas configured, the stickiness cookie
 * sends those to the primary so they see the write. An action is an opaque
 * POST from here, so every one sets it; route handlers set it themselves,
 * and only when they wrote (lib/db/requestRouting.ts).
 */
function pinReadsAfterServerAction(
  request: NextRequest,
  response: Response
): void {
  if (
    request.method !== "POST" ||
    !request.headers.has("next-action") ||
    !isReplicaRoutingEnabled()
  ) {
    return;
  }
  const cookie = primaryStickyCookie();
  if (cookie) response.headers.append("Set-Cookie", cookie);
}

async function proxyWithPolicy(request: NextRequest) {
  const mode = getCspMode();
  if (mode === "off" || request.nextUrl.pathname.startsWith("/api/")) {
    return middlewareWithPreferences(request);
  }

  const nonce = generateCspNonce();
  const policy = buildContentSecurityPolicy({ nonce });
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(CSP_NONCE_HEADER, nonce);
  requestHeaders.set(CSP_HEADER, policy);

  // The locale middleware forwards the request headers it is given to the
  // route, so the nonce travels with a request that already carries it.
  const response = await middlewareWithPreferences(
    new NextRequest(request, {
      headers: requestHeaders,
      nextConfig: { basePath: request.nextUrl.basePath },
    })
  );
  response.headers.set(cspHeaderName(mode), policy);
  return response;
}

export const config = {
  // Match internationalized pathnames and API routes (for external API access control)
  matcher: [
    // The bare root. The catch-all below is built as `${basePath}/(...)`
    // under a path prefix, which never matches a request for the prefix
    // itself, so that URL would 404 instead of being sent to the localized
    // home page. At the root install this entry is redundant.
    "/",
    // Match all API routes (for external API access control)
    "/api/:path*",
    // Every other path but Next's static folder and its image endpoint. The
    // first segment of a page route is a parameter, so no prefix and no dot
    // marks a path as a file, and a path left out here skips this proxy.
    // proxy() passes reads of the app's static files through itself.
    "/((?!_next/static/|_next/image$).*)",
  ],
};
