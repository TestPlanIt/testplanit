import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock next-auth/jwt
vi.mock("next-auth/jwt", () => ({
  getToken: vi.fn(),
}));

// Mock next-intl/middleware. The real one forwards the request headers it is
// handed, which the CSP tests below rely on.
vi.mock("next-intl/middleware", async () => {
  const { NextResponse } = await import("next/server");
  return {
    default: vi.fn(() =>
      vi.fn((request: NextRequest) =>
        NextResponse.next({ request: { headers: request.headers } })
      )
    ),
  };
});

// Mock i18n/navigation
vi.mock("./i18n/navigation", () => ({
  locales: ["en-US", "de-DE"],
  defaultLocale: "en-US",
}));

// Mock lib/session-cache (used for the isApi short-TTL re-check, so tests
// don't hit a real DB/Valkey connection)
vi.mock("~/lib/session-cache", () => ({
  getCachedSessionUser: vi.fn(),
}));

// Mock the live-token lookup the rate limit uses, and the limiter itself, so
// tests reach neither the database nor Valkey.
vi.mock("~/lib/api-token-auth", () => ({
  extractBearerToken: (request: NextRequest) =>
    request.headers.get("authorization")?.slice("Bearer ".length) ?? null,
  isLiveApiToken: vi.fn(async () => true),
}));
vi.mock("~/lib/api-rate-limit", () => ({
  checkApiRateLimit: vi.fn(async () => ({
    allowed: true,
    limit: 1000,
    remaining: 999,
    resetAt: Math.floor(Date.now() / 1000) + 3600,
  })),
}));

import { getToken } from "next-auth/jwt";
import { checkApiRateLimit } from "~/lib/api-rate-limit";
import { isLiveApiToken } from "~/lib/api-token-auth";
import { getCachedSessionUser } from "~/lib/session-cache";
import middlewareWithPreferences, { config } from "./proxy";

const mockGetToken = getToken as ReturnType<typeof vi.fn>;
const mockGetCachedSessionUser = getCachedSessionUser as ReturnType<
  typeof vi.fn
>;

// A signed-in account as the session cache returns it. A page request whose
// account row is missing is sent to sign-in, so a test of a live session
// supplies one.
const liveSessionUser = {
  authMethod: "SSO",
  passwordChangedAt: null,
  isActive: true,
  isDeleted: false,
};

// Helper to create a mock NextRequest
function createMockRequest(
  url: string,
  headers: Record<string, string> = {}
): NextRequest {
  const request = new NextRequest(new URL(url, "http://localhost:3000"), {
    headers: new Headers(headers),
  });
  return request;
}

