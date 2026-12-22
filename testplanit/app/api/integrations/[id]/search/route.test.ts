import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock dependencies before importing route handler
vi.mock("next-auth", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("~/server/auth", () => ({
  authOptions: {},
}));

vi.mock("~/lib/services/projectAccess", () => ({
  externalProjectScope: vi.fn(),
}));

vi.mock("@/lib/auth/utils", () => ({
  getEnhancedDb: vi.fn(),
}));

// The credential check reads the stored row server-side; serve it the same
// row the user's client sees.
vi.mock("@/lib/db", () => ({
  baseDb: {
    integration: {
      findUnique: (...args: unknown[]) =>
        mockDb.integration.findUnique(...args),
    },
  },
}));

vi.mock("@/lib/integrations/IntegrationManager", () => ({
  IntegrationManager: {
    getInstance: vi.fn(),
  },
}));

import { IntegrationManager } from "@/lib/integrations/IntegrationManager";
import { getEnhancedDb } from "@/lib/auth/utils";
import { getServerSession } from "next-auth";
import { externalProjectScope } from "~/lib/services/projectAccess";

// A system admin's scope: every external project.
const anyExternalProject = {
  unrestricted: true,
  refs: new Set<string>(),
  defaultRef: null as string | null,
};
import { RefreshTokenRevokedError } from "~/lib/integrations/errors";

import { GET } from "./route";

const createRequest = (query?: string, projectId?: string): NextRequest => {
  const url = new URL("http://localhost/api/integrations/1/search");
  if (query) url.searchParams.set("q", query);
  if (projectId) url.searchParams.set("projectId", projectId);
  return new NextRequest(url.toString());
};

const params = { params: Promise.resolve({ id: "1" }) };

const mockSession = {
  user: { id: "user-1", name: "Test User", email: "test@example.com" },
};

const mockAdapter = {
  searchIssues: vi.fn(),
  getAuthorizationUrl: vi.fn(),
};

const mockDb = {
  integration: {
    findUnique: vi.fn(),
  },
};

describe("GET /api/integrations/[id]/search", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (externalProjectScope as any).mockResolvedValue(anyExternalProject);
    (getEnhancedDb as any).mockResolvedValue(mockDb);
    (IntegrationManager.getInstance as any).mockReturnValue({
      getAdapter: vi.fn().mockResolvedValue(mockAdapter),
    });
    mockAdapter.searchIssues.mockResolvedValue({
      issues: [{ id: "1", title: "Test Issue" }],
      total: 1,
    });
    mockAdapter.getAuthorizationUrl.mockResolvedValue(
      "https://auth.example.com/oauth"
    );
  });

  describe("Authentication", () => {
    it("returns 404 to a caller who can open no project that uses the integration", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      mockDb.integration.findUnique.mockResolvedValue({
        id: 1,
        provider: "JIRA",
        authType: "API_KEY",
        credentials: { apiToken: "x" },
        userIntegrationAuths: [],
      });
      (externalProjectScope as any).mockResolvedValue(null);

      const response = await GET(createRequest("test"), params);

      expect(response.status).toBe(404);
      expect(externalProjectScope).toHaveBeenCalledWith(mockSession.user, 1);
      expect(mockAdapter.searchIssues).not.toHaveBeenCalled();
    });

    it("returns 401 when no session", async () => {
      (getServerSession as any).mockResolvedValue(null);

      const response = await GET(createRequest("test"), params);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toBe("Unauthorized");
    });

    it("returns 401 when session has no user", async () => {
      (getServerSession as any).mockResolvedValue({});

      const response = await GET(createRequest("test"), params);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toBe("Unauthorized");
    });
  });

  describe("Validation", () => {
    it("returns 400 when query param q is missing", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);

      const response = await GET(createRequest(), params);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toContain("required");
    });

    it("rejects an oversized query with a clean 400 instead of forwarding it upstream", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);

      const response = await GET(createRequest("x".repeat(600)), params);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toContain("too long");
    });
  });

  describe("Integration lookup", () => {
    it("returns 404 when integration not found", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      mockDb.integration.findUnique.mockResolvedValue(null);

      const response = await GET(createRequest("test"), params);
      const data = await response.json();

      expect(response.status).toBe(404);
      expect(data.error).toContain("not found");
    });

    it("returns 401 when API_KEY integration has no credentials", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      mockDb.integration.findUnique.mockResolvedValue({
        id: 1,
        authType: "API_KEY",
        credentials: null,
        userIntegrationAuths: [],
      });

      const response = await GET(createRequest("test"), params);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.requiresAuth).toBe(true);
    });

    it("returns 401 with the internal OAuth kickoff authUrl when OAuth integration has no user auth", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      mockDb.integration.findUnique.mockResolvedValue({
        id: 1,
        provider: "JIRA",
        authType: "OAUTH2",
        credentials: null,
        userIntegrationAuths: [],
      });

      const response = await GET(createRequest("test"), params);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.requiresAuth).toBe(true);
      // Must be the internal kickoff route (it generates AND stores the OAuth
      // state), never the provider's raw authorize URL — that state is never
      // stored, so the callback rejects it with invalid_state.
      expect(data.authUrl).toBe(
        "/api/integrations/oauth/jira/auth?integrationId=1&returnUrl=%2Fintegrations%2Fauth-complete"
      );
    });
  });

  describe("Flagged OAuth authorization", () => {
    it("returns the reconnect prompt without building the adapter when the caller's row is flagged for re-authorization", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      mockDb.integration.findUnique.mockResolvedValue({
        id: 1,
        provider: "JIRA",
        authType: "OAUTH2",
        credentials: null,
        userIntegrationAuths: [
          {
            userId: "user-1",
            accessToken: "oauth-token",
            isActive: true,
            needsReauthAt: new Date(),
          },
        ],
      });
      const getAdapter = vi.fn();
      (IntegrationManager.getInstance as any).mockReturnValue({ getAdapter });

      const response = await GET(createRequest("test"), params);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.requiresAuth).toBe(true);
      expect(data.authUrl).toBe(
        "/api/integrations/oauth/jira/auth?integrationId=1&returnUrl=%2Fintegrations%2Fauth-complete"
      );
      expect(getAdapter).not.toHaveBeenCalled();
    });
  });

  describe("Successful search with API_KEY integration", () => {
    beforeEach(() => {
      (getServerSession as any).mockResolvedValue(mockSession);
      mockDb.integration.findUnique.mockResolvedValue({
        id: 1,
        authType: "API_KEY",
        credentials: { apiToken: "secret-key" },
        userIntegrationAuths: [],
      });
    });

    it("returns issues array and total for API_KEY integration", async () => {
      const response = await GET(createRequest("test"), params);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.issues).toHaveLength(1);
      expect(data.total).toBe(1);
    });

    it("passes query to adapter.searchIssues", async () => {
      await GET(createRequest("my-query"), params);

      expect(mockAdapter.searchIssues).toHaveBeenCalledWith(
        expect.objectContaining({ query: "my-query" })
      );
    });

    it("includes projectId in search options when provided", async () => {
      await GET(createRequest("test", "PROJ-1"), params);

      expect(mockAdapter.searchIssues).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: "PROJ-1" })
      );
    });

    it("handles array return from adapter", async () => {
      mockAdapter.searchIssues.mockResolvedValue([
        { id: "1", title: "Issue A" },
        { id: "2", title: "Issue B" },
      ]);

      const response = await GET(createRequest("test"), params);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.issues).toHaveLength(2);
      expect(data.total).toBe(2);
    });
  });

  describe("Successful search with PAT integration", () => {
    it("returns search results for PERSONAL_ACCESS_TOKEN integration", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      mockDb.integration.findUnique.mockResolvedValue({
        id: 1,
        provider: "GITHUB",
        authType: "PERSONAL_ACCESS_TOKEN",
        credentials: { personalAccessToken: "pat-token" },
        userIntegrationAuths: [],
      });

      const response = await GET(createRequest("test"), params);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.issues).toBeDefined();
    });
  });

  describe("Search with a GitHub App integration", () => {
    it("searches on the integration's own credentials, asking no user to authorize", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      mockDb.integration.findUnique.mockResolvedValue({
        id: 1,
        provider: "GITHUB",
        authType: "GITHUB_APP",
        credentials: { privateKey: "pem-contents" },
        userIntegrationAuths: [],
      });

      const response = await GET(createRequest("test"), params);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.issues).toBeDefined();
      expect(data.authUrl).toBeUndefined();
    });
  });

  describe("Successful search with OAuth integration", () => {
    it("returns search results when user has valid OAuth token", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      mockDb.integration.findUnique.mockResolvedValue({
        id: 1,
        provider: "JIRA",
        authType: "OAUTH2",
        credentials: null,
        userIntegrationAuths: [
          { userId: "user-1", accessToken: "oauth-token", isActive: true },
        ],
      });

      const response = await GET(createRequest("test"), params);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.issues).toBeDefined();
    });

    it("builds the adapter from the caller's own token, not a borrowed one", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      mockDb.integration.findUnique.mockResolvedValue({
        id: 1,
        provider: "JIRA",
        authType: "OAUTH2",
        credentials: null,
        userIntegrationAuths: [
          { userId: "user-1", accessToken: "oauth-token", isActive: true },
        ],
      });
      const getAdapter = vi.fn().mockResolvedValue(mockAdapter);
      (IntegrationManager.getInstance as any).mockReturnValue({ getAdapter });

      await GET(createRequest("test"), params);

      expect(getAdapter).toHaveBeenCalledWith("1", undefined, "user-1");
    });
  });

  describe("Error handling", () => {
    it("returns 4xx without echoing the adapter's message when search fails", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      mockDb.integration.findUnique.mockResolvedValue({
        id: 1,
        provider: "JIRA",
        authType: "API_KEY",
        credentials: { apiToken: "key" },
        userIntegrationAuths: [],
      });
      mockAdapter.searchIssues.mockRejectedValue(
        new Error("External search failed")
      );

      const response = await GET(createRequest("test"), params);
      const data = await response.json();

      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
      expect(data.error).not.toContain("External search failed");
      expect(data.kind).toBe("upstream");
    });

    it("returns 401 with authUrl when the provider rejects an OAuth token", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      mockDb.integration.findUnique.mockResolvedValue({
        id: 1,
        provider: "JIRA",
        authType: "OAUTH2",
        credentials: null,
        userIntegrationAuths: [
          { userId: "user-1", accessToken: "expired-token", isActive: true },
        ],
      });
      // The shape BaseAdapter.makeRequest throws on a non-2xx response.
      mockAdapter.searchIssues.mockRejectedValue(
        new Error('HTTP 401: {"message":"Unauthorized"}')
      );

      const response = await GET(createRequest("test"), params);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.requiresAuth).toBe(true);
      expect(data.authUrl).toBe(
        "/api/integrations/oauth/jira/auth?integrationId=1&returnUrl=%2Fintegrations%2Fauth-complete"
      );
    });

    it("offers a reconnect link when the caller's refresh token is dead", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      mockDb.integration.findUnique.mockResolvedValue({
        id: 1,
        provider: "JIRA",
        authType: "OAUTH2",
        credentials: null,
        userIntegrationAuths: [
          { userId: "user-1", accessToken: "expired-token", isActive: true },
        ],
      });
      (IntegrationManager.getInstance as any).mockReturnValue({
        getAdapter: vi
          .fn()
          .mockRejectedValue(
            new RefreshTokenRevokedError("JIRA", "refresh_token is invalid")
          ),
      });

      const response = await GET(createRequest("test"), params);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.requiresAuth).toBe(true);
      expect(data.authUrl).toContain(
        "/api/integrations/oauth/jira/auth?integrationId=1"
      );
      expect(data.error).not.toContain("refresh_token is invalid");
    });

    it("names the provider when building the adapter fails", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      mockDb.integration.findUnique.mockResolvedValue({
        id: 1,
        provider: "JIRA",
        authType: "OAUTH2",
        credentials: null,
        userIntegrationAuths: [
          { userId: "user-1", accessToken: "oauth-token", isActive: true },
        ],
      });
      (IntegrationManager.getInstance as any).mockReturnValue({
        getAdapter: vi.fn().mockRejectedValue(new Error("boom")),
      });

      const response = await GET(createRequest("test"), params);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.provider).toBe("JIRA");
      expect(data.error).toContain("The request to Jira could not be");
    });

    it("does not offer re-authorization when an API-key credential is rejected", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      mockDb.integration.findUnique.mockResolvedValue({
        id: 1,
        provider: "JIRA",
        authType: "API_KEY",
        credentials: { apiToken: "key" },
        userIntegrationAuths: [],
      });
      mockAdapter.searchIssues.mockRejectedValue(
        new Error('HTTP 401: {"message":"Unauthorized"}')
      );

      const response = await GET(createRequest("test"), params);
      const data = await response.json();

      // Re-authorizing cannot fix a rejected API key, so the actionable
      // message is returned instead of a re-auth prompt.
      expect(response.status).toBe(400);
      expect(data.requiresAuth).toBeUndefined();
      expect(data.kind).toBe("auth");
      expect(data.error).toMatch(/API token/);
    });
  });

  describe("External projects a member may search", () => {
    const linkedOnly = {
      unrestricted: false,
      refs: new Set(["MOB", "10001"]),
      defaultRef: null,
    };
    const useIntegration = (authType: string, userIntegrationAuths: any[]) =>
      mockDb.integration.findUnique.mockResolvedValue({
        id: 1,
        provider: "JIRA",
        authType,
        credentials: { apiToken: "x" },
        userIntegrationAuths,
      });

    beforeEach(() => {
      (getServerSession as any).mockResolvedValue(mockSession);
      (externalProjectScope as any).mockResolvedValue(linkedOnly);
      useIntegration("API_KEY", []);
    });

    it.each(["MOB", "10001"])(
      "searches a linked external project named as %s",
      async (projectId) => {
        const response = await GET(createRequest("login", projectId), params);

        expect(response.status).toBe(200);
        expect(mockAdapter.searchIssues).toHaveBeenCalledWith({
          query: "login",
          maxResults: 20,
          projectId,
        });
      }
    );

    it("searches the linked repository when it is named without its owner", async () => {
      (externalProjectScope as any).mockResolvedValue({
        unrestricted: false,
        refs: new Set(["partner/sdk", "sdk"]),
        defaultRef: null,
        qualified: new Map([["sdk", "partner/sdk"]]),
      });

      const response = await GET(createRequest("login", "sdk"), params);

      expect(response.status).toBe(200);
      expect(mockAdapter.searchIssues).toHaveBeenCalledWith({
        query: "login",
        maxResults: 20,
        projectId: "partner/sdk",
      });
    });

    it("refuses an external project no project of theirs links, before any tracker call", async () => {
      const response = await GET(createRequest("login", "BACKEND"), params);

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({
        error: "This external project is not linked to a project you can open.",
      });
      expect(mockAdapter.searchIssues).not.toHaveBeenCalled();
    });

    it("refuses a search that names no external project", async () => {
      const response = await GET(createRequest("login"), params);

      expect(response.status).toBe(400);
      expect(mockAdapter.searchIssues).not.toHaveBeenCalled();
    });

    it("does not hold a system admin to the linked external projects", async () => {
      (externalProjectScope as any).mockResolvedValue(anyExternalProject);

      expect(
        (await GET(createRequest("login", "BACKEND"), params)).status
      ).toBe(200);
      expect((await GET(createRequest("login"), params)).status).toBe(200);
      expect(mockAdapter.searchIssues).toHaveBeenCalledTimes(2);
    });

    it("leaves a search on the user's own authorization to the tracker", async () => {
      useIntegration("OAUTH2", [{ accessToken: "own-token" }]);

      expect(
        (await GET(createRequest("login", "BACKEND"), params)).status
      ).toBe(200);
      expect((await GET(createRequest("login"), params)).status).toBe(200);
      expect(mockAdapter.searchIssues).toHaveBeenCalledTimes(2);
    });
  });
});
