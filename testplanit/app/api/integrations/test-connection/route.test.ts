import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock dependencies before importing route handler
vi.mock("next-auth", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("~/server/auth", () => ({
  authOptions: {},
}));

vi.mock("@/lib/db", () => ({
  baseDb: {
    integration: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock("@/utils/encryption", () => ({
  decrypt: vi.fn(),
  isEncrypted: vi.fn(),
}));

// The token exchange itself is covered in githubApp.test.ts.
vi.mock("@/lib/integrations/githubApp", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/integrations/githubApp")>()),
  mintGitHubInstallationToken: vi.fn(),
}));

import { baseDb } from "@/lib/db";
import { mintGitHubInstallationToken } from "@/lib/integrations/githubApp";
import { decrypt, isEncrypted } from "@/utils/encryption";
import { getServerSession } from "next-auth";

import { POST } from "./route";

const createRequest = (body: Record<string, any> = {}): NextRequest => {
  return new NextRequest("http://localhost/api/integrations/test-connection", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
};

const mockSession = {
  user: { id: "user-1", name: "Test User", access: "ADMIN" },
};

// Mock global fetch
const mockFetch = vi.fn();
global.fetch = mockFetch;

describe("POST /api/integrations/test-connection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockReset();
    // Identity crypto: stored fixtures are treated as ciphertext that
    // decrypts to itself. Cleartext secrets are now refused, so a fixture
    // marked unencrypted would be rejected before any probe runs.
    (isEncrypted as any).mockReturnValue(true);
    (decrypt as any).mockImplementation((val: string) => Promise.resolve(val));
    (baseDb.integration.update as any).mockResolvedValue({});
  });

  describe("Authentication", () => {
    it("returns 401 when no session", async () => {
      (getServerSession as any).mockResolvedValue(null);

      const response = await POST(
        createRequest({
          provider: "SIMPLE_URL",
          settings: { baseUrl: "https://example.com/{issueId}" },
        })
      );
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toBe("Unauthorized");
    });

    it("returns 401 when session has no user", async () => {
      (getServerSession as any).mockResolvedValue({});

      const response = await POST(
        createRequest({
          provider: "SIMPLE_URL",
          settings: { baseUrl: "https://example.com/{issueId}" },
        })
      );
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toBe("Unauthorized");
    });

    it.each(["USER", "PROJECTADMIN", "NONE"])(
      "returns 403 for a %s user and never reads or updates the integration",
      async (access) => {
        (getServerSession as any).mockResolvedValue({
          user: { id: "user-2", access },
        });

        const response = await POST(
          createRequest({
            integrationId: 1,
            settings: { baseUrl: "https://attacker.example.com" },
          })
        );

        expect(response.status).toBe(403);
        expect(baseDb.integration.findUnique).not.toHaveBeenCalled();
        expect(baseDb.integration.update).not.toHaveBeenCalled();
        expect(mockFetch).not.toHaveBeenCalled();
      }
    );
  });

  describe("Provider validation", () => {
    it("returns 400 when no provider and no integrationId", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);

      const response = await POST(createRequest({}));
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.success).toBe(false);
      expect(data.error).toContain("Provider not specified");
    });
  });

  describe("SIMPLE_URL provider", () => {
    it("returns success when URL contains {issueId} placeholder", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);

      const response = await POST(
        createRequest({
          provider: "SIMPLE_URL",
          settings: { baseUrl: "https://issues.example.com/{issueId}" },
        })
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(true);
    });

    it("returns failure when URL does not contain {issueId} placeholder", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);

      const response = await POST(
        createRequest({
          provider: "SIMPLE_URL",
          settings: { baseUrl: "https://issues.example.com/browse" },
        })
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(false);
      expect(data.error).toContain("{issueId}");
    });

    it("returns failure when no baseUrl provided", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);

      const response = await POST(
        createRequest({
          provider: "SIMPLE_URL",
          settings: {},
        })
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(false);
      expect(data.error).toContain("URL");
    });
  });

  describe("JIRA provider", () => {
    it("returns success when Jira API returns 200 for API_KEY auth and all scope probes pass", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      // Three probes per provider now: connection (/myself) +
      // searchIssues (/search) + readIssue (/issue/picker). All
      // succeed → success=true with capabilities populated.
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({}),
      });

      const response = await POST(
        createRequest({
          provider: "JIRA",
          authType: "API_KEY",
          credentials: { email: "user@example.com", apiToken: "token123" },
          settings: { baseUrl: "https://mycompany.atlassian.net" },
        })
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.capabilities?.connection?.ok).toBe(true);
      expect(data.capabilities?.searchIssues?.ok).toBe(true);
      expect(data.capabilities?.readIssue?.ok).toBe(true);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://mycompany.atlassian.net/rest/api/3/myself",
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: expect.stringContaining("Basic "),
          }),
        })
      );
    });

    it("returns failure when Jira API returns 401", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      // Connection probe fails → route returns early without running
      // searchIssues / readIssue probes, so a single mock is enough.
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: "Unauthorized",
        json: async () => ({}),
      });

      const response = await POST(
        createRequest({
          provider: "JIRA",
          authType: "API_KEY",
          credentials: { email: "user@example.com", apiToken: "bad-token" },
          settings: { baseUrl: "https://mycompany.atlassian.net" },
        })
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(false);
      expect(data.error).toContain("401");
    });

    it("returns a clear error for a bare API token against Jira Cloud (no email/username)", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      // v3 /myself -> rejected (a bare token was guessed as Bearer, which
      // Cloud's API-key auth does not accept).
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: "Unauthorized",
        json: async () => ({}),
      });
      // serverInfo probe (same bad header) also fails -> detection falls to
      // the hostname heuristic, which still resolves *.atlassian.net as cloud.
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: "Unauthorized",
        json: async () => ({}),
      });

      const response = await POST(
        createRequest({
          provider: "JIRA",
          authType: "API_KEY",
          credentials: { apiToken: "bare-token" },
          settings: { baseUrl: "https://mycompany.atlassian.net" },
        })
      );
      const data = await response.json();

      expect(data.success).toBe(false);
      expect(data.error).toContain(
        "Jira Cloud authentication requires an email address paired with the API token"
      );
    });

    it("returns failure when Jira API_KEY missing required fields", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);

      const response = await POST(
        createRequest({
          provider: "JIRA",
          authType: "API_KEY",
          credentials: { email: "user@example.com" }, // missing apiToken
          settings: { baseUrl: "https://mycompany.atlassian.net" },
        })
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(false);
      expect(data.error).toContain("apiToken");
    });

    it("returns requiresUserAuth (not a probe failure) for OAUTH2 with client credentials present", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);

      const response = await POST(
        createRequest({
          provider: "JIRA",
          authType: "OAUTH2",
          credentials: { clientId: "abc", clientSecret: "shh" },
          settings: { baseUrl: "https://mycompany.atlassian.net" },
        })
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.requiresUserAuth).toBe(true);
      // OAuth client creds can't be exercised from the admin side — no
      // upstream call should be attempted (the old code probed Atlassian
      // with the client secret as a bearer token, which always failed).
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("returns failure for OAUTH2 when client credentials are missing", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);

      const response = await POST(
        createRequest({
          provider: "JIRA",
          authType: "OAUTH2",
          credentials: { clientId: "abc" }, // missing clientSecret
          settings: { baseUrl: "https://mycompany.atlassian.net" },
        })
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(false);
      expect(data.error).toContain("clientSecret");
    });

    it("does NOT mark a saved OAUTH2 integration ACTIVE on a passing test", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      (baseDb.integration.findUnique as any).mockResolvedValue({
        id: 7,
        provider: "JIRA",
        authType: "OAUTH2",
        credentials: { clientId: "abc", clientSecret: "shh" },
        settings: { baseUrl: "https://mycompany.atlassian.net" },
      });

      const response = await POST(createRequest({ integrationId: 7 }));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.requiresUserAuth).toBe(true);
      // Activation for OAuth happens only in the authorization callback once
      // a real user token exists — never from the admin-side test.
      expect(baseDb.integration.update).not.toHaveBeenCalled();
    });

    it("reports corrupt credentials instead of testing with an undecryptable value", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      (baseDb.integration.findUnique as any).mockResolvedValue({
        id: 8,
        provider: "JIRA",
        authType: "API_KEY",
        credentials: { email: "a@b.com", apiToken: "corrupt-ciphertext" },
        settings: { baseUrl: "https://mycompany.atlassian.net" },
      });
      (decrypt as any).mockRejectedValue(new Error("Failed to decrypt data"));

      const response = await POST(createRequest({ integrationId: 8 }));
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.success).toBe(false);
      expect(data.error).toMatch(/re-enter/i);
      // The undecryptable value is never sent upstream as a credential.
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("tests with a cleartext secret rather than refusing it", async () => {
      // Cleartext is badly stored, not unreadable. Refusing it made
      // "Test connection" fail on integrations that work.
      (getServerSession as any).mockResolvedValue(mockSession);
      (baseDb.integration.findUnique as any).mockResolvedValue({
        id: 9,
        provider: "JIRA",
        authType: "API_KEY",
        credentials: { email: "a@b.com", apiToken: "plaintext-token" },
        settings: { baseUrl: "https://mycompany.atlassian.net" },
      });
      (isEncrypted as any).mockReturnValue(false);
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ accountId: "abc" }),
      });

      const response = await POST(createRequest({ integrationId: 9 }));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(true);
      expect(mockFetch).toHaveBeenCalled();
    });
  });

  describe("GITHUB provider, GitHub App", () => {
    const appRequest = () =>
      createRequest({
        provider: "GITHUB",
        authType: "GITHUB_APP",
        credentials: { privateKey: "pem-contents" },
        settings: {
          appId: "123456",
          installationId: "987",
          baseUrl: "https://ghes.example.com/api/v3/",
        },
      });

    it("buys an installation token and probes what an installation can reach", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      vi.mocked(mintGitHubInstallationToken).mockResolvedValue({
        token: "ghs_installation",
        expiresAt: new Date(),
      });
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({}),
      });

      const response = await POST(appRequest());
      const data = await response.json();

      expect(data.success).toBe(true);
      expect(mintGitHubInstallationToken).toHaveBeenCalledWith({
        baseUrl: "https://ghes.example.com/api/v3/",
        appId: "123456",
        installationId: "987",
        privateKey: "pem-contents",
      });
      const urls = mockFetch.mock.calls.map((call) => call[0]);
      expect(urls).toEqual([
        "https://ghes.example.com/api/v3/installation/repositories?per_page=1",
        "https://ghes.example.com/api/v3/search/issues?q=is:issue&per_page=1",
      ]);
      expect(mockFetch.mock.calls[0][1].headers.Authorization).toBe(
        "token ghs_installation"
      );
      expect(data.capabilities?.connection?.ok).toBe(true);
      expect(data.capabilities?.searchIssues?.ok).toBe(true);
    });

    it("reports GitHub's reason when the App cannot authenticate, without probing", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      vi.mocked(mintGitHubInstallationToken).mockRejectedValue(
        new Error("HTTP 404: Integration not found")
      );

      const response = await POST(appRequest());
      const data = await response.json();

      expect(data.success).toBe(false);
      expect(data.error).toBe(
        "Authentication failed (GitHub App): HTTP 404: Integration not found"
      );
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("fails when the installation token cannot list its repositories", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      vi.mocked(mintGitHubInstallationToken).mockResolvedValue({
        token: "ghs_installation",
        expiresAt: new Date(),
      });
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 403,
        statusText: "Forbidden",
        json: async () => ({
          message: "Resource not accessible by integration",
        }),
      });

      const response = await POST(appRequest());
      const data = await response.json();

      expect(data.success).toBe(false);
      expect(data.error).toBe(
        "Authentication failed (GitHub App): HTTP 403: Resource not accessible by integration"
      );
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe("GITHUB provider", () => {
    it("returns success when GitHub API returns 200 and all scope probes pass", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      // /user (auth) + /search/issues (search scope) + /issues (read scope).
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({}),
      });

      const response = await POST(
        createRequest({
          provider: "GITHUB",
          credentials: { personalAccessToken: "ghp_token123" },
        })
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.capabilities?.searchIssues?.ok).toBe(true);
      expect(data.capabilities?.readIssue?.ok).toBe(true);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://api.github.com/user",
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "token ghp_token123",
          }),
        })
      );
    });

    it("returns failure when GitHub /user returns 401", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: "Unauthorized",
        json: async () => ({}),
      });

      const response = await POST(
        createRequest({
          provider: "GITHUB",
          credentials: { personalAccessToken: "invalid-token" },
        })
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(false);
      expect(data.error).toContain("401");
    });

    it("returns failure when no personalAccessToken", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);

      const response = await POST(
        createRequest({
          provider: "GITHUB",
          credentials: {},
        })
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(false);
      expect(data.error).toContain("personal access token");
    });

    it("probes the GitHub Enterprise Server base URL when settings.baseUrl is provided", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({}),
      });

      const response = await POST(
        createRequest({
          provider: "GITHUB",
          credentials: { personalAccessToken: "ghp_token123" },
          settings: { baseUrl: "https://github.example.com/api/v3" },
        })
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(true);
      // Auth probe + search probe + read probe all hit the GHES host
      expect(mockFetch).toHaveBeenCalledWith(
        "https://github.example.com/api/v3/user",
        expect.any(Object)
      );
      expect(mockFetch).toHaveBeenCalledWith(
        "https://github.example.com/api/v3/search/issues?q=is:issue&per_page=1",
        expect.any(Object)
      );
      expect(mockFetch).toHaveBeenCalledWith(
        "https://github.example.com/api/v3/issues?per_page=1&filter=all&state=open",
        expect.any(Object)
      );
      // And no probe leaked to public github.com
      const calledUrls = mockFetch.mock.calls.map((c: any[]) => c[0]);
      expect(
        calledUrls.some((u: string) => u.startsWith("https://api.github.com"))
      ).toBe(false);
    });

    it("normalizes a trailing slash on settings.baseUrl", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({}),
      });

      await POST(
        createRequest({
          provider: "GITHUB",
          credentials: { personalAccessToken: "ghp_token123" },
          settings: { baseUrl: "https://github.example.com/api/v3/" },
        })
      );

      expect(mockFetch).toHaveBeenCalledWith(
        "https://github.example.com/api/v3/user",
        expect.any(Object)
      );
    });
  });

  describe("AZURE_DEVOPS provider", () => {
    it("returns success when Azure DevOps API returns 200 and all scope probes pass", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      // /_apis/projects (auth) + /_apis/wit/wiql (search) + /_apis/wit/workitems (read).
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({}),
      });

      const response = await POST(
        createRequest({
          provider: "AZURE_DEVOPS",
          credentials: { personalAccessToken: "azure-pat" },
          settings: { organizationUrl: "https://dev.azure.com/myorg" },
        })
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.capabilities?.searchIssues?.ok).toBe(true);
      expect(data.capabilities?.readIssue?.ok).toBe(true);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://dev.azure.com/myorg/_apis/projects?api-version=6.0",
        expect.anything()
      );
    });

    it("returns failure when Azure DevOps API returns 401", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: "Unauthorized",
        json: async () => ({}),
      });

      const response = await POST(
        createRequest({
          provider: "AZURE_DEVOPS",
          credentials: { personalAccessToken: "bad-pat" },
          settings: { organizationUrl: "https://dev.azure.com/myorg" },
        })
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(false);
      expect(data.error).toContain("401");
    });

    it("returns failure when Azure DevOps missing required fields", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);

      const response = await POST(
        createRequest({
          provider: "AZURE_DEVOPS",
          credentials: {}, // missing personalAccessToken
          settings: { organizationUrl: "https://dev.azure.com/myorg" },
        })
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(false);
      expect(data.error).toContain("Azure DevOps");
    });
  });

  describe("Testing existing integration by integrationId", () => {
    it("looks up integration from DB and decrypts credentials", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      (baseDb.integration.findUnique as any).mockResolvedValue({
        id: 5,
        provider: "GITHUB",
        authType: "PERSONAL_ACCESS_TOKEN",
        credentials: { personalAccessToken: "encrypted-value" },
        settings: {},
      });
      (isEncrypted as any).mockReturnValue(true);
      (decrypt as any).mockResolvedValue("decrypted-token");
      // GitHub provider runs three probes; all succeed.
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({}),
      });

      const response = await POST(createRequest({ integrationId: 5 }));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(true);
      expect(decrypt).toHaveBeenCalledWith("encrypted-value");
    });

    it("returns 404 when integration not found by id", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      (baseDb.integration.findUnique as any).mockResolvedValue(null);

      const response = await POST(createRequest({ integrationId: 999 }));
      const data = await response.json();

      expect(response.status).toBe(404);
      expect(data.success).toBe(false);
      expect(data.error).toContain("not found");
    });

    it("updates integration status to ACTIVE on success", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      (baseDb.integration.findUnique as any).mockResolvedValue({
        id: 5,
        provider: "SIMPLE_URL",
        authType: "NONE",
        credentials: {},
        settings: { baseUrl: "https://example.com/{issueId}" },
      });

      const response = await POST(createRequest({ integrationId: 5 }));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(true);
      expect(baseDb.integration.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 5 },
          data: expect.objectContaining({ status: "ACTIVE" }),
        })
      );
    });
  });
});