describe("External API Access Control", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXTAUTH_SECRET = "test-secret";
    // Default: no cached user (cache miss / DB unreachable) — matches
    // pre-fix behavior of trusting token.isApi alone, so existing tests
    // don't need to know about the cache re-check.
    mockGetCachedSessionUser.mockResolvedValue(null);
  });

  afterEach(() => {
    delete process.env.NEXTAUTH_SECRET;
  });

  describe("isExternalApiRequest detection", () => {
    it("should treat requests with sec-fetch-site: same-origin as browser requests", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        isApi: false,
      });

      const request = createMockRequest("/api/model/users", {
        "sec-fetch-site": "same-origin",
      });

      const response = await middlewareWithPreferences(request);

      // Should allow the request (not return 403)
      expect(response.status).not.toBe(403);
    });

    it("should treat requests with sec-fetch-site: same-site as browser requests", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        isApi: false,
      });

      const request = createMockRequest("/api/model/users", {
        "sec-fetch-site": "same-site",
      });

      const response = await middlewareWithPreferences(request);

      expect(response.status).not.toBe(403);
    });

    it("should treat requests with matching origin header as browser requests", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        isApi: false,
      });

      const request = createMockRequest("/api/model/users", {
        origin: "http://localhost:3000",
        host: "localhost:3000",
      });

      const response = await middlewareWithPreferences(request);

      expect(response.status).not.toBe(403);
    });

    it("should treat requests with matching referer header as browser requests", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        isApi: false,
      });

      const request = createMockRequest("/api/model/users", {
        referer: "http://localhost:3000/dashboard",
        host: "localhost:3000",
      });

      const response = await middlewareWithPreferences(request);

      expect(response.status).not.toBe(403);
    });

    it("should treat requests without browser headers as external API requests", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        isApi: false,
      });

      // No browser-specific headers - simulates curl/Postman/external script
      const request = createMockRequest("/api/model/users", {});

      const response = await middlewareWithPreferences(request);

      expect(response.status).toBe(403);
      const body = await response.json();
      expect(body.error).toBe(
        "External API access not enabled for this account"
      );
    });
  });

  describe("API access rules", () => {
    it("should allow ADMIN users for external API requests regardless of isApi flag", async () => {
      mockGetToken.mockResolvedValue({
        sub: "admin-123",
        access: "ADMIN",
        isApi: false, // Even with isApi: false
      });

      const request = createMockRequest("/api/model/users", {});

      const response = await middlewareWithPreferences(request);

      expect(response.status).not.toBe(403);
    });

    it("should allow users with isApi: true for external API requests", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        isApi: true,
      });

      const request = createMockRequest("/api/model/users", {});

      const response = await middlewareWithPreferences(request);

      expect(response.status).not.toBe(403);
    });

    it("should block users with isApi: false for external API requests", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        isApi: false,
      });

      const request = createMockRequest("/api/model/users", {});

      const response = await middlewareWithPreferences(request);

      expect(response.status).toBe(403);
    });

    it("should block users with undefined isApi for external API requests", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        // isApi not set - simulates old JWT tokens
      });

      const request = createMockRequest("/api/model/users", {});

      const response = await middlewareWithPreferences(request);

      expect(response.status).toBe(403);
    });

    it("should allow PROJECTADMIN users with isApi: true for external API requests", async () => {
      mockGetToken.mockResolvedValue({
        sub: "projectadmin-123",
        access: "PROJECTADMIN",
        isApi: true,
      });

      const request = createMockRequest("/api/model/projects", {});

      const response = await middlewareWithPreferences(request);

      expect(response.status).not.toBe(403);
    });

    it("should block PROJECTADMIN users with isApi: false for external API requests", async () => {
      mockGetToken.mockResolvedValue({
        sub: "projectadmin-123",
        access: "PROJECTADMIN",
        isApi: false,
      });

      const request = createMockRequest("/api/model/projects", {});

      const response = await middlewareWithPreferences(request);

      expect(response.status).toBe(403);
    });
  });

  describe("Auth routes exemption", () => {
    it("should not apply API access control to /api/auth routes", async () => {
      // No token - but auth routes should be accessible
      mockGetToken.mockResolvedValue(null);

      const request = createMockRequest("/api/auth/signin", {});

      const response = await middlewareWithPreferences(request);

      // Should not block auth routes
      expect(response.status).not.toBe(403);
    });

    it("should not apply API access control to /api/auth/callback routes", async () => {
      mockGetToken.mockResolvedValue(null);

      const request = createMockRequest("/api/auth/callback/google", {});

      const response = await middlewareWithPreferences(request);

      expect(response.status).not.toBe(403);
    });
  });

  describe("Version route exemption", () => {
    it("passes /api/version through without reading the session", async () => {
      const request = createMockRequest("/api/version", {});

      const response = await middlewareWithPreferences(request);

      expect(response.status).toBe(200);
      expect(mockGetToken).not.toHaveBeenCalled();
    });
  });

  describe("Unauthenticated requests", () => {
    it("should pass through unauthenticated API requests to route handler", async () => {
      mockGetToken.mockResolvedValue(null);

      const request = createMockRequest("/api/model/users", {});

      const response = await middlewareWithPreferences(request);

      // Should not block at proxy level - let route handler return 401
      expect(response.status).not.toBe(403);
    });
  });

  describe("Different API endpoints", () => {
    it("should apply access control to /api/model routes", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        isApi: false,
      });

      const request = createMockRequest("/api/model/projects", {});

      const response = await middlewareWithPreferences(request);

      expect(response.status).toBe(403);
    });

    it("should apply access control to /api/search routes", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        isApi: false,
      });

      const request = createMockRequest("/api/search", {});

      const response = await middlewareWithPreferences(request);

      expect(response.status).toBe(403);
    });

    it("should apply access control to nested API routes", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        isApi: false,
      });

      const request = createMockRequest(
        "/api/projects/123/cases/bulk-edit",
        {}
      );

      const response = await middlewareWithPreferences(request);

      expect(response.status).toBe(403);
    });
  });

  describe("Share route exemption", () => {
    it("should not apply API access control to /api/share routes (unauthenticated)", async () => {
      mockGetToken.mockResolvedValue(null);

      const request = createMockRequest("/api/share/abc123/report", {});

      const response = await middlewareWithPreferences(request);

      expect(response.status).not.toBe(403);
    });

    it("should not apply API access control to /api/share routes (authenticated non-API user)", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        isApi: false,
      });

      const request = createMockRequest("/api/share/abc123/report", {});

      const response = await middlewareWithPreferences(request);

      expect(response.status).not.toBe(403);
    });

    it("should not apply API access control to /api/share metadata routes", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        isApi: false,
      });

      const request = createMockRequest("/api/share/abc123", {});

      const response = await middlewareWithPreferences(request);

      expect(response.status).not.toBe(403);
    });

    it("no longer exempts requests carrying x-shared-report-bypass (forgeable header)", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        isApi: false,
      });

      // The internal share-replay fetch carries no cookies, so it never
      // reaches this branch; a cookie-bearing request with the header is a
      // forgery attempt and gets the normal external-API treatment.
      const request = createMockRequest("/api/reports/automation-trends", {
        "x-shared-report-bypass": "true",
      });

      const response = await middlewareWithPreferences(request);

      expect(response.status).toBe(403);
    });

    it("should still block non-share API routes without the bypass header", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        isApi: false,
      });

      const request = createMockRequest("/api/reports/automation-trends", {});

      const response = await middlewareWithPreferences(request);

      expect(response.status).toBe(403);
    });
  });

  describe("OAuth integration route exemption", () => {
    it("should not apply API access control to the Jira OAuth callback route", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        isApi: false,
      });

      // Simulates the real-world redirect: Atlassian navigates the user's
      // browser back to us with no same-origin signals at all.
      const request = createMockRequest(
        "/api/integrations/oauth/jira/callback?code=abc&state=xyz",
        {}
      );

      const response = await middlewareWithPreferences(request);

      expect(response.status).not.toBe(403);
    });

    it("should not apply API access control to the OAuth auth (redirect-out) route", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        isApi: false,
      });

      const request = createMockRequest(
        "/api/integrations/oauth/github/auth",
        {}
      );

      const response = await middlewareWithPreferences(request);

      expect(response.status).not.toBe(403);
    });

    it("should still block unrelated routes nested under /api/integrations", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        isApi: false,
      });

      const request = createMockRequest("/api/integrations/jira/test-info", {});

      const response = await middlewareWithPreferences(request);

      expect(response.status).toBe(403);
    });
  });

  describe("isApi short-TTL cache re-check", () => {
    it("should allow a request when the JWT's isApi is stale but the cache reflects a fresh grant", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        isApi: false, // stale — baked in before the admin enabled API access
      });
      mockGetCachedSessionUser.mockResolvedValue({ isApi: true });

      const request = createMockRequest("/api/model/users", {});

      const response = await middlewareWithPreferences(request);

      expect(response.status).not.toBe(403);
      expect(mockGetCachedSessionUser).toHaveBeenCalledWith("user-123");
    });

    it("should still block when both the JWT and the cache say isApi is false", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        isApi: false,
      });
      mockGetCachedSessionUser.mockResolvedValue({ isApi: false });

      const request = createMockRequest("/api/model/users", {});

      const response = await middlewareWithPreferences(request);

      expect(response.status).toBe(403);
    });

    it("should not consult the cache when the JWT already grants isApi", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        isApi: true,
      });

      const request = createMockRequest("/api/model/users", {});

      const response = await middlewareWithPreferences(request);

      expect(response.status).not.toBe(403);
      expect(mockGetCachedSessionUser).not.toHaveBeenCalled();
    });

    it("should still block when the cache lookup misses (e.g. DB unreachable)", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        isApi: false,
      });
      mockGetCachedSessionUser.mockResolvedValue(null);

      const request = createMockRequest("/api/model/users", {});

      const response = await middlewareWithPreferences(request);

      expect(response.status).toBe(403);
    });
  });
  describe("Stale session cookie on page routes", () => {
    const pageHeaders = { "sec-fetch-site": "same-origin" };

    it("redirects to the localized sign-in with a reason and clears the cookie when the password changed since the token was issued", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        passwordChangedAt: null, // issued before the user's first-ever change
      });
      mockGetCachedSessionUser.mockResolvedValue({
        authMethod: "INTERNAL",
        passwordChangedAt: "2026-06-01T00:00:00.000Z",
        isActive: true,
      });

      const response = await middlewareWithPreferences(
        createMockRequest("/en-US/users/profile/user-123", pageHeaders)
      );

      expect(response.status).toBe(307);
      const location = new URL(response.headers.get("location")!);
      expect(location.pathname).toBe("/en-US/signin");
      expect(location.searchParams.get("error")).toBe("SessionEnded");
      // Never clear the cookie here: this request's cookie may be older than
      // the one the browser now holds.
      expect(response.headers.get("set-cookie")).toBeNull();
    });

    it("redirects a deactivated user whatever their auth method", async () => {
      mockGetToken.mockResolvedValue({ sub: "user-123", access: "USER" });
      mockGetCachedSessionUser.mockResolvedValue({
        authMethod: "SSO",
        passwordChangedAt: null,
        isActive: false,
      });

      const response = await middlewareWithPreferences(
        createMockRequest("/en-US/projects", pageHeaders)
      );

      expect(response.status).toBe(307);
      expect(new URL(response.headers.get("location")!).pathname).toBe(
        "/en-US/signin"
      );
    });

    it("redirects a deleted user whatever their auth method", async () => {
      mockGetToken.mockResolvedValue({ sub: "user-123", access: "USER" });
      mockGetCachedSessionUser.mockResolvedValue({
        authMethod: "SSO",
        passwordChangedAt: null,
        isActive: true,
        isDeleted: true,
      });

      const response = await middlewareWithPreferences(
        createMockRequest("/en-US/projects", pageHeaders)
      );

      expect(response.status).toBe(307);
      const location = new URL(response.headers.get("location")!);
      expect(location.pathname).toBe("/en-US/signin");
      expect(location.searchParams.get("error")).toBe("SessionEnded");
    });

    it("passes through when the token carries the current timestamp", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        passwordChangedAt: "2026-06-01T00:00:00.000Z",
      });
      mockGetCachedSessionUser.mockResolvedValue({
        authMethod: "INTERNAL",
        passwordChangedAt: "2026-06-01T00:00:00.000Z",
        isActive: true,
      });

      const response = await middlewareWithPreferences(
        createMockRequest("/en-US/projects", pageHeaders)
      );

      expect(response.status).not.toBe(307);
    });

    it("ignores password timestamps for SSO-only users", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        passwordChangedAt: null,
      });
      mockGetCachedSessionUser.mockResolvedValue({
        authMethod: "SSO",
        passwordChangedAt: "2026-06-01T00:00:00.000Z",
        isActive: true,
      });

      const response = await middlewareWithPreferences(
        createMockRequest("/en-US/projects", pageHeaders)
      );

      expect(response.status).not.toBe(307);
    });

    it("sends a token whose account row is gone to sign-in, and never runs the check on public routes", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        passwordChangedAt: null,
      });
      mockGetCachedSessionUser.mockResolvedValue(null);

      let response = await middlewareWithPreferences(
        createMockRequest("/en-US/projects", pageHeaders)
      );
      expect(response.status).toBe(307);
      const location = new URL(response.headers.get("location")!);
      expect(location.pathname).toBe("/en-US/signin");
      expect(location.searchParams.get("error")).toBe("SessionEnded");
      expect(response.headers.get("set-cookie")).toBeNull();

      mockGetCachedSessionUser.mockClear();
      response = await middlewareWithPreferences(
        createMockRequest("/en-US/share/some-token", pageHeaders)
      );
      expect(mockGetCachedSessionUser).not.toHaveBeenCalled();
    });
  });
  describe("Signed-in visitor on the sign-in page", () => {
    const pageHeaders = { "sec-fetch-site": "same-origin" };
    const liveUser = {
      authMethod: "INTERNAL",
      passwordChangedAt: null,
      isActive: true,
    };

    beforeEach(() => {
      process.env.NEXTAUTH_URL = "http://localhost:3000";
    });

    afterEach(() => {
      delete process.env.NEXTAUTH_URL;
    });

    it("sends a signed-in visitor to the localized home page", async () => {
      mockGetToken.mockResolvedValue({ sub: "user-123", access: "USER" });
      mockGetCachedSessionUser.mockResolvedValue(liveUser);

      const response = await middlewareWithPreferences(
        createMockRequest("/en-US/signin", pageHeaders)
      );

      expect(response.status).toBe(307);
      expect(new URL(response.headers.get("location")!).pathname).toBe(
        "/en-US/"
      );
    });

    it("honours a same-origin callbackUrl", async () => {
      mockGetToken.mockResolvedValue({ sub: "user-123", access: "USER" });
      mockGetCachedSessionUser.mockResolvedValue(liveUser);

      const response = await middlewareWithPreferences(
        createMockRequest(
          "/en-US/signin?callbackUrl=%2Fen-US%2Fprojects%2Frepository%2F1",
          pageHeaders
        )
      );

      expect(response.status).toBe(307);
      expect(new URL(response.headers.get("location")!).pathname).toBe(
        "/en-US/projects/repository/1"
      );
    });

    it.each([
      "/.//evil.example/login",
      "/..//evil.example",
      "/%2e//evil.example",
      "/x/..//evil.example",
      "http:evil.example",
    ])(
      "goes home for %s, which only looks like a path of the app",
      async (value) => {
        mockGetToken.mockResolvedValue({ sub: "user-123", access: "USER" });
        mockGetCachedSessionUser.mockResolvedValue(liveUser);

        const response = await middlewareWithPreferences(
          createMockRequest(
            `/en-US/signin?callbackUrl=${encodeURIComponent(value)}`,
            pageHeaders
          )
        );

        expect(response.status).toBe(307);
        const location = new URL(response.headers.get("location")!);
        expect(location.pathname).toBe("/en-US/");
        expect(location.host).not.toContain("evil");
      }
    );

    it("ignores an off-site callbackUrl and goes home instead", async () => {
      mockGetToken.mockResolvedValue({ sub: "user-123", access: "USER" });
      mockGetCachedSessionUser.mockResolvedValue(liveUser);

      const response = await middlewareWithPreferences(
        createMockRequest(
          "/en-US/signin?callbackUrl=https%3A%2F%2Fevil.example%2Fphish",
          pageHeaders
        )
      );

      expect(response.status).toBe(307);
      const location = new URL(response.headers.get("location")!);
      expect(location.origin).toBe("http://localhost:3000");
      expect(location.pathname).toBe("/en-US/");
    });

    it("sends a session the server no longer honours back with the reason, without touching the cookie", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        passwordChangedAt: null,
      });
      mockGetCachedSessionUser.mockResolvedValue({
        ...liveUser,
        passwordChangedAt: "2026-06-01T00:00:00.000Z",
      });

      const response = await middlewareWithPreferences(
        createMockRequest("/en-US/signin", pageHeaders)
      );

      expect(response.status).toBe(307);
      const location = new URL(response.headers.get("location")!);
      expect(location.pathname).toBe("/en-US/signin");
      expect(location.searchParams.get("error")).toBe("SessionEnded");
      expect(response.headers.get("set-cookie")).toBeNull();
    });

    it("keeps the way back when it sends an ended session back with the reason", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        passwordChangedAt: null,
      });
      mockGetCachedSessionUser.mockResolvedValue({
        ...liveUser,
        passwordChangedAt: "2026-06-01T00:00:00.000Z",
      });
      const link = "/verify-email?email=new%40b.example&token=abc123";

      const response = await middlewareWithPreferences(
        createMockRequest(
          `/en-US/signin?callbackUrl=${encodeURIComponent(link)}&x=1`,
          pageHeaders
        )
      );

      expect(response.status).toBe(307);
      const location = new URL(response.headers.get("location")!);
      expect(location.pathname).toBe("/en-US/signin");
      expect(location.searchParams.get("error")).toBe("SessionEnded");
      expect(location.searchParams.get("callbackUrl")).toBe(link);
      expect([...location.searchParams.keys()].sort()).toEqual([
        "callbackUrl",
        "error",
      ]);
    });

    it.each([
      "https://evil.example/phish",
      "//evil.example/x",
      "/.//evil.example/login",
      "javascript:alert(1)",
    ])(
      "sends an ended session back without the way back %s, which leaves the app",
      async (value) => {
        mockGetToken.mockResolvedValue({ sub: "user-gone", access: "USER" });
        mockGetCachedSessionUser.mockResolvedValue(null);

        const response = await middlewareWithPreferences(
          createMockRequest(
            `/en-US/signin?callbackUrl=${encodeURIComponent(value)}`,
            pageHeaders
          )
        );

        expect(response.status).toBe(307);
        const location = new URL(response.headers.get("location")!);
        expect(location.host).toBe("localhost:3000");
        expect(location.pathname).toBe("/en-US/signin");
        expect(location.searchParams.get("error")).toBe("SessionEnded");
        expect(location.searchParams.has("callbackUrl")).toBe(false);
      }
    );

    it("renders the page for an ended session that already carries the reason", async () => {
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        passwordChangedAt: null,
      });
      mockGetCachedSessionUser.mockResolvedValue({
        ...liveUser,
        passwordChangedAt: "2026-06-01T00:00:00.000Z",
      });

      const response = await middlewareWithPreferences(
        createMockRequest("/en-US/signin?error=SessionEnded", pageHeaders)
      );

      expect(response.status).not.toBe(307);
    });

    it("sends a browser that still holds a VALID cookie home even if it arrives with error=SessionEnded", async () => {
      // A raced request with an older cookie triggered the redirect, but the
      // browser followed it with the newer cookie it already had.
      mockGetToken.mockResolvedValue({
        sub: "user-123",
        access: "USER",
        passwordChangedAt: "2026-06-01T00:00:00.000Z",
      });
      mockGetCachedSessionUser.mockResolvedValue({
        ...liveUser,
        passwordChangedAt: "2026-06-01T00:00:00.000Z",
      });

      const response = await middlewareWithPreferences(
        createMockRequest("/en-US/signin?error=SessionEnded", pageHeaders)
      );

      expect(response.status).toBe(307);
      expect(new URL(response.headers.get("location")!).pathname).toBe(
        "/en-US/"
      );
    });

    it("sends a token whose account row is gone back with the reason, without touching the cookie", async () => {
      mockGetToken.mockResolvedValue({ sub: "user-gone", access: "USER" });
      mockGetCachedSessionUser.mockResolvedValue(null);

      const response = await middlewareWithPreferences(
        createMockRequest("/en-US/signin", pageHeaders)
      );

      expect(response.status).toBe(307);
      const location = new URL(response.headers.get("location")!);
      expect(location.pathname).toBe("/en-US/signin");
      expect(location.searchParams.get("error")).toBe("SessionEnded");
      expect(response.headers.get("set-cookie")).toBeNull();
    });

    it("renders the page for a token whose account row is gone once it carries the reason", async () => {
      mockGetToken.mockResolvedValue({ sub: "user-gone", access: "USER" });
      mockGetCachedSessionUser.mockResolvedValue(null);

      const response = await middlewareWithPreferences(
        createMockRequest("/en-US/signin?error=SessionEnded", pageHeaders)
      );

      expect(response.status).not.toBe(307);
    });

    it("lets an anonymous visitor through", async () => {
      mockGetToken.mockResolvedValue(null);

      const response = await middlewareWithPreferences(
        createMockRequest("/en-US/signin", pageHeaders)
      );

      expect(response.status).not.toBe(307);
    });

    it("still shows the page for NextAuth error redirects", async () => {
      mockGetToken.mockResolvedValue({ sub: "user-123", access: "USER" });

      const response = await middlewareWithPreferences(
        createMockRequest(
          "/en-US/signin?error=OAuthAccountNotLinked",
          pageHeaders
        )
      );

      expect(response.status).not.toBe(307);
      expect(mockGetToken).not.toHaveBeenCalled();
    });
  });
});

