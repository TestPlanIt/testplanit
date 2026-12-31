import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Shared mock fns (hoisted so the vi.mock factories can reference them).
const {
  getServerSessionMock,
  getEnhancedDbMock,
  integrationFindUniqueMock,
  generateStateMock,
  storeOAuthStateMock,
  getAdapterMock,
  getAuthorizationUrlMock,
} = vi.hoisted(() => ({
  getServerSessionMock: vi.fn(),
  getEnhancedDbMock: vi.fn(),
  integrationFindUniqueMock: vi.fn(),
  generateStateMock: vi.fn(),
  storeOAuthStateMock: vi.fn(),
  getAdapterMock: vi.fn(),
  getAuthorizationUrlMock: vi.fn(),
}));

vi.mock("next-auth", () => ({
  getServerSession: getServerSessionMock,
}));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
// Whether the caller can open a project that uses the integration.
const externalProjectScopeMock = vi.hoisted(() => vi.fn());
vi.mock("~/lib/services/projectAccess", () => ({
  externalProjectScope: externalProjectScopeMock,
}));
vi.mock("@/lib/auth/utils", () => ({ getEnhancedDb: getEnhancedDbMock }));
vi.mock("~/lib/integrations/AuthenticationService", () => ({
  AuthenticationService: {
    generateState: generateStateMock,
    storeOAuthState: storeOAuthStateMock,
  },
}));
vi.mock("~/lib/integrations/IntegrationManager", () => ({
  IntegrationManager: {
    getInstance: () => ({ getAdapter: getAdapterMock }),
  },
}));

import { GET } from "./route";

const buildGet = (query: string) =>
  new NextRequest(
    `http://localhost:3000/api/integrations/oauth/jira/auth${query}`
  );
const params = { params: Promise.resolve({ type: "jira" }) };

describe("GET /api/integrations/oauth/[type]/auth", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getServerSessionMock.mockResolvedValue({ user: { id: "user-1" } });
    externalProjectScopeMock.mockResolvedValue({ unrestricted: true });
    getEnhancedDbMock.mockResolvedValue({
      integration: { findUnique: integrationFindUniqueMock },
    });
    // The integration is INACTIVE — the exact state an OAuth integration is in
    // before its first authorization, and the state that previously made
    // getAdapter throw "Integration is not active" → a 500 on this route.
    integrationFindUniqueMock.mockResolvedValue({
      id: 2,
      provider: "JIRA",
      status: "INACTIVE",
      authType: "OAUTH2",
    });
    generateStateMock.mockReturnValue("state-123");
    storeOAuthStateMock.mockResolvedValue(undefined);
    getAuthorizationUrlMock.mockReturnValue(
      "https://auth.atlassian.com/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fapp%2Fapi%2Fintegrations%2Foauth%2Fjira%2Fcallback&state=state-123&response_type=code"
    );
    getAdapterMock.mockResolvedValue({
      supportsOAuth: true,
      getAuthorizationUrl: getAuthorizationUrlMock,
    });
  });

  it("redirects an INACTIVE OAuth integration to the provider authorize URL (no 500 deadlock)", async () => {
    const response = await GET(buildGet("?integrationId=2"), params);

    // Must be a redirect to the provider, never a 500. Before the fix,
    // getAdapter threw on the inactive integration and this route 500'd.
    expect([302, 307]).toContain(response.status);
    expect(response.headers.get("location") ?? "").toContain(
      "https://auth.atlassian.com/authorize"
    );
  });

  it.each(["PERSONAL_ACCESS_TOKEN", "GITHUB_APP", "API_KEY"])(
    "refuses to start OAuth for a %s integration",
    async (authType) => {
      integrationFindUniqueMock.mockResolvedValue({
        id: 2,
        provider: "JIRA",
        status: "ACTIVE",
        authType,
      });

      const response = await GET(buildGet("?integrationId=2"), params);

      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe(
        "This integration does not use OAuth"
      );
      expect(getAdapterMock).not.toHaveBeenCalled();
      expect(storeOAuthStateMock).not.toHaveBeenCalled();
    }
  );

  it("builds the adapter with allowInactive so the active-check doesn't block setup", async () => {
    await GET(buildGet("?integrationId=2"), params);

    // The wiring that breaks the deadlock: the route must ask getAdapter to
    // allow an inactive integration during the authorization handshake.
    expect(getAdapterMock).toHaveBeenCalledWith(
      "2",
      undefined,
      undefined,
      // skipAuthentication: the authorize URL must never depend on a stored
      // token, or a dead one blocks the flow that replaces it.
      expect.objectContaining({ allowInactive: true, skipAuthentication: true })
    );
    expect(storeOAuthStateMock).toHaveBeenCalledWith(
      "user-1",
      2,
      "state-123",
      undefined,
      undefined
    );
  });

  it("stores a relative returnUrl with the OAuth state", async () => {
    await GET(
      buildGet("?integrationId=2&returnUrl=%2Fintegrations%2Fauth-complete"),
      params
    );

    expect(storeOAuthStateMock).toHaveBeenCalledWith(
      "user-1",
      2,
      "state-123",
      undefined,
      "/integrations/auth-complete"
    );
  });

  it("drops an absolute or protocol-relative returnUrl (open-redirect guard)", async () => {
    await GET(
      buildGet("?integrationId=2&returnUrl=https%3A%2F%2Fevil.example"),
      params
    );
    await GET(
      buildGet("?integrationId=2&returnUrl=%2F%2Fevil.example"),
      params
    );

    for (const call of storeOAuthStateMock.mock.calls) {
      expect(call[4]).toBeUndefined();
    }
  });

  it.each([
    ["a backslash", "%2F%5Cevil.example"],
    ["dot segments before two slashes", "%2F..%2F%2Fevil.example"],
    ["a tab", "%2F%09%2Fevil.example"],
    ["a dot segment before two slashes", "%2F.%2F%2Fevil.example"],
  ])("drops a returnUrl with %s", async (_name, value) => {
    await GET(buildGet(`?integrationId=2&returnUrl=${value}`), params);

    expect(storeOAuthStateMock.mock.calls[0][4]).toBeUndefined();
  });

  it("stores a returnUrl as the app path it names", async () => {
    await GET(
      buildGet("?integrationId=2&returnUrl=%2F..%2Fother-app%2Fx%3Ftab%3D1"),
      params
    );

    expect(storeOAuthStateMock.mock.calls[0][4]).toBe("/other-app/x?tab=1");
  });

  it("answers like a missing integration, and starts no flow, for a caller no project of theirs uses it", async () => {
    externalProjectScopeMock.mockResolvedValue(null);

    const response = await GET(buildGet("?integrationId=2"), params);

    expect(response.status).toBe(404);
    expect(externalProjectScopeMock).toHaveBeenCalledWith({ id: "user-1" }, 2);
    expect(getAdapterMock).not.toHaveBeenCalled();
    expect(storeOAuthStateMock).not.toHaveBeenCalled();
  });

  it("returns 400 when integrationId is missing", async () => {
    const response = await GET(buildGet(""), params);
    expect(response.status).toBe(400);
  });
});