describe("POST /api/integrations/test-connection — Jira Data Center", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    (getServerSession as any).mockResolvedValue(mockSession);
    (baseDb.integration.update as any).mockResolvedValue({});
  });

  it("auto-detects Data Center and authenticates a PAT as Bearer on /rest/api/2", async () => {
    // v3 /myself -> 404 (Data Center has no v3)
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 404,
      statusText: "Not Found",
      json: async () => ({}),
    });
    // serverInfo -> Server
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ deploymentType: "Server", version: "10.3.13" }),
    });
    // v2 /myself -> ok
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({}),
    });
    // v2 /search -> ok
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ issues: [] }),
    });
    // v2 /issue/picker -> ok
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({}),
    });

    const response = await POST(
      createRequest({
        provider: "JIRA",
        authType: "API_KEY",
        credentials: { apiToken: "pat-123" },
        settings: { baseUrl: "https://jira.mycompany.domain" },
      })
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.success).toBe(true);
    expect(data.capabilities?.connection?.ok).toBe(true);
    expect(data.capabilities?.searchIssues?.ok).toBe(true);
    expect(data.capabilities?.readIssue?.ok).toBe(true);

    // v3 was attempted first, then v2.
    expect(mockFetch.mock.calls[0][0]).toBe(
      "https://jira.mycompany.domain/rest/api/3/myself"
    );
    const calledUrls = mockFetch.mock.calls.map((c: any[]) => c[0]);
    expect(calledUrls).toContain(
      "https://jira.mycompany.domain/rest/api/2/myself"
    );
    expect(calledUrls).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          "https://jira.mycompany.domain/rest/api/2/search?"
        ),
      ])
    );
    expect(calledUrls).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          "https://jira.mycompany.domain/rest/api/2/issue/picker"
        ),
      ])
    );
    // Every Jira call must use Bearer (PAT, no email).
    for (const call of mockFetch.mock.calls) {
      const auth = (call[1] as any)?.headers?.Authorization;
      expect(auth).toBe("Bearer pat-123");
    }
  });

  it("authenticates Data Center Basic (username + password) on /rest/api/2", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 404,
      statusText: "Not Found",
      json: async () => ({}),
    });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ deploymentType: "Server" }),
    });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({}),
    });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ issues: [] }),
    });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({}),
    });

    const response = await POST(
      createRequest({
        provider: "JIRA",
        authType: "API_KEY",
        credentials: { username: "alice", password: "secret" },
        settings: { baseUrl: "https://jira.mycompany.domain" },
      })
    );
    const data = await response.json();

    expect(data.success).toBe(true);
    const myselfCall = mockFetch.mock.calls.find(
      (c: any[]) => c[0] === "https://jira.mycompany.domain/rest/api/2/myself"
    );
    expect(myselfCall).toBeTruthy();
    const auth = (myselfCall![1] as any).headers.Authorization;
    expect(auth).toMatch(/^Basic /);
    expect(Buffer.from(auth.slice(6), "base64").toString("utf8")).toBe(
      "alice:secret"
    );
  });

  it("honors an explicit settings.deploymentType=server and skips the v3 probe", async () => {
    // No v3 call should happen — server override probes v2 directly.
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({}),
    });

    const response = await POST(
      createRequest({
        provider: "JIRA",
        authType: "API_KEY",
        credentials: { email: "alice", apiToken: "secret" },
        settings: {
          baseUrl: "https://jira.mycompany.domain",
          deploymentType: "server",
        },
      })
    );
    const data = await response.json();

    expect(data.success).toBe(true);
    const calledUrls = mockFetch.mock.calls.map((c: any[]) => c[0]);
    expect(calledUrls).not.toContain(
      "https://jira.mycompany.domain/rest/api/3/myself"
    );
    expect(calledUrls).toContain(
      "https://jira.mycompany.domain/rest/api/2/myself"
    );
    expect(calledUrls).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          "https://jira.mycompany.domain/rest/api/2/search?"
        ),
      ])
    );
  });

  it("uses Bearer for an email + PAT combo on Data Center (not Basic)", async () => {
    // Reproduces the user's report: email supplied alongside a PAT. The v3
    // probe 404s (DC has no v3); after detection the v2 probe must use
    // Bearer, not Basic email:PAT (which Jira DC rejects with 401).
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 404,
      statusText: "Not Found",
      json: async () => ({}),
    });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ deploymentType: "Server" }),
    });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({}),
    });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ issues: [] }),
    });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({}),
    });

    const response = await POST(
      createRequest({
        provider: "JIRA",
        authType: "API_KEY",
        credentials: { email: "testplanit@rapidsoft.ru", apiToken: "pat-123" },
        settings: { baseUrl: "https://jira.rapidsoft.ru" },
      })
    );
    const data = await response.json();

    expect(data.success).toBe(true);
    const myselfCall = mockFetch.mock.calls.find(
      (c: any[]) => c[0] === "https://jira.rapidsoft.ru/rest/api/2/myself"
    );
    expect(myselfCall).toBeTruthy();
    expect((myselfCall![1] as any).headers.Authorization).toBe(
      "Bearer pat-123"
    );
  });

  it("detects Data Center when v3 /myself redirects to the login page (302)", async () => {
    // Reproduces jira.rapidsoft.ru: /rest/api/3/myself returns 302 (redirect
    // to login.jsp). With redirect: "manual" server-side fetch (undici)
    // returns the 302 response itself (non-OK) instead of following it to a
    // misleading 200, so detection falls through to serverInfo → Server, and
    // the v2 probe authenticates.
    // v3 /myself → 302 redirect (non-OK)
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 302,
      statusText: "Found",
      json: async () => ({}),
    });
    // serverInfo → Server (hostname fallback would also work, but here the
    // instance returns deploymentType on a 401-fallback path)
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ deploymentType: "Server" }),
    });
    // v2 /myself, /search, /issue/picker
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({}),
    });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ issues: [] }),
    });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({}),
    });

    const response = await POST(
      createRequest({
        provider: "JIRA",
        authType: "API_KEY",
        credentials: { apiToken: "pat-123" },
        settings: { baseUrl: "https://jira.rapidsoft.ru" },
      })
    );
    const data = await response.json();

    expect(data.success).toBe(true);
    // The v3 probe must have used redirect: "manual".
    const v3Call = mockFetch.mock.calls.find(
      (c: any[]) => c[0] === "https://jira.rapidsoft.ru/rest/api/3/myself"
    );
    expect(v3Call).toBeTruthy();
    expect((v3Call![1] as any).redirect).toBe("manual");
    const calledUrls = mockFetch.mock.calls.map((c: any[]) => c[0]);
    expect(calledUrls).toContain("https://jira.rapidsoft.ru/rest/api/2/myself");
  });

  describe("D4: persists resolved deploymentType/authScheme", () => {
    beforeEach(() => {
      (isEncrypted as any).mockReturnValue(true);
    });

    it("fills in deploymentType/authScheme on a successful test when unset", async () => {
      (baseDb.integration.findUnique as any).mockResolvedValue({
        id: 42,
        provider: "JIRA",
        authType: "API_KEY",
        credentials: { apiToken: "pat-123" },
        settings: { baseUrl: "https://jira.mycompany.domain" },
      });

      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: "Not Found",
        json: async () => ({}),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ deploymentType: "Server" }),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({}),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ issues: [] }),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({}),
      });

      const response = await POST(createRequest({ integrationId: 42 }));
      const data = await response.json();

      expect(data.success).toBe(true);
      expect(baseDb.integration.update).toHaveBeenCalledWith({
        where: { id: 42 },
        data: expect.objectContaining({
          status: "ACTIVE",
          settings: expect.objectContaining({
            baseUrl: "https://jira.mycompany.domain",
            deploymentType: "server",
            authScheme: "bearer",
          }),
        }),
      });
    });

    it("never overwrites already-resolved settings keys (fill-missing-only)", async () => {
      // deploymentType=server is an explicit override, so the route skips
      // v3/serverInfo detection entirely and probes v2 directly.
      (baseDb.integration.findUnique as any).mockResolvedValue({
        id: 43,
        provider: "JIRA",
        authType: "API_KEY",
        credentials: { apiToken: "pat-123" },
        settings: {
          baseUrl: "https://jira.mycompany.domain",
          deploymentType: "server",
          authScheme: "bearer",
          customSetting: "must-survive",
        },
      });

      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({}),
      });

      const response = await POST(createRequest({ integrationId: 43 }));
      const data = await response.json();

      expect(data.success).toBe(true);
      expect(baseDb.integration.update).toHaveBeenCalledWith({
        where: { id: 43 },
        data: expect.objectContaining({
          settings: expect.objectContaining({
            baseUrl: "https://jira.mycompany.domain",
            deploymentType: "server",
            authScheme: "bearer",
            customSetting: "must-survive",
          }),
        }),
      });
    });
  });

  describe("JIRA Server: changing a saved integration's credentials", () => {
    it("switches a PAT integration to username + password and re-detects the scheme", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      (baseDb.integration.findUnique as any).mockResolvedValue({
        id: 12,
        provider: "JIRA",
        authType: "API_KEY",
        credentials: { email: "alice@example.com", apiToken: "old-pat" },
        settings: {
          baseUrl: "https://jira.mycompany.domain",
          deploymentType: "server",
          authScheme: "bearer",
        },
      });
      mockFetch.mockImplementation((url: string) =>
        Promise.resolve(
          url.includes("/rest/api/3/")
            ? { ok: false, status: 404, statusText: "Not Found" }
            : {
                ok: true,
                status: 200,
                json: async () =>
                  url.endsWith("/serverInfo")
                    ? { deploymentType: "Server", version: "9.12.0" }
                    : {},
              }
        )
      );

      const response = await POST(
        createRequest({
          integrationId: 12,
          authType: "API_KEY",
          credentials: { username: "alice", password: "secret" },
          // The edit form echoes the stored settings back.
          settings: {
            baseUrl: "https://jira.mycompany.domain",
            deploymentType: "server",
            authScheme: "bearer",
          },
        })
      );
      const data = await response.json();

      expect(data.success).toBe(true);
      const myselfCall = mockFetch.mock.calls.find(
        (c: any[]) => c[0] === "https://jira.mycompany.domain/rest/api/2/myself"
      );
      const auth = (myselfCall![1] as any).headers.Authorization;
      expect(Buffer.from(auth.slice(6), "base64").toString("utf8")).toBe(
        "alice:secret"
      );
      expect(baseDb.integration.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            settings: expect.objectContaining({
              deploymentType: "server",
              authScheme: "basic",
            }),
          }),
        })
      );
    });
  });
});