// Installs served under a path prefix (next.config basePath). Next strips the
// prefix from request.nextUrl.pathname and restores it when a cloned NextURL
// is formatted, so the proxy must read and build every URL through nextUrl.
// These tests build requests the way the Next server does under a prefix and
// check that every branch sees the same paths as at the root and sends the
// browser back inside the prefix.
describe("Path-prefixed install (basePath)", () => {
  const BASE = "/testplanit";
  const pageHeaders = { "sec-fetch-site": "same-origin" };
  const liveUser = {
    authMethod: "INTERNAL",
    passwordChangedAt: null,
    isActive: true,
  };

  function createPrefixedRequest(
    path: string,
    headers: Record<string, string> = {}
  ): NextRequest {
    return new NextRequest(new URL(`${BASE}${path}`, "http://localhost:3000"), {
      headers: new Headers(headers),
      nextConfig: { basePath: BASE },
    });
  }

  const locationOf = (response: Response) =>
    new URL(response.headers.get("location")!);

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXTAUTH_SECRET = "test-secret";
    process.env.NEXTAUTH_URL = `http://localhost:3000${BASE}/api/auth`;
    mockGetCachedSessionUser.mockResolvedValue(liveSessionUser);
  });

  afterEach(() => {
    delete process.env.NEXTAUTH_SECRET;
    delete process.env.NEXTAUTH_URL;
    delete process.env.IS_TRIAL_INSTANCE;
    delete process.env.TRIAL_END_DATE;
  });

  it("still applies the external API access gate under the prefix", async () => {
    mockGetToken.mockResolvedValue({
      sub: "user-123",
      access: "USER",
      isApi: false,
    });

    const response = await middlewareWithPreferences(
      createPrefixedRequest("/api/model/users", {})
    );

    expect(response.status).toBe(403);
  });

  it("still exempts the auth, health and version routes under the prefix", async () => {
    for (const path of ["/api/auth/session", "/api/health", "/api/version"]) {
      const response = await middlewareWithPreferences(
        createPrefixedRequest(path, {})
      );
      expect(response.status).toBe(200);
      expect(mockGetToken).not.toHaveBeenCalled();
    }
  });

  it("sends an anonymous visitor to the sign-in page inside the prefix", async () => {
    mockGetToken.mockResolvedValue(null);

    const response = await middlewareWithPreferences(
      createPrefixedRequest("/en-US/projects?tab=runs", pageHeaders)
    );

    expect(response.status).toBe(307);
    const location = locationOf(response);
    expect(location.pathname).toBe(`${BASE}/en-US/signin`);
    expect(location.origin).toBe("http://localhost:3000");
  });

  it("rewrites a link-preview bot to the preview route inside the prefix", async () => {
    mockGetToken.mockResolvedValue(null);

    const response = await middlewareWithPreferences(
      createPrefixedRequest("/en-US/projects/repository/5/123", {
        "user-agent":
          "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
      })
    );

    expect(response.status).toBe(200);
    expect(
      new URL(response.headers.get("x-middleware-rewrite")!).pathname
    ).toBe(`${BASE}/api/link-preview`);
    expect(
      response.headers.get("x-middleware-request-x-link-preview-path")
    ).toBe("/en-US/projects/repository/5/123");
  });

  it("localizes an emailed /share link inside the prefix", async () => {
    mockGetToken.mockResolvedValue(null);

    const response = await middlewareWithPreferences(
      createPrefixedRequest("/share/abc123", pageHeaders)
    );

    expect(response.status).toBe(307);
    expect(locationOf(response).pathname).toBe(`${BASE}/en-US/share/abc123`);
  });

  it("canonicalizes a project-prefixed record key inside the prefix", async () => {
    const response = await middlewareWithPreferences(
      createPrefixedRequest(
        "/en-US/projects/repository/5/PROJECT-TC-1234",
        pageHeaders
      )
    );

    expect(response.status).toBe(307);
    expect(locationOf(response).pathname).toBe(
      `${BASE}/en-US/projects/repository/5/1234`
    );
  });

  it("sends a user who must verify 2FA to the verify page inside the prefix", async () => {
    mockGetToken.mockResolvedValue({
      sub: "user-123",
      access: "USER",
      twoFactorRequired: true,
      twoFactorVerified: false,
    });

    const response = await middlewareWithPreferences(
      createPrefixedRequest("/en-US/projects", pageHeaders)
    );

    expect(response.status).toBe(307);
    expect(locationOf(response).pathname).toBe(
      `${BASE}/en-US/auth/two-factor-verify`
    );
  });

  it("sends a user who must change their password to the force-change page inside the prefix", async () => {
    mockGetToken.mockResolvedValue({
      sub: "user-123",
      access: "USER",
      mustChangePassword: true,
    });

    const response = await middlewareWithPreferences(
      createPrefixedRequest("/en-US/projects", pageHeaders)
    );

    expect(response.status).toBe(307);
    expect(locationOf(response).pathname).toBe(
      `${BASE}/en-US/auth/force-change-password`
    );

    // The page itself and its API are let through, as at the root.
    const onPage = await middlewareWithPreferences(
      createPrefixedRequest("/en-US/auth/force-change-password", pageHeaders)
    );
    expect(onPage.status).not.toBe(307);
  });

  it("sends an ended session to sign-in with the reason, inside the prefix", async () => {
    mockGetToken.mockResolvedValue({
      sub: "user-123",
      access: "USER",
      passwordChangedAt: null,
    });
    mockGetCachedSessionUser.mockResolvedValue({
      authMethod: "INTERNAL",
      passwordChangedAt: "2026-06-01T00:00:00.000Z",
      isActive: true,
    });

    const response = await middlewareWithPreferences(
      createPrefixedRequest("/en-US/projects", pageHeaders)
    );

    expect(response.status).toBe(307);
    const location = locationOf(response);
    expect(location.pathname).toBe(`${BASE}/en-US/signin`);
    expect(location.searchParams.get("error")).toBe("SessionEnded");
  });

  it("sends a signed-in visitor on the sign-in page home inside the prefix", async () => {
    mockGetToken.mockResolvedValue({ sub: "user-123", access: "USER" });
    mockGetCachedSessionUser.mockResolvedValue(liveUser);

    const response = await middlewareWithPreferences(
      createPrefixedRequest("/en-US/signin", pageHeaders)
    );

    expect(response.status).toBe(307);
    expect(locationOf(response).pathname).toBe(`${BASE}/en-US/`);
  });

  it("prefixes a root-relative callbackUrl exactly once", async () => {
    mockGetToken.mockResolvedValue({ sub: "user-123", access: "USER" });
    mockGetCachedSessionUser.mockResolvedValue(liveUser);

    const unprefixed = await middlewareWithPreferences(
      createPrefixedRequest(
        "/en-US/signin?callbackUrl=%2Fen-US%2Fprojects%2Frepository%2F1",
        pageHeaders
      )
    );
    expect(locationOf(unprefixed).pathname).toBe(
      `${BASE}/en-US/projects/repository/1`
    );

    const prefixed = await middlewareWithPreferences(
      createPrefixedRequest(
        `/en-US/signin?callbackUrl=${encodeURIComponent(`${BASE}/en-US/projects/repository/1`)}`,
        pageHeaders
      )
    );
    expect(locationOf(prefixed).pathname).toBe(
      `${BASE}/en-US/projects/repository/1`
    );
  });

  it("sends a non-admin away from admin pages to the prefixed home", async () => {
    mockGetToken.mockResolvedValue({ sub: "user-123", access: "USER" });
    mockGetCachedSessionUser.mockResolvedValue(liveUser);

    const response = await middlewareWithPreferences(
      createPrefixedRequest("/en-US/admin/users?x=1", pageHeaders)
    );

    expect(response.status).toBe(307);
    const location = locationOf(response);
    // NextURL normalizes the trailing slash away when it formats.
    expect(location.pathname).toBe(`${BASE}/en-US`);
    expect(location.search).toBe("");
  });

  it("adds the preferred locale inside the prefix", async () => {
    mockGetToken.mockResolvedValue({ sub: "user-123", access: "USER" });
    mockGetCachedSessionUser.mockResolvedValue(liveUser);

    const response = await middlewareWithPreferences(
      createPrefixedRequest("/projects", {
        ...pageHeaders,
        cookie: "NEXT_LOCALE=en-US",
      })
    );

    expect(response.status).toBe(307);
    expect(locationOf(response).pathname).toBe(`${BASE}/en-US/projects`);
  });

  it("sends an expired trial to the trial page inside the prefix", async () => {
    process.env.IS_TRIAL_INSTANCE = "true";
    process.env.TRIAL_END_DATE = "2000-01-01T00:00:00.000Z";

    const response = await middlewareWithPreferences(
      createPrefixedRequest("/en-US/projects", pageHeaders)
    );

    expect(response.status).toBe(307);
    expect(locationOf(response).pathname).toBe(`${BASE}/en-US/trial-expired`);
  });
});

describe("Content-Security-Policy", () => {
  const pageHeaders = { "sec-fetch-site": "same-origin" };
  const signedIn = {
    sub: "user-123",
    access: "USER",
    isApi: false,
    locale: "en-US",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXTAUTH_SECRET = "test-secret";
    delete process.env.CSP_MODE;
    mockGetCachedSessionUser.mockResolvedValue(liveSessionUser);
    mockGetToken.mockResolvedValue(signedIn);
  });

  afterEach(() => {
    delete process.env.NEXTAUTH_SECRET;
    delete process.env.CSP_MODE;
  });

  it("enforces by default: a page response carries the policy with a nonce", async () => {
    const response = await middlewareWithPreferences(
      createMockRequest("/en-US/projects", pageHeaders)
    );

    const policy = response.headers.get("Content-Security-Policy");
    expect(policy).toMatch(
      /script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/
    );
    expect(policy).toContain("report-uri /api/csp-report");
    expect(
      response.headers.get("Content-Security-Policy-Report-Only")
    ).toBeNull();
  });

  it("only reports when CSP_MODE=report-only", async () => {
    process.env.CSP_MODE = "report-only";
    const response = await middlewareWithPreferences(
      createMockRequest("/en-US/projects", pageHeaders)
    );

    expect(
      response.headers.get("Content-Security-Policy-Report-Only")
    ).toContain("script-src 'self' 'nonce-");
    expect(response.headers.get("Content-Security-Policy")).toBeNull();
  });

  it("sends no policy when CSP_MODE=off", async () => {
    process.env.CSP_MODE = "off";
    const response = await middlewareWithPreferences(
      createMockRequest("/en-US/projects", pageHeaders)
    );

    expect(response.headers.get("Content-Security-Policy")).toBeNull();
    expect(
      response.headers.get("Content-Security-Policy-Report-Only")
    ).toBeNull();
  });

  it("hands Next and the layout the same nonce through the request headers", async () => {
    const response = await middlewareWithPreferences(
      createMockRequest("/en-US/projects", pageHeaders)
    );

    const policy = response.headers.get("Content-Security-Policy")!;
    const nonce = /'nonce-([^']+)'/.exec(policy)![1];
    // NextResponse.next({ request }) forwards request headers to the route
    // as x-middleware-request-* headers.
    expect(response.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
    expect(
      response.headers.get("x-middleware-request-content-security-policy")
    ).toBe(policy);
  });

  it("mints a fresh nonce for every request", async () => {
    const first = await middlewareWithPreferences(
      createMockRequest("/en-US/projects", pageHeaders)
    );
    const second = await middlewareWithPreferences(
      createMockRequest("/en-US/projects", pageHeaders)
    );
    expect(first.headers.get("Content-Security-Policy")).not.toBe(
      second.headers.get("Content-Security-Policy")
    );
  });

  it("leaves API responses without a policy", async () => {
    const response = await middlewareWithPreferences(
      createMockRequest("/api/model/users", pageHeaders)
    );
    expect(response.headers.get("Content-Security-Policy")).toBeNull();
    expect(
      response.headers.get("Content-Security-Policy-Report-Only")
    ).toBeNull();
  });

  it("lets the browser post violation reports without a session or API flag", async () => {
    mockGetToken.mockResolvedValue(null);
    const response = await middlewareWithPreferences(
      new NextRequest(new URL("/api/csp-report", "http://localhost:3000"), {
        method: "POST",
      })
    );
    expect(response.status).toBe(200);
    expect(mockGetToken).not.toHaveBeenCalled();
  });

  it("keeps the path prefix when it rebuilds the request", async () => {
    mockGetToken.mockResolvedValue(null);
    const response = await middlewareWithPreferences(
      new NextRequest(
        new URL("/testplanit/en-US/projects", "http://localhost:3000"),
        {
          headers: new Headers(pageHeaders),
          nextConfig: { basePath: "/testplanit" },
        }
      )
    );

    expect(response.status).toBe(307);
    expect(new URL(response.headers.get("location")!).pathname).toBe(
      "/testplanit/en-US/signin"
    );
    expect(response.headers.get("Content-Security-Policy")).toContain(
      "'nonce-"
    );
  });
});

describe("Read replicas: pinning reads after a server action", () => {
  const pageHeaders = { "sec-fetch-site": "same-origin" };

  function actionRequest(headers: Record<string, string> = {}): NextRequest {
    return new NextRequest(
      new URL("/en-US/projects/overview/1", "http://localhost:3000"),
      { method: "POST", headers: new Headers({ ...pageHeaders, ...headers }) }
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXTAUTH_SECRET = "test-secret";
    mockGetCachedSessionUser.mockResolvedValue(null);
    mockGetToken.mockResolvedValue({ sub: "user-123", access: "USER" });
  });

  afterEach(() => {
    delete process.env.NEXTAUTH_SECRET;
    delete process.env.DATABASE_REPLICA_URLS;
    delete process.env.DATABASE_PRIMARY_STICKY_MS;
  });

  it("sets the stickiness cookie on a server action when replicas are configured", async () => {
    process.env.DATABASE_REPLICA_URLS = "postgresql://replica/db";
    const response = await middlewareWithPreferences(
      actionRequest({ "next-action": "abc123" })
    );
    expect(response.headers.get("set-cookie")).toContain("tpi_rw_primary=1");
  });

  it("leaves a server action alone without replicas", async () => {
    const response = await middlewareWithPreferences(
      actionRequest({ "next-action": "abc123" })
    );
    expect(response.headers.get("set-cookie") ?? "").not.toContain(
      "tpi_rw_primary"
    );
  });

  it("leaves an ordinary page request alone", async () => {
    process.env.DATABASE_REPLICA_URLS = "postgresql://replica/db";
    const response = await middlewareWithPreferences(
      createMockRequest("/en-US/projects/overview/1", pageHeaders)
    );
    expect(response.headers.get("set-cookie") ?? "").not.toContain(
      "tpi_rw_primary"
    );
  });

  it("sets nothing when stickiness is turned off", async () => {
    process.env.DATABASE_REPLICA_URLS = "postgresql://replica/db";
    process.env.DATABASE_PRIMARY_STICKY_MS = "0";
    const response = await middlewareWithPreferences(
      actionRequest({ "next-action": "abc123" })
    );
    expect(response.headers.get("set-cookie") ?? "").not.toContain(
      "tpi_rw_primary"
    );
  });
});

describe("API access while a sign-in step is still owed", () => {
  // A browser request from the app's own pages, so the external-API rule
  // (isApi) is not what refuses it.
  const sameOrigin = { "sec-fetch-site": "same-origin" };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXTAUTH_SECRET = "test-secret";
    mockGetCachedSessionUser.mockResolvedValue(null);
  });

  afterEach(() => {
    delete process.env.NEXTAUTH_SECRET;
  });

  async function callApi(
    path: string,
    claims: Record<string, unknown>,
    headers: Record<string, string> = sameOrigin
  ) {
    mockGetToken.mockResolvedValue({
      sub: "user-123",
      access: "USER",
      isApi: false,
      ...claims,
    });
    return middlewareWithPreferences(createMockRequest(path, headers));
  }

  it.each([
    [
      "a second factor still to verify",
      { twoFactorRequired: true, twoFactorVerified: false },
    ],
    ["two-factor setup still to complete", { twoFactorSetupRequired: true }],
    ["a forced password change", { mustChangePassword: true }],
  ])("refuses the data API to a session with %s", async (_label, claims) => {
    const response = await callApi("/api/model/projects/findMany", claims);

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: "SIGN_IN_INCOMPLETE",
    });
  });

  it("refuses an administrator's session as well", async () => {
    const response = await callApi("/api/model/user/findMany", {
      access: "ADMIN",
      twoFactorRequired: true,
      twoFactorVerified: false,
    });

    expect(response.status).toBe(403);
  });

  it("refuses other API routes too, not only the data API", async () => {
    const response = await callApi("/api/search", {
      twoFactorRequired: true,
      twoFactorVerified: false,
    });

    expect(response.status).toBe(403);
  });

  it("lets the session through once the second factor is verified", async () => {
    const response = await callApi("/api/model/projects/findMany", {
      twoFactorRequired: true,
      twoFactorVerified: true,
    });

    expect(response.status).not.toBe(403);
  });

  it("lets an ordinary session through", async () => {
    const response = await callApi("/api/model/projects/findMany", {});

    expect(response.status).not.toBe(403);
  });

  it.each([
    "/api/auth/two-factor/verify-sso",
    "/api/auth/two-factor/setup",
    "/api/auth/two-factor/enable",
    "/api/auth/session",
    "/api/auth/logout",
  ])("keeps %s reachable so the step can be completed", async (path) => {
    const response = await callApi(path, {
      twoFactorRequired: true,
      twoFactorVerified: false,
      twoFactorSetupRequired: true,
      mustChangePassword: true,
    });

    expect(response.status).not.toBe(403);
  });

  it.each([
    "/api/users/user-123/force-change-password",
    "/api/users/user-123/password-policy",
  ])("keeps %s reachable during a forced password change", async (path) => {
    const response = await callApi(path, { mustChangePassword: true });

    expect(response.status).not.toBe(403);
  });

  it("does not open the password-change routes to a session that owes a second factor", async () => {
    const response = await callApi(
      "/api/users/user-123/force-change-password",
      {
        twoFactorRequired: true,
        twoFactorVerified: false,
        mustChangePassword: true,
      }
    );

    expect(response.status).toBe(403);
  });

  it("refuses the other user routes during a forced password change", async () => {
    const response = await callApi("/api/users/user-123/change-password", {
      mustChangePassword: true,
    });

    expect(response.status).toBe(403);
  });

  it("leaves a request with only an API token to the route's own authentication", async () => {
    mockGetToken.mockResolvedValue(null);
    const response = await middlewareWithPreferences(
      createMockRequest("/api/model/projects/findMany", {
        authorization: "Bearer tpi_abcdefghijklmnopqrstuvwxyz",
      })
    );

    expect(response.status).not.toBe(403);
  });

  it("still refuses a session that owes a step when an API token header rides along", async () => {
    const response = await callApi(
      "/api/model/projects/findMany",
      { twoFactorRequired: true, twoFactorVerified: false },
      { ...sameOrigin, authorization: "Bearer tpi_madeup" }
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: "SIGN_IN_INCOMPLETE",
    });
  });

  it("still applies the external API rule to a session sent with an API token header", async () => {
    const response = await callApi(
      "/api/model/projects/findMany",
      {},
      { authorization: "Bearer tpi_madeup" }
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: "External API access not enabled for this account",
    });
  });
});

describe("API rate limit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXTAUTH_SECRET = "test-secret";
    mockGetToken.mockResolvedValue(null);
  });

  afterEach(() => {
    delete process.env.NEXTAUTH_SECRET;
  });

  it("counts a request with a live API token", async () => {
    vi.mocked(isLiveApiToken).mockResolvedValue(true);
    const response = await middlewareWithPreferences(
      createMockRequest("/api/model/projects/findMany", {
        authorization: "Bearer tpi_live",
      })
    );

    expect(checkApiRateLimit).toHaveBeenCalledTimes(1);
    expect(response.headers.get("X-RateLimit-Limit")).toBe("1000");
  });

  it("does not let a made-up token use up the quota", async () => {
    vi.mocked(isLiveApiToken).mockResolvedValue(false);
    const response = await middlewareWithPreferences(
      createMockRequest("/api/model/projects/findMany", {
        authorization: "Bearer tpi_madeup",
      })
    );

    expect(isLiveApiToken).toHaveBeenCalledWith("tpi_madeup");
    expect(checkApiRateLimit).not.toHaveBeenCalled();
    expect(response.status).not.toBe(429);
  });

  it("does not look up a request without an API token", async () => {
    await middlewareWithPreferences(
      createMockRequest("/api/model/projects/findMany")
    );

    expect(isLiveApiToken).not.toHaveBeenCalled();
    expect(checkApiRateLimit).not.toHaveBeenCalled();
  });
});

describe("proxy matcher", () => {
  // What these patterns match is tested in proxy.matcher.test.ts.
  it("leaves out nothing but Next's static folder and image endpoint", () => {
    expect(config.matcher).toEqual([
      "/",
      "/api/:path*",
      "/((?!_next/static/|_next/image$).*)",
    ]);
  });
});

describe("server actions while a sign-in step is still owed", () => {
  // A server action is a POST to a page route. The action is named in a
  // header or a form field, never in the URL, so any page can carry it, the
  // public pages a half-signed-in session is allowed to load included.
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXTAUTH_SECRET = "test-secret";
    mockGetCachedSessionUser.mockResolvedValue(liveSessionUser);
  });

  afterEach(() => {
    delete process.env.NEXTAUTH_SECRET;
  });

  const owesSecondFactor = {
    twoFactorRequired: true,
    twoFactorVerified: false,
  };

  async function request(
    method: string,
    path: string,
    claims: Record<string, unknown> | null,
    headers: Record<string, string> = { "next-action": "0123456789abcdef" }
  ) {
    mockGetToken.mockResolvedValue(
      claims === null ? null : { sub: "user-123", access: "USER", ...claims }
    );
    return middlewareWithPreferences(
      new NextRequest(new URL(path, "http://localhost:3000"), {
        method,
        headers: new Headers(headers),
      })
    );
  }

  it.each([
    ["the two-factor page itself", "/en-US/auth/two-factor-verify"],
    ["the two-factor setup page", "/en-US/auth/two-factor-setup?sso=true"],
    ["the sign-in page", "/en-US/signin"],
    ["a shared-link page", "/en-US/share/abc123"],
    ["a shared link before its locale redirect", "/share/abc123"],
    ["a page inside the app", "/en-US/projects"],
    ["the home page", "/"],
  ])("refuses a server action posted to %s", async (_label, path) => {
    const response = await request("POST", path, owesSecondFactor);

    // A redirect would not do: the browser repeats a redirected POST, header
    // and body included, at the page it is sent to.
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: "SIGN_IN_INCOMPLETE",
    });
  });

  it.each([
    ["two-factor setup still to complete", { twoFactorSetupRequired: true }],
    ["a forced password change", { mustChangePassword: true }],
  ])("refuses a session with %s", async (_label, claims) => {
    const response = await request(
      "POST",
      "/en-US/auth/force-change-password",
      claims
    );

    expect(response.status).toBe(403);
  });

  it("refuses a form post, which names its action in the body", async () => {
    const response = await request(
      "POST",
      "/en-US/auth/two-factor-verify",
      owesSecondFactor,
      { "content-type": "multipart/form-data; boundary=x" }
    );

    expect(response.status).toBe(403);
  });

  it("still lets the session load the page it has to finish on", async () => {
    const response = await request(
      "GET",
      "/en-US/auth/two-factor-verify",
      owesSecondFactor,
      {}
    );

    expect(response.status).toBe(200);
    expect(mockGetToken).not.toHaveBeenCalled();
  });

  it("lets a finished session's server action through", async () => {
    const response = await request("POST", "/en-US/projects", {
      twoFactorRequired: false,
      twoFactorVerified: true,
    });

    expect(response.status).toBe(200);
  });

  it("leaves a signed-out visitor's server action on a public page alone", async () => {
    const response = await request("POST", "/en-US/signup", null);

    expect(response.status).toBe(200);
  });
});

describe("pages while a sign-in step is still owed", () => {
  const pageHeaders = { "sec-fetch-site": "same-origin" };
  const LINK = `email=new%40b.example&token=${"a".repeat(64)}`;
  const steps: [string, Record<string, unknown>, string, string][] = [
    [
      "a second factor",
      { twoFactorRequired: true, twoFactorVerified: false },
      "/en-US/auth/two-factor-verify",
      "",
    ],
    [
      "two-factor setup",
      { twoFactorSetupRequired: true },
      "/en-US/auth/two-factor-setup",
      "?sso=true",
    ],
    [
      "a forced password change",
      { mustChangePassword: true },
      "/en-US/auth/force-change-password",
      "",
    ],
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXTAUTH_SECRET = "test-secret";
    mockGetCachedSessionUser.mockResolvedValue(liveSessionUser);
  });

  afterEach(() => {
    delete process.env.NEXTAUTH_SECRET;
  });

  async function open(path: string, claims: Record<string, unknown> | null) {
    mockGetToken.mockResolvedValue(
      claims === null ? null : { sub: "user-123", access: "USER", ...claims }
    );
    return middlewareWithPreferences(createMockRequest(path, pageHeaders));
  }

  describe("on the confirmation page", () => {
    it.each(steps)(
      "sends a session that owes %s to that step, without the link's values",
      async (_label, claims, pathname, search) => {
        const response = await open(`/en-US/verify-email?${LINK}`, claims);

        expect(response.status).toBe(307);
        const location = new URL(response.headers.get("location")!);
        expect(location.pathname).toBe(pathname);
        expect(location.search).toBe(search);
      }
    );

    it.each(steps)(
      "does the same for the link as it is mailed, without a locale (%s)",
      async (_label, claims, pathname, search) => {
        const response = await open(`/verify-email?${LINK}`, claims);

        expect(response.status).toBe(307);
        const location = new URL(response.headers.get("location")!);
        expect(location.pathname).toBe(pathname);
        expect(location.search).toBe(search);
      }
    );

    it("leaves the page to a session that owes nothing", async () => {
      const response = await open(`/en-US/verify-email?${LINK}`, {});

      expect(response.status).toBe(200);
      expect(mockGetCachedSessionUser).not.toHaveBeenCalled();
    });

    it("leaves the page to a visitor who is not signed in", async () => {
      const response = await open(`/en-US/verify-email?${LINK}`, null);

      expect(response.status).toBe(200);
    });

    it.each([
      ["whose password changed since", { passwordChangedAt: "2026-06-01" }],
      ["that was deactivated", { isActive: false }],
      ["whose account row is gone", null],
    ])(
      "sends a session %s to sign in again, with the link as the way back",
      async (_label, change) => {
        mockGetCachedSessionUser.mockResolvedValue(
          change === null
            ? null
            : { ...liveSessionUser, authMethod: "INTERNAL", ...change }
        );

        for (const path of ["/en-US/verify-email", "/verify-email"]) {
          const response = await open(`${path}?${LINK}`, {
            twoFactorRequired: true,
            twoFactorVerified: false,
            passwordChangedAt: null,
          });

          expect(response.status).toBe(307);
          const location = new URL(response.headers.get("location")!);
          expect(location.pathname).toBe("/en-US/signin");
          expect(location.searchParams.get("error")).toBe("SessionEnded");
          expect(location.searchParams.get("callbackUrl")).toBe(
            `/verify-email?${LINK}`
          );
        }
      }
    );

    it("keeps the mailed link as the way back for an ended session that owes nothing", async () => {
      mockGetCachedSessionUser.mockResolvedValue({
        ...liveSessionUser,
        isActive: false,
      });

      const response = await open(`/verify-email?${LINK}`, {});

      expect(response.status).toBe(307);
      const location = new URL(response.headers.get("location")!);
      expect(location.pathname).toBe("/en-US/signin");
      expect(location.searchParams.get("error")).toBe("SessionEnded");
      expect(location.searchParams.get("callbackUrl")).toBe(
        `/verify-email?${LINK}`
      );
    });

    it("leaves the localized page to an ended session that owes nothing", async () => {
      mockGetCachedSessionUser.mockResolvedValue({
        ...liveSessionUser,
        isActive: false,
      });

      const response = await open(`/en-US/verify-email?${LINK}`, {});

      expect(response.status).toBe(200);
    });

    it("stays in the link's own locale", async () => {
      const response = await open(`/de-DE/verify-email?${LINK}`, {
        twoFactorRequired: true,
        twoFactorVerified: false,
      });

      expect(response.status).toBe(307);
      const location = new URL(response.headers.get("location")!);
      expect(location.pathname).toBe("/de-DE/auth/two-factor-verify");
      expect(location.search).toBe("");
    });

    it("does not treat a page under it as the confirmation page", async () => {
      const response = await open(`/en-US/verify-email/more?${LINK}`, {
        twoFactorRequired: true,
        twoFactorVerified: false,
      });

      expect(response.status).toBe(200);
    });
  });

  describe("on the sign-in page", () => {
    it.each(steps)(
      "sends a session that owes %s to that step, not to the way back",
      async (_label, claims, pathname) => {
        for (const callbackUrl of ["/share/abc123", "/en-US/projects", null]) {
          const query = callbackUrl
            ? `?callbackUrl=${encodeURIComponent(callbackUrl)}`
            : "";
          const response = await open(`/en-US/signin${query}`, claims);

          expect(response.status).toBe(307);
          expect(new URL(response.headers.get("location")!).pathname).toBe(
            pathname
          );
        }
      }
    );

    it("still sends a finished session to the way back", async () => {
      const response = await open("/en-US/signin?callbackUrl=%2Fshare%2Fabc", {
        twoFactorRequired: true,
        twoFactorVerified: true,
      });

      expect(response.status).toBe(307);
      expect(new URL(response.headers.get("location")!).pathname).toBe(
        "/share/abc"
      );
    });

    it("renders for a session that owes a step once the server has ended it", async () => {
      mockGetCachedSessionUser.mockResolvedValue({
        ...liveSessionUser,
        isActive: false,
      });

      const response = await open("/en-US/signin?error=SessionEnded", {
        twoFactorRequired: true,
        twoFactorVerified: false,
      });

      expect(response.status).toBe(200);
    });
  });

  describe("on a page of the app", () => {
    it.each(steps)(
      "sends a session that owes %s to that step and keeps the page's own query",
      async (_label, claims, pathname, search) => {
        const response = await open("/en-US/projects?tab=runs", claims);

        expect(response.status).toBe(307);
        const location = new URL(response.headers.get("location")!);
        expect(location.pathname).toBe(pathname);
        expect(location.searchParams.get("tab")).toBe("runs");
        expect(location.searchParams.get("sso")).toBe(
          search === "?sso=true" ? "true" : null
        );
      }
    );

    it.each(steps)(
      "uses the default locale when the address has none (%s)",
      async (_label, claims, pathname) => {
        const response = await open("/projects/overview/3", claims);

        expect(response.status).toBe(307);
        expect(new URL(response.headers.get("location")!).pathname).toBe(
          pathname
        );
      }
    );

    it("stays in the page's own locale", async () => {
      const response = await open("/de-DE/projects", {
        twoFactorRequired: true,
        twoFactorVerified: false,
      });

      expect(response.status).toBe(307);
      expect(new URL(response.headers.get("location")!).pathname).toBe(
        "/de-DE/auth/two-factor-verify"
      );
    });

    it.each([
      ["the language cookie", { cookie: "NEXT_LOCALE=de-DE" }],
      ["the browser's language", { "accept-language": "de-DE,de;q=0.9" }],
      ["the browser's language without a region", { "accept-language": "de" }],
    ])(
      "takes the visitor's locale from %s when the address has none",
      async (_label, headers) => {
        mockGetToken.mockResolvedValue({
          sub: "user-123",
          access: "USER",
          twoFactorRequired: true,
          twoFactorVerified: false,
        });

        const response = await middlewareWithPreferences(
          createMockRequest("/projects/overview/3", {
            ...pageHeaders,
            ...headers,
          })
        );

        expect(response.status).toBe(307);
        expect(new URL(response.headers.get("location")!).pathname).toBe(
          "/de-DE/auth/two-factor-verify"
        );
      }
    );

    it.each([
      "/en-US/projects/repository/api/users/password-policy",
      "/en-US/projects/sessions/api/users/force-change-password",
      "/en-US/projects/repository/api/auth/x",
    ])(
      "sends a session that has to change its password away from %s, which only looks like an API path",
      async (path) => {
        const response = await open(path, { mustChangePassword: true });

        expect(response.status).toBe(307);
        expect(new URL(response.headers.get("location")!).pathname).toBe(
          "/en-US/auth/force-change-password"
        );
      }
    );

    it.each([
      "/scim/projects/overview/5",
      "/scimx/projects/overview/5",
      "/_vercel/projects/overview/5",
      "/_next/projects/overview/5",
      "/a.b/projects/overview/5",
      "/en-US/projects/overview/5.0",
      "/en-US/projects/repository/5/123/x.png",
    ])(
      "sends a session that owes a second factor away from %s",
      async (path) => {
        const response = await open(path, {
          twoFactorRequired: true,
          twoFactorVerified: false,
        });

        expect(response.status).toBe(307);
        expect(new URL(response.headers.get("location")!).pathname).toBe(
          "/en-US/auth/two-factor-verify"
        );
      }
    );

    it("lets a session that has to change its password load that page", async () => {
      const response = await open("/en-US/auth/force-change-password", {
        mustChangePassword: true,
      });

      expect(response.status).toBe(200);
    });
  });
});

describe("static files", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXTAUTH_SECRET = "test-secret";
    mockGetCachedSessionUser.mockResolvedValue(liveSessionUser);
  });

  afterEach(() => {
    delete process.env.NEXTAUTH_SECRET;
  });

  const owesSecondFactor = {
    sub: "user-123",
    access: "USER",
    twoFactorRequired: true,
    twoFactorVerified: false,
  };

  function request(method: string, path: string, headers = {}) {
    return middlewareWithPreferences(
      new NextRequest(new URL(path, "http://localhost:3000"), {
        method,
        headers: new Headers(headers),
      })
    );
  }

  it.each([
    "/tpi_logo.svg",
    "/tpi_loading_dark.webp",
    "/version.json",
    "/icon.png",
    "/icons/gogs.svg",
  ])("passes a read of %s through without a session check", async (path) => {
    mockGetToken.mockResolvedValue(null);

    for (const method of ["GET", "HEAD"]) {
      const response = await request(method, path);

      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("content-security-policy")).toBeNull();
    }
    expect(mockGetToken).not.toHaveBeenCalled();
  });

  it.each(["/tpi_logo.svg", "/icons/gogs.svg", "/a.b"])(
    "refuses a server action posted to %s by a session that owes a step",
    async (path) => {
      mockGetToken.mockResolvedValue(owesSecondFactor);

      const withHeader = await request("POST", path, {
        "next-action": "0123456789abcdef",
      });
      const asForm = await request("POST", path, {
        "content-type": "multipart/form-data; boundary=x",
      });

      expect(withHeader.status).toBe(403);
      expect(asForm.status).toBe(403);
      expect(await withHeader.json()).toMatchObject({
        code: "SIGN_IN_INCOMPLETE",
      });
    }
  );

  describe("the file Chrome DevTools asks a development server for", () => {
    const path = "/.well-known/appspecific/com.chrome.devtools.json";

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("is passed through in development, where Next answers it after the proxy", async () => {
      vi.stubEnv("NODE_ENV", "development");
      mockGetToken.mockResolvedValue(null);

      const response = await request("GET", path);

      expect(response.status).toBe(200);
      expect(mockGetToken).not.toHaveBeenCalled();
    });

    it("is a page path like any other outside development", async () => {
      vi.stubEnv("NODE_ENV", "production");
      mockGetToken.mockResolvedValue(null);

      const response = await request("GET", path, {
        "sec-fetch-site": "same-origin",
      });

      expect(response.status).toBe(307);
    });

    it("takes no server action in development either", async () => {
      vi.stubEnv("NODE_ENV", "development");
      mockGetToken.mockResolvedValue(owesSecondFactor);

      const response = await request("POST", path, {
        "next-action": "0123456789abcdef",
      });

      expect(response.status).toBe(403);
    });
  });

  it.each([
    "/a.b/c.d",
    "/icons/more/gogs.svg",
    "/en-US/tpi_logo.svg",
    "/scim/v2/Users",
  ])("does not take %s for a file", async (path) => {
    mockGetToken.mockResolvedValue(null);

    const response = await request("GET", path, {
      "sec-fetch-site": "same-origin",
    });

    expect(response.status).toBe(307);
    expect(new URL(response.headers.get("location")!).pathname).toMatch(
      /\/signin$/
    );
  });
});
