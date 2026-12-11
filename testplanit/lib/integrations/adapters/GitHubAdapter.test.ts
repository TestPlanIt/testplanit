import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RefreshTokenRevokedError } from "../errors";
import { GitHubAdapter } from "./GitHubAdapter";

// Mock global fetch
const mockFetch = vi.fn();
global.fetch = mockFetch;

describe("GitHubAdapter", () => {
  let adapter: GitHubAdapter;

  const mockGitHubIssue = {
    number: 42,
    title: "Test Issue",
    body: "This is a test issue description",
    state: "open",
    html_url: "https://github.com/testowner/testrepo/issues/42",
    created_at: "2024-01-15T10:00:00Z",
    updated_at: "2024-01-15T12:00:00Z",
    user: {
      login: "reporter-user",
      email: "reporter@example.com",
    },
    assignee: {
      login: "assignee-user",
      email: "assignee@example.com",
    },
    labels: [{ name: "bug" }, { name: "priority:high" }],
    repository_url: "https://api.github.com/repos/testowner/testrepo",
  };

  const issueFieldsResponse = {
    data: {
      repository: {
        issueFields: {
          nodes: [
            {
              fullDatabaseId: "101",
              name: "Priority",
              dataType: "SINGLE_SELECT",
              options: [{ name: "Urgent" }, { name: "High" }],
            },
            { fullDatabaseId: "102", name: "Start date", dataType: "DATE" },
            { fullDatabaseId: "103", name: "Story points", dataType: "NUMBER" },
            { fullDatabaseId: "104", name: "Notes", dataType: "TEXT" },
            {
              fullDatabaseId: "105",
              name: "Components",
              dataType: "MULTI_SELECT",
              options: [{ name: "API" }, { name: "Web UI" }],
            },
            { fullDatabaseId: "106", name: "Future", dataType: "ITERATION" },
          ],
        },
        pinnedIssueFields: {
          nodes: [{ fullDatabaseId: "101" }, { fullDatabaseId: "105" }],
        },
        issueTypes: {
          nodes: [
            {
              name: "Bug",
              pinnedFields: [
                { fullDatabaseId: "101" },
                { fullDatabaseId: "103" },
              ],
            },
            {
              name: "Feature",
              pinnedFields: [
                { fullDatabaseId: "101" },
                { fullDatabaseId: "102" },
              ],
            },
          ],
        },
      },
    },
  };

  const mockSearchResponse = {
    total_count: 2,
    incomplete_results: false,
    items: [
      mockGitHubIssue,
      {
        ...mockGitHubIssue,
        number: 43,
        title: "Another Issue",
        html_url: "https://github.com/testowner/testrepo/issues/43",
      },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    adapter = new GitHubAdapter({
      repository: "testowner/testrepo",
      provider: "GITHUB",
    });
  });

  describe("getCapabilities", () => {
    it("should return correct capabilities for GitHub", () => {
      const capabilities = adapter.getCapabilities();

      expect(capabilities).toEqual({
        createIssue: true,
        updateIssue: true,
        linkIssue: true,
        syncIssue: true,
        searchIssues: true,
        webhooks: true,
        customFields: true,
        attachments: false,
        linkedIssues: true,
        comments: true,
        milestones: { kinds: ["RELEASE", "ITERATION"], webhooks: true },
      });
    });
  });

  describe("authenticate", () => {
    it("should authenticate successfully with valid PAT", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ login: "testuser" }),
      });

      await adapter.authenticate({
        type: "api_key",
        apiKey: "ghp_valid_token",
      });

      expect(mockFetch).toHaveBeenCalledWith(
        "https://api.github.com/user",
        expect.objectContaining({
          headers: expect.objectContaining({
            "Content-Type": "application/json",
            Authorization: "token ghp_valid_token",
          }),
        })
      );
    });

    it("should throw error for invalid authentication type", async () => {
      await expect(
        adapter.authenticate({
          type: "basic",
          username: "u",
          password: "p",
        })
      ).rejects.toThrow(
        "GitHub adapter only supports OAuth, Personal Access Token and GitHub App authentication"
      );
    });

    it("should authenticate successfully with an OAuth access token", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ login: "oauth-user" }),
      });

      await adapter.authenticate({
        type: "oauth",
        accessToken: "gho_oauth_token",
      });

      expect(mockFetch).toHaveBeenCalledWith(
        "https://api.github.com/user",
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer gho_oauth_token",
          }),
        })
      );
    });

    it("should throw when OAuth access token is missing", async () => {
      await expect(adapter.authenticate({ type: "oauth" })).rejects.toThrow(
        "GitHub OAuth authentication requires an access token"
      );
    });

    it("should throw error when PAT is missing", async () => {
      await expect(
        adapter.authenticate({
          type: "api_key",
        })
      ).rejects.toThrow(
        "Personal Access Token is required for GitHub authentication"
      );
    });

    it("should throw error for invalid PAT", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: "Unauthorized",
        text: () => Promise.resolve("Bad credentials"),
      });

      await expect(
        adapter.authenticate({
          type: "api_key",
          apiKey: "invalid_token",
        })
      ).rejects.toThrow();
    });

    it("hits the GitHub Enterprise Server base URL when provided in config", async () => {
      // Construction-time baseUrl (the IntegrationManager spreads
      // settings.baseUrl into the adapter config when getAdapter runs).
      const ghesAdapter = new GitHubAdapter({
        repository: "testowner/testrepo",
        provider: "GITHUB",
        baseUrl: "https://github.example.com/api/v3",
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ login: "testuser" }),
      });

      await ghesAdapter.authenticate({
        type: "api_key",
        apiKey: "ghp_valid_token",
      });

      expect(mockFetch).toHaveBeenCalledWith(
        "https://github.example.com/api/v3/user",
        expect.any(Object)
      );
    });

    it("hits the GHES base URL when provided via authData (fallback path)", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ login: "testuser" }),
      });

      await adapter.authenticate({
        type: "api_key",
        apiKey: "ghp_valid_token",
        baseUrl: "https://github.example.com/api/v3",
      });

      expect(mockFetch).toHaveBeenCalledWith(
        "https://github.example.com/api/v3/user",
        expect.any(Object)
      );
    });

    it("normalizes a trailing slash on the GHES base URL", async () => {
      const ghesAdapter = new GitHubAdapter({
        repository: "testowner/testrepo",
        provider: "GITHUB",
        baseUrl: "https://github.example.com/api/v3/",
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ login: "testuser" }),
      });

      await ghesAdapter.authenticate({
        type: "api_key",
        apiKey: "ghp_valid_token",
      });

      expect(mockFetch).toHaveBeenCalledWith(
        "https://github.example.com/api/v3/user",
        expect.any(Object)
      );
    });
  });

  describe("OAuth", () => {
    const oauthAdapter = () =>
      new GitHubAdapter({
        provider: "GITHUB",
        clientId: "client-123",
        clientSecret: "secret-456",
        redirectUri:
          "https://app.example.com/api/integrations/oauth/github/callback",
      });

    it("advertises OAuth support", () => {
      expect(oauthAdapter().supportsOAuth).toBe(true);
    });

    it("builds the github.com authorization URL with client id, scope, and state", () => {
      const url = new URL(oauthAdapter().getAuthorizationUrl("state-xyz"));
      expect(url.origin + url.pathname).toBe(
        "https://github.com/login/oauth/authorize"
      );
      expect(url.searchParams.get("client_id")).toBe("client-123");
      expect(url.searchParams.get("redirect_uri")).toBe(
        "https://app.example.com/api/integrations/oauth/github/callback"
      );
      expect(url.searchParams.get("scope")).toBe("repo read:user");
      expect(url.searchParams.get("state")).toBe("state-xyz");
    });

    it("derives the GHES web host for the authorization URL", () => {
      const ghes = new GitHubAdapter({
        provider: "GITHUB",
        clientId: "c",
        clientSecret: "s",
        redirectUri: "https://app/cb",
        baseUrl: "https://github.example.com/api/v3",
      });
      const url = new URL(ghes.getAuthorizationUrl("st"));
      expect(url.origin + url.pathname).toBe(
        "https://github.example.com/login/oauth/authorize"
      );
    });

    it("exchanges an authorization code for an access token", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ access_token: "gho_new_token" }),
      });

      const tokens = await oauthAdapter().exchangeCodeForTokens("auth-code");

      expect(tokens.accessToken).toBe("gho_new_token");
      const [calledUrl, options] = mockFetch.mock.calls[0];
      expect(calledUrl).toBe("https://github.com/login/oauth/access_token");
      expect(options.method).toBe("POST");
      const body = JSON.parse(options.body);
      expect(body).toMatchObject({
        client_id: "client-123",
        client_secret: "secret-456",
        code: "auth-code",
      });
    });

    it("throws when the token exchange returns an error payload", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            error: "bad_verification_code",
            error_description: "The code is invalid.",
          }),
      });

      await expect(
        oauthAdapter().exchangeCodeForTokens("bad-code")
      ).rejects.toThrow("The code is invalid.");
    });
  });

  describe("OAuth token refresh", () => {
    const oauthAdapter = () =>
      new GitHubAdapter({
        provider: "GITHUB",
        clientId: "client-123",
        clientSecret: "secret-456",
        redirectUri:
          "https://app.example.com/api/integrations/oauth/github/callback",
      });

    it("keeps the refresh token and expiry the code exchange returns", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            access_token: "ghu_token",
            expires_in: 28800,
            refresh_token: "ghr_token",
            refresh_token_expires_in: 15811200,
          }),
      });

      const tokens = await oauthAdapter().exchangeCodeForTokens("auth-code");

      expect(tokens.refreshToken).toBe("ghr_token");
      expect(tokens.expiresAt).toBeInstanceOf(Date);
      expect(tokens.expiresAt!.getTime() - Date.now()).toBeGreaterThan(
        28000 * 1000
      );
    });

    it("renews the token pair with the refresh token", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            access_token: "ghu_next",
            expires_in: 28800,
            refresh_token: "ghr_next",
          }),
      });

      const tokens = await oauthAdapter().refreshTokens("ghr_old");

      const [calledUrl, options] = mockFetch.mock.calls[0];
      expect(calledUrl).toBe("https://github.com/login/oauth/access_token");
      expect(JSON.parse(options.body)).toEqual({
        client_id: "client-123",
        client_secret: "secret-456",
        grant_type: "refresh_token",
        refresh_token: "ghr_old",
      });
      expect(tokens).toMatchObject({
        accessToken: "ghu_next",
        refreshToken: "ghr_next",
      });
      expect(tokens.expiresAt).toBeInstanceOf(Date);
    });

    it("refreshes against the GHES web host", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ access_token: "t" }),
      });
      const ghes = new GitHubAdapter({
        provider: "GITHUB",
        clientId: "c",
        clientSecret: "s",
        redirectUri: "https://app/cb",
        baseUrl: "https://github.example.com/api/v3",
      });

      await ghes.refreshTokens("rt");

      expect(mockFetch.mock.calls[0][0]).toBe(
        "https://github.example.com/login/oauth/access_token"
      );
    });

    it("reports a dead refresh token as RefreshTokenRevokedError", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            error: "bad_refresh_token",
            error_description:
              "The refresh token passed is incorrect or expired.",
          }),
      });

      await expect(
        oauthAdapter().refreshTokens("ghr_dead")
      ).rejects.toBeInstanceOf(RefreshTokenRevokedError);
    });

    it("does not call a transport failure invalid_grant", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 503,
        text: () => Promise.resolve("upstream unavailable"),
      });

      await expect(oauthAdapter().refreshTokens("ghr")).rejects.toThrow(
        /^Failed to refresh tokens: upstream unavailable$/
      );
    });
  });

  describe("getIssueTypes (labels as the designation vocabulary)", () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ login: "testuser" }),
      });
      await adapter.authenticate({
        type: "api_key",
        apiKey: "ghp_valid_token",
      });
      mockFetch.mockClear();
    });

    it("serves repository labels in the issue-type shape, id === name", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve([
            { name: "epic", color: "ff0000" },
            { name: "requirement", color: "00ff00" },
          ]),
      });

      const issueTypes = await adapter.getIssueTypes("testrepo");

      expect(mockFetch).toHaveBeenCalledWith(
        "https://api.github.com/repos/testowner/testrepo/labels?per_page=100&page=1",
        expect.anything()
      );
      expect(issueTypes).toEqual([
        { id: "epic", name: "epic", color: "ff0000" },
        { id: "requirement", name: "requirement", color: "00ff00" },
      ]);
    });

    it("resolves a full owner/repo project ref over the configured repository", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve([{ name: "epic", color: "ff0000" }]),
      });

      await adapter.getIssueTypes("otherowner/otherrepo");

      expect(mockFetch).toHaveBeenCalledWith(
        "https://api.github.com/repos/otherowner/otherrepo/labels?per_page=100&page=1",
        expect.anything()
      );
    });

    it("pages past a full first page and stops on a short one", async () => {
      const fullPage = Array.from({ length: 100 }, (_, i) => ({
        name: `label-${i}`,
        color: "cccccc",
      }));
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(fullPage),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve([{ name: "tail", color: "cccccc" }]),
        });

      const issueTypes = await adapter.getIssueTypes("testrepo");

      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(issueTypes).toHaveLength(101);
      expect(issueTypes[100]).toEqual({
        id: "tail",
        name: "tail",
        color: "cccccc",
      });
    });

    it("throws when no repository can be resolved", async () => {
      const bare = new GitHubAdapter({ provider: "GITHUB" });
      await expect(bare.getIssueTypes("")).rejects.toThrow(
        "Repository not configured"
      );
    });
  });

  describe("createIssue", () => {
    beforeEach(async () => {
      // Authenticate first
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ login: "testuser" }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "ghp_test_token" });
    });

    it("should create an issue successfully", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockGitHubIssue),
      });

      const result = await adapter.createIssue({
        title: "Test Issue",
        description: "This is a test issue description",
        projectId: "testowner/testrepo",
        labels: ["bug"],
      });

      expect(mockFetch).toHaveBeenLastCalledWith(
        "https://api.github.com/repos/testowner/testrepo/issues",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            title: "Test Issue",
            body: "This is a test issue description",
            labels: ["bug"],
            assignees: undefined,
          }),
        })
      );

      expect(result).toEqual({
        id: "testowner/testrepo#42",
        key: "#42",
        title: "Test Issue",
        description: "This is a test issue description",
        status: "open",
        priority: undefined,
        assignee: {
          id: "assignee-user",
          name: "assignee-user",
          email: "assignee@example.com",
        },
        reporter: {
          id: "reporter-user",
          name: "reporter-user",
          email: "reporter@example.com",
        },
        labels: ["bug", "priority:high"],
        customFields: {
          _github_owner: "testowner",
          _github_repo: "testrepo",
        },
        project: { id: "testowner/testrepo" },
        createdAt: new Date("2024-01-15T10:00:00Z"),
        updatedAt: new Date("2024-01-15T12:00:00Z"),
        url: "https://github.com/testowner/testrepo/issues/42",
      });
    });

    it("keeps each label's colour beside the label names", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            ...mockGitHubIssue,
            labels: [
              { name: "bug", color: "d73a4a" },
              { name: "docs", color: "0075ca" },
              "plain",
            ],
          }),
      });

      const result = await adapter.getIssue("#42");

      expect(result.labels).toEqual(["bug", "docs", "plain"]);
      expect(result.labelColors).toEqual({ bug: "d73a4a", docs: "0075ca" });
    });

    it("should create an issue with assignee", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockGitHubIssue),
      });

      await adapter.createIssue({
        title: "Test Issue",
        projectId: "testowner/testrepo",
        assigneeId: "some-user",
      });

      expect(mockFetch).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: expect.stringContaining('"assignees":["some-user"]'),
        })
      );
    });

    describe("without a configured repository (#671)", () => {
      let adapterNoRepo: GitHubAdapter;

      const respond = (body: unknown) => ({
        ok: true,
        json: () => Promise.resolve(body),
      });

      beforeEach(async () => {
        adapterNoRepo = new GitHubAdapter({ provider: "GITHUB" });
        mockFetch.mockResolvedValueOnce(respond({ login: "testuser" }));
        await adapterNoRepo.authenticate({
          type: "api_key",
          apiKey: "ghp_test_token",
        });
        mockFetch.mockClear();
      });

      it("creates the issue in the linked project's owner/repo", async () => {
        mockFetch.mockResolvedValueOnce(respond(mockGitHubIssue));

        await adapterNoRepo.createIssue({
          title: "Test Issue",
          projectId: "testrepo",
          externalProjectId: "testowner/testrepo",
        });

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(mockFetch.mock.calls[0][0]).toBe(
          "https://api.github.com/repos/testowner/testrepo/issues"
        );
      });

      it("keeps each project's repository separate on a shared adapter", async () => {
        mockFetch
          .mockResolvedValueOnce(respond(mockGitHubIssue))
          .mockResolvedValueOnce(respond(mockGitHubIssue));

        await adapterNoRepo.createIssue({
          title: "First",
          projectId: "repo-a",
          externalProjectId: "owner/repo-a",
        });
        await adapterNoRepo.createIssue({
          title: "Second",
          projectId: "repo-b",
          externalProjectId: "owner/repo-b",
        });

        expect(mockFetch.mock.calls.map((call) => call[0])).toEqual([
          "https://api.github.com/repos/owner/repo-a/issues",
          "https://api.github.com/repos/owner/repo-b/issues",
        ]);
      });

      it("finds a short repository name among the accessible repositories", async () => {
        mockFetch
          .mockResolvedValueOnce(
            respond([
              { name: "other", full_name: "testowner/other" },
              { name: "TestRepo", full_name: "testowner/TestRepo" },
            ])
          )
          .mockResolvedValueOnce(respond(mockGitHubIssue));

        await adapterNoRepo.createIssue({
          title: "Test Issue",
          projectId: "testrepo",
        });

        expect(mockFetch.mock.calls[0][0]).toContain("/user/repos?");
        expect(mockFetch.mock.calls[1][0]).toBe(
          "https://api.github.com/repos/testowner/TestRepo/issues"
        );
      });

      it("reports a short name that matches no accessible repository", async () => {
        mockFetch.mockResolvedValueOnce(respond([]));

        await expect(
          adapterNoRepo.createIssue({
            title: "Test Issue",
            projectId: "missing",
          })
        ).rejects.toThrow(
          'GitHub repository "missing" was not found among the repositories this connection can access.'
        );
      });

      it("reports a short name shared by several accessible repositories", async () => {
        mockFetch.mockResolvedValueOnce(
          respond([
            { name: "app", full_name: "me/app" },
            { name: "app", full_name: "my-org/app" },
          ])
        );

        await expect(
          adapterNoRepo.createIssue({ title: "Test Issue", projectId: "app" })
        ).rejects.toThrow("(me/app, my-org/app)");
      });
    });
  });

  describe("updateIssue", () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ login: "testuser" }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "ghp_test_token" });
    });

    it("should update issue title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({ ...mockGitHubIssue, title: "Updated Title" }),
      });

      await adapter.updateIssue("42", { title: "Updated Title" });

      expect(mockFetch).toHaveBeenLastCalledWith(
        "https://api.github.com/repos/testowner/testrepo/issues/42",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ title: "Updated Title" }),
        })
      );
    });

    it("updates the issue in the repository its id names", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockGitHubIssue),
      });

      await adapter.updateIssue("other/docs#7", { title: "Updated Title" });

      expect(mockFetch).toHaveBeenLastCalledWith(
        "https://api.github.com/repos/other/docs/issues/7",
        expect.objectContaining({ method: "PATCH" })
      );
    });

    it("should update issue status to closed", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ ...mockGitHubIssue, state: "closed" }),
      });

      await adapter.updateIssue("42", { status: "closed" });

      expect(mockFetch).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: JSON.stringify({ state: "closed" }),
        })
      );
    });

    it.each(["not_planned", "duplicate"])(
      "should map the close reason '%s' to closed",
      async (status) => {
        mockFetch.mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ ...mockGitHubIssue, state: "closed" }),
        });

        await adapter.updateIssue("42", { status });

        expect(mockFetch).toHaveBeenLastCalledWith(
          expect.any(String),
          expect.objectContaining({
            body: JSON.stringify({ state: "closed" }),
          })
        );
      }
    );

    it("should map 'done' status to closed", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ ...mockGitHubIssue, state: "closed" }),
      });

      await adapter.updateIssue("42", { status: "done" });

      expect(mockFetch).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: JSON.stringify({ state: "closed" }),
        })
      );
    });

    it("should update multiple fields", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockGitHubIssue),
      });

      await adapter.updateIssue("42", {
        title: "New Title",
        description: "New description",
        labels: ["enhancement"],
      });

      expect(mockFetch).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: JSON.stringify({
            title: "New Title",
            body: "New description",
            labels: ["enhancement"],
          }),
        })
      );
    });
  });

  describe("getIssue", () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ login: "testuser" }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "ghp_test_token" });
    });

    it("should get issue by number", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockGitHubIssue),
      });

      const result = await adapter.getIssue("42");

      expect(mockFetch).toHaveBeenLastCalledWith(
        "https://api.github.com/repos/testowner/testrepo/issues/42",
        expect.any(Object)
      );
      expect(result.id).toBe("testowner/testrepo#42");
      expect(result.title).toBe("Test Issue");
    });

    it("ids an issue by the repository GitHub reports, in lower case", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            ...mockGitHubIssue,
            number: 7,
            repository_url: "https://api.github.com/repos/Other/Docs",
          }),
      });

      const result = await adapter.getIssue("OTHER/DOCS#7");

      expect(result.id).toBe("other/docs#7");
      expect(result.key).toBe("#7");
      expect(result.project).toEqual({ id: "Other/Docs" });
    });

    it("reads the repository from the issue URL on a GitHub Enterprise host", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            ...mockGitHubIssue,
            number: 7,
            repository_url: undefined,
            html_url: "https://github.example.com/Other/Docs/issues/7",
          }),
      });

      const result = await adapter.getIssue("42");

      expect(result.id).toBe("other/docs#7");
    });

    it("names the repository the issue belongs to by its full name only", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            ...mockGitHubIssue,
            repository_url: "https://api.github.com/repos/otherowner/testrepo",
          }),
      });

      const result = await adapter.getIssue("otherowner/testrepo#42");

      expect(result.project).toEqual({ id: "otherowner/testrepo" });
    });

    it.each([
      ["completed", "closed"],
      ["not_planned", "not_planned"],
      ["duplicate", "duplicate"],
    ])(
      "should store an issue closed as %s under the status '%s'",
      async (reason, status) => {
        mockFetch.mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              ...mockGitHubIssue,
              state: "closed",
              state_reason: reason,
            }),
        });

        expect((await adapter.getIssue("42")).status).toBe(status);
      }
    );

    it("should get issue with # prefix", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockGitHubIssue),
      });

      await adapter.getIssue("#42");

      expect(mockFetch).toHaveBeenLastCalledWith(
        "https://api.github.com/repos/testowner/testrepo/issues/42",
        expect.any(Object)
      );
    });

    it("should get issue with full repo context", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockGitHubIssue),
      });

      await adapter.getIssue("otherowner/otherrepo#123");

      expect(mockFetch).toHaveBeenLastCalledWith(
        "https://api.github.com/repos/otherowner/otherrepo/issues/123",
        expect.any(Object)
      );
    });

    it("should throw error when repository not configured", async () => {
      const adapterNoRepo = new GitHubAdapter({ provider: "GITHUB" });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ login: "testuser" }),
      });
      await adapterNoRepo.authenticate({
        type: "api_key",
        apiKey: "ghp_test_token",
      });

      await expect(adapterNoRepo.getIssue("42")).rejects.toThrow(
        "GitHub repository not configured"
      );
    });
  });

  describe("getLinkedIssues", () => {
    const mockSubIssuesResponse = [
      {
        id: 1234567,
        number: 42,
        title: "Sub one",
        html_url: "https://github.com/testowner/testrepo/issues/42",
      },
      {
        id: 1234568,
        number: 43,
        title: "Sub two",
        html_url: "https://github.com/testowner/testrepo/issues/43",
      },
    ];

    const mockTimelineResponse = [
      { event: "labeled", actor: { login: "u" } },
      {
        event: "cross-referenced",
        actor: { login: "u" },
        source: {
          type: "issue",
          issue: {
            id: 9876543,
            number: 99,
            repository: { full_name: "acme/other-repo" },
          },
        },
      },
      { event: "closed", actor: { login: "u" } },
    ];

    beforeEach(async () => {
      mockFetch.mockReset();
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ login: "testuser" }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "ghp_test_token" });
      // Disable retry + rate-limit in this suite. We're testing the
      // sub_issues / timeline routing inside getLinkedIssues, not the
      // BaseAdapter retry loop. With retries enabled, a single rejected
      // mock would be re-fetched and consume the next mock in the queue
      // (e.g., the one intended for the parallel timeline call), leading
      // to wrong-call mock attribution. Retry behavior is covered by the
      // BaseAdapter tests separately.
      (adapter as any).maxRetries = 0;
      (adapter as any).rateLimitDelay = 0;
    });

    afterEach(() => {
      mockFetch.mockReset();
    });

    /**
     * Answers each of an issue's link lookups by the end of its path. A
     * number is an HTTP error status, an Error a network failure, anything
     * else the JSON body; a lookup left out answers with an empty list.
     */
    const answerLinkLookups = (routes: Record<string, unknown>) => {
      mockFetch.mockImplementation((url: string) => {
        const path = url.split("?")[0];
        const suffix = Object.keys(routes).find((key) =>
          path.endsWith(`/${key}`)
        );
        const answer = suffix ? routes[suffix] : [];
        if (answer instanceof Error) return Promise.reject(answer);
        if (typeof answer === "number") {
          return Promise.resolve({
            ok: false,
            status: answer,
            statusText: "Error",
            text: () => Promise.resolve("Error"),
          });
        }
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve(answer),
        });
      });
    };

    const calledPaths = () =>
      mockFetch.mock.calls.map((c) => (c[0] as string).split("?")[0]);

    it("should return refs from both sub_issues and cross-referenced timeline events on the happy path", async () => {
      answerLinkLookups({
        sub_issues: mockSubIssuesResponse,
        timeline: mockTimelineResponse,
      });

      const result = await adapter.getLinkedIssues!("42");

      expect(result).toEqual([
        {
          id: "testowner/testrepo#42",
          key: "#42",
          linkType: "sub_issue",
          direction: "outward",
        },
        {
          id: "testowner/testrepo#43",
          key: "#43",
          linkType: "sub_issue",
          direction: "outward",
        },
        {
          id: "acme/other-repo#99",
          key: "acme/other-repo#99",
          linkType: "cross_referenced",
          direction: "inward",
        },
      ]);

      expect(calledPaths()).toEqual(
        expect.arrayContaining([
          "https://api.github.com/repos/testowner/testrepo/issues/42/sub_issues",
          "https://api.github.com/repos/testowner/testrepo/issues/42/timeline",
        ])
      );
    });

    it("should return blocked-by, blocking and relates-to links", async () => {
      const linked = (number: number, repository = "testowner/testrepo") => ({
        id: 5000 + number,
        number,
        title: `Issue ${number}`,
        repository_url: `https://api.github.com/repos/${repository}`,
      });
      answerLinkLookups({
        "dependencies/blocked_by": [linked(7)],
        "dependencies/blocking": [linked(8), linked(3, "acme/platform")],
        relates_to: [linked(9)],
      });

      const result = await adapter.getLinkedIssues!("42");

      expect(result).toEqual([
        {
          id: "testowner/testrepo#7",
          key: "#7",
          linkType: "blocked_by",
          direction: "inward",
        },
        {
          id: "testowner/testrepo#8",
          key: "#8",
          linkType: "blocking",
          direction: "outward",
        },
        {
          id: "acme/platform#3",
          key: "acme/platform#3",
          linkType: "blocking",
          direction: "outward",
        },
        {
          id: "testowner/testrepo#9",
          key: "#9",
          linkType: "relates_to",
          direction: "outward",
        },
      ]);
      expect(calledPaths()).toEqual(
        expect.arrayContaining([
          "https://api.github.com/repos/testowner/testrepo/issues/42/dependencies/blocked_by",
          "https://api.github.com/repos/testowner/testrepo/issues/42/dependencies/blocking",
          "https://api.github.com/repos/testowner/testrepo/issues/42/relates_to",
        ])
      );
    });

    it("should give every ref an id getIssue resolves, whichever repository holds the issue", async () => {
      answerLinkLookups({
        "dependencies/blocked_by": [
          {
            number: 3,
            repository_url: "https://api.github.com/repos/acme/platform",
          },
        ],
      });
      const [ref] = await adapter.getLinkedIssues!("42");

      mockFetch.mockReset();
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockGitHubIssue),
      });
      await adapter.getIssue(ref.id);

      expect(mockFetch).toHaveBeenLastCalledWith(
        "https://api.github.com/repos/acme/platform/issues/3",
        expect.any(Object)
      );
    });

    it("should report an issue linked more than one way once, under the most specific relationship", async () => {
      answerLinkLookups({
        "dependencies/blocked_by": [{ number: 7 }],
        relates_to: [{ number: 7 }, { number: 9 }],
        timeline: [
          {
            event: "cross-referenced",
            source: {
              issue: {
                number: 7,
                repository: { full_name: "TestOwner/TestRepo" },
              },
            },
          },
          {
            event: "cross-referenced",
            source: { issue: { number: 11 } },
          },
        ],
      });

      const result = await adapter.getLinkedIssues!("42");

      expect(result.map((ref) => `${ref.key} ${ref.linkType}`)).toEqual([
        "#7 blocked_by",
        "#9 relates_to",
        "#11 cross_referenced",
      ]);
    });

    it("should read every page of a link list", async () => {
      const fullPage = Array.from({ length: 100 }, (_, index) => ({
        number: index + 1,
      }));
      mockFetch.mockImplementation((url: string) => {
        const isSubIssues = url.split("?")[0].endsWith("/sub_issues");
        const page = new URL(url).searchParams.get("page");
        const body = !isSubIssues
          ? []
          : page === "1"
            ? fullPage
            : [{ number: 101 }];
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve(body),
        });
      });

      const result = await adapter.getLinkedIssues!("42");

      expect(result).toHaveLength(101);
      expect(result[100].key).toBe("#101");
    });

    it("should list the parent of a sub-issue, first", async () => {
      answerLinkLookups({
        parent: { number: 7, title: "Epic" },
        sub_issues: mockSubIssuesResponse,
      });

      const result = await adapter.getLinkedIssues!("42");

      expect(result[0]).toEqual({
        id: "testowner/testrepo#7",
        key: "#7",
        linkType: "parent",
        direction: "inward",
      });
      expect(calledPaths()).toContain(
        "https://api.github.com/repos/testowner/testrepo/issues/42/parent"
      );
    });

    it("should keep the other links, without logging, for an issue with no parent", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      answerLinkLookups({ parent: 404, sub_issues: mockSubIssuesResponse });

      const result = await adapter.getLinkedIssues!("42");

      expect(result.map((ref) => ref.linkType)).toEqual([
        "sub_issue",
        "sub_issue",
      ]);
      expect(warn).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
      warn.mockRestore();
      error.mockRestore();
    });

    it("should read every page of the timeline", async () => {
      const mention = (number: number) => ({
        event: "cross-referenced",
        source: { issue: { number } },
      });
      const fullPage = Array.from({ length: 100 }, (_, index) =>
        index === 0 ? mention(500) : { event: "labeled" }
      );
      mockFetch.mockImplementation((url: string) => {
        const isTimeline = url.split("?")[0].endsWith("/timeline");
        const page = new URL(url).searchParams.get("page");
        const body = !isTimeline
          ? []
          : page === "1"
            ? fullPage
            : [mention(501)];
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve(body),
        });
      });

      const result = await adapter.getLinkedIssues!("42");

      expect(result.map((ref) => ref.key)).toEqual(["#500", "#501"]);
    });

    it("should send GitHub Accept and X-GitHub-Api-Version headers on every link lookup", async () => {
      answerLinkLookups({
        sub_issues: mockSubIssuesResponse,
        timeline: mockTimelineResponse,
      });

      await adapter.getLinkedIssues!("42");

      const lookupCalls = mockFetch.mock.calls.filter((c) =>
        (c[0] as string).includes("/issues/42/")
      );
      expect(lookupCalls).toHaveLength(6);
      for (const call of lookupCalls) {
        const headers = (call[1] as RequestInit).headers as Record<
          string,
          string
        >;
        expect(headers["Accept"]).toBe("application/vnd.github+json");
        expect(headers["X-GitHub-Api-Version"]).toBe("2022-11-28");
      }
    });

    it("should return only sub_issues entries when timeline call fails with 503 and log at error level", async () => {
      answerLinkLookups({ sub_issues: mockSubIssuesResponse, timeline: 503 });
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      const result = await adapter.getLinkedIssues!("42");

      expect(result).toHaveLength(2);
      expect(result.every((r) => r.linkType === "sub_issue")).toBe(true);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const firstArg = errorSpy.mock.calls[0].join(" ");
      expect(firstArg).toContain("[GitHubAdapter]");
      expect(firstArg).toContain("timeline");
      errorSpy.mockRestore();
    });

    it("should return only cross-referenced entries when sub_issues call fails with 403 and log at warn level", async () => {
      answerLinkLookups({ sub_issues: 403, timeline: mockTimelineResponse });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const result = await adapter.getLinkedIssues!("42");

      expect(result).toHaveLength(1);
      expect(result[0].linkType).toBe("cross_referenced");
      expect(result[0].direction).toBe("inward");
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const firstArg = warnSpy.mock.calls[0].join(" ");
      expect(firstArg).toContain("[GitHubAdapter]");
      expect(firstArg).toContain("sub_issues");
      warnSpy.mockRestore();
    });

    it("should return [] and log error twice when both sub_issues and timeline fail with 5xx", async () => {
      answerLinkLookups({ sub_issues: 502, timeline: 502 });
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      const result = await adapter.getLinkedIssues!("42");

      expect(result).toEqual([]);
      expect(errorSpy).toHaveBeenCalledTimes(2);
      errorSpy.mockRestore();
    });

    it("should return only cross-referenced entries when sub_issues raises a network error", async () => {
      answerLinkLookups({
        sub_issues: new Error("network ECONNRESET"),
        timeline: mockTimelineResponse,
      });
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      const result = await adapter.getLinkedIssues!("42");

      expect(result).toHaveLength(1);
      expect(result[0].linkType).toBe("cross_referenced");
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const firstArg = errorSpy.mock.calls[0].join(" ");
      expect(firstArg).toContain("[GitHubAdapter]");
      expect(firstArg).toContain("sub_issues");
      errorSpy.mockRestore();
    });

    it.each([404, 410])(
      "should keep the other links, without logging, when the dependency and relates-to lookups answer %s",
      async (status) => {
        answerLinkLookups({
          sub_issues: mockSubIssuesResponse,
          "dependencies/blocked_by": status,
          "dependencies/blocking": status,
          relates_to: status,
          timeline: mockTimelineResponse,
        });
        const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
        const errorSpy = vi
          .spyOn(console, "error")
          .mockImplementation(() => {});

        const result = await adapter.getLinkedIssues!("42");

        expect(result.map((ref) => ref.linkType)).toEqual([
          "sub_issue",
          "sub_issue",
          "cross_referenced",
        ]);
        expect(warnSpy).not.toHaveBeenCalled();
        expect(errorSpy).not.toHaveBeenCalled();
        warnSpy.mockRestore();
        errorSpy.mockRestore();
      }
    );

    it("should keep the other links and warn when one dependency lookup is forbidden", async () => {
      answerLinkLookups({
        "dependencies/blocked_by": 403,
        "dependencies/blocking": [{ number: 8 }],
        relates_to: [{ number: 9 }],
      });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const result = await adapter.getLinkedIssues!("42");

      expect(result.map((ref) => `${ref.key} ${ref.linkType}`)).toEqual([
        "#8 blocking",
        "#9 relates_to",
      ]);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0].join(" ")).toContain("blocked_by");
      warnSpy.mockRestore();
    });

    it("should filter timeline events to only cross-referenced ones", async () => {
      answerLinkLookups({
        timeline: [
          { event: "labeled", actor: { login: "u" } },
          {
            event: "cross-referenced",
            actor: { login: "u" },
            source: {
              type: "issue",
              issue: { id: 1, number: 1 },
            },
          },
          { event: "closed", actor: { login: "u" } },
        ],
      });

      const result = await adapter.getLinkedIssues!("42");

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({
        id: "testowner/testrepo#1",
        key: "#1",
        linkType: "cross_referenced",
        direction: "inward",
      });
    });

    it("should parse owner/repo#number form for both sub_issues and timeline URLs", async () => {
      answerLinkLookups({});

      await adapter.getLinkedIssues!("acme/widgets#42");

      expect(calledPaths()).toEqual(
        expect.arrayContaining([
          "https://api.github.com/repos/acme/widgets/issues/42/sub_issues",
          "https://api.github.com/repos/acme/widgets/issues/42/timeline",
        ])
      );
    });

    it("should use configured owner/repo and the issue number when issueId starts with #", async () => {
      answerLinkLookups({});

      await adapter.getLinkedIssues!("#42");

      expect(calledPaths()).toEqual(
        expect.arrayContaining([
          "https://api.github.com/repos/testowner/testrepo/issues/42/sub_issues",
          "https://api.github.com/repos/testowner/testrepo/issues/42/timeline",
        ])
      );
    });

    it("should reject owner/repo/sub#number forms with slashes in the repo segment", async () => {
      answerLinkLookups({});

      await adapter.getLinkedIssues!("acme/foo/bar#42");

      const calledUrls = mockFetch.mock.calls.map((c) => c[0] as string);
      expect(
        calledUrls.some((u) =>
          u.includes("/repos/acme/foo/bar/issues/42/sub_issues")
        )
      ).toBe(false);
      expect(
        calledUrls.some((u) =>
          u.includes("/repos/acme/foo/issues/bar#42/sub_issues")
        )
      ).toBe(false);
    });

    it("should fail soft on bare '#' input rather than building a malformed URL", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const result = await adapter.getLinkedIssues!("#");

      expect(result).toEqual([]);
      const calledUrls = mockFetch.mock.calls.map((c) => c[0] as string);
      expect(calledUrls.some((u) => u.includes("/issues//sub_issues"))).toBe(
        false
      );
      expect(warnSpy).toHaveBeenCalled();
      const firstArg = warnSpy.mock.calls[0].join(" ");
      expect(firstArg).toContain("[GitHubAdapter]");
      expect(firstArg).toContain("getLinkedIssues");
      warnSpy.mockRestore();
    });

    it("should fail soft on '#abc' (non-numeric) input rather than building a malformed URL", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const result = await adapter.getLinkedIssues!("#abc");

      expect(result).toEqual([]);
      const calledUrls = mockFetch.mock.calls.map((c) => c[0] as string);
      expect(calledUrls.some((u) => u.includes("/issues/abc/sub_issues"))).toBe(
        false
      );
      expect(warnSpy).toHaveBeenCalled();
      const firstArg = warnSpy.mock.calls[0].join(" ");
      expect(firstArg).toContain("[GitHubAdapter]");
      expect(firstArg).toContain("getLinkedIssues");
      warnSpy.mockRestore();
    });
  });

  describe("getIssueComments", () => {
    const mockGitHubCommentsResponse = [
      {
        id: 1,
        body: "Looks good",
        user: { login: "alice" },
        created_at: "2026-01-01T00:00:00Z",
      },
      {
        id: 2,
        body: "Ship it",
        user: { login: "bob" },
        created_at: "2026-01-02T00:00:00Z",
      },
    ];

    beforeEach(async () => {
      mockFetch.mockReset();
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ login: "testuser" }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "ghp_test_token" });
    });

    afterEach(() => {
      mockFetch.mockReset();
    });

    it("should request /repos/{owner}/{repo}/issues/{n}/comments using configured owner/repo for a numeric issueId", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockGitHubCommentsResponse),
      });

      await adapter.getIssueComments!("42");

      const lastCall = mockFetch.mock.calls[mockFetch.mock.calls.length - 1];
      const calledUrl = lastCall[0] as string;
      expect(calledUrl).toContain(
        "/repos/testowner/testrepo/issues/42/comments"
      );
    });

    it("should request /repos/{owner}/{repo}/issues/{n}/comments using owner/repo override for owner/repo#n form", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve([]),
      });

      await adapter.getIssueComments!("acme/widgets#42");

      const lastCall = mockFetch.mock.calls[mockFetch.mock.calls.length - 1];
      const calledUrl = lastCall[0] as string;
      expect(calledUrl).toContain("/repos/acme/widgets/issues/42/comments");
    });

    it("walks every page of the comments endpoint", async () => {
      (adapter as any).rateLimitDelay = 0;
      const comments = (from: number, count: number) =>
        Array.from({ length: count }, (_, i) => ({
          id: from + i + 1,
          body: `c${from + i + 1}`,
          user: { login: "alice" },
          created_at: "2026-01-01T00:00:00Z",
        }));
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(comments(0, 100)),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(comments(100, 1)),
        });

      const result = await adapter.getIssueComments!("42");

      expect(result).toHaveLength(101);
      expect(result[100].id).toBe("101");
      const urls = mockFetch.mock.calls
        .map((c: any[]) => c[0] as string)
        .filter((u) => u.includes("/comments"));
      expect(urls).toEqual([
        "https://api.github.com/repos/testowner/testrepo/issues/42/comments?per_page=100&page=1",
        "https://api.github.com/repos/testowner/testrepo/issues/42/comments?per_page=100&page=2",
      ]);
    });

    it("should map all comments to IssueComment[] on the happy path", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockGitHubCommentsResponse),
      });

      const result = await adapter.getIssueComments!("42");

      expect(result).toEqual([
        {
          id: "1",
          author: "alice",
          body: "Looks good",
          created: "2026-01-01T00:00:00Z",
        },
        {
          id: "2",
          author: "bob",
          body: "Ship it",
          created: "2026-01-02T00:00:00Z",
        },
      ]);
    });

    it("should fall back to 'Unknown' when user is missing or login is falsy", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve([
            {
              id: 10,
              body: "no user",
              created_at: "2026-01-03T00:00:00Z",
            },
            {
              id: 11,
              body: "blank login",
              user: { login: "" },
              created_at: "2026-01-04T00:00:00Z",
            },
          ]),
      });

      const result = await adapter.getIssueComments!("42");

      expect(result).toHaveLength(2);
      expect(result[0].author).toBe("Unknown");
      expect(result[1].author).toBe("Unknown");
    });

    it("should return [] when response is empty array or non-array (e.g., null)", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve([]),
      });

      const result1 = await adapter.getIssueComments!("42");
      expect(result1).toEqual([]);

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(null),
      });

      const result2 = await adapter.getIssueComments!("42");
      expect(result2).toEqual([]);
    });

    it("should skip malformed entries and keep valid ones", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve([
            null,
            {
              id: 7,
              body: "valid",
              user: { login: "carol" },
              created_at: "2026-01-05T00:00:00Z",
            },
          ]),
      });

      const result = await adapter.getIssueComments!("42");

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({
        id: "7",
        author: "carol",
        body: "valid",
        created: "2026-01-05T00:00:00Z",
      });
    });

    it("should fail soft on 403 by returning [] and logging at warn level", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 403,
        statusText: "Forbidden",
        text: () => Promise.resolve("Forbidden"),
      });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const result = await adapter.getIssueComments!("42");

      expect(result).toEqual([]);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const firstArg = warnSpy.mock.calls[0].join(" ");
      expect(firstArg).toContain("[GitHubAdapter]");
      expect(firstArg).toContain("getIssueComments");
      expect(firstArg).toContain("42");
      warnSpy.mockRestore();
    });

    it("should fail soft on 404 by returning [] and logging at warn level", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: "Not Found",
        text: () => Promise.resolve("Not Found"),
      });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const result = await adapter.getIssueComments!("42");

      expect(result).toEqual([]);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const firstArg = warnSpy.mock.calls[0].join(" ");
      expect(firstArg).toContain("[GitHubAdapter]");
      expect(firstArg).toContain("getIssueComments");
      expect(firstArg).toContain("42");
      warnSpy.mockRestore();
    });

    it("should fail soft on 5xx by returning [] and logging at error level", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 503,
        statusText: "Service Unavailable",
        text: () => Promise.resolve("Service Unavailable"),
      });
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      const result = await adapter.getIssueComments!("42");

      expect(result).toEqual([]);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const firstArg = errorSpy.mock.calls[0].join(" ");
      expect(firstArg).toContain("[GitHubAdapter]");
      expect(firstArg).toContain("getIssueComments");
      expect(firstArg).toContain("42");
      errorSpy.mockRestore();
    });

    it("should fail soft on network error by returning [] and logging at error level", async () => {
      mockFetch.mockRejectedValueOnce(new Error("network ECONNRESET"));
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      const result = await adapter.getIssueComments!("42");

      expect(result).toEqual([]);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const firstArg = errorSpy.mock.calls[0].join(" ");
      expect(firstArg).toContain("[GitHubAdapter]");
      expect(firstArg).toContain("getIssueComments");
      expect(firstArg).toContain("42");
      errorSpy.mockRestore();
    });

    it("should fail soft on bare '#' input rather than building a malformed URL", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      const result = await adapter.getIssueComments!("#");

      expect(result).toEqual([]);
      const calledUrls = mockFetch.mock.calls.map((c) => c[0] as string);
      expect(calledUrls.some((u) => u.includes("/issues//comments"))).toBe(
        false
      );
      expect(errorSpy).toHaveBeenCalled();
      const firstArg = errorSpy.mock.calls[0].join(" ");
      expect(firstArg).toContain("[GitHubAdapter]");
      expect(firstArg).toContain("getIssueComments");
      errorSpy.mockRestore();
    });

    it("should fail soft on '#abc' (non-numeric) input rather than building a malformed URL", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      const result = await adapter.getIssueComments!("#abc");

      expect(result).toEqual([]);
      const calledUrls = mockFetch.mock.calls.map((c) => c[0] as string);
      expect(calledUrls.some((u) => u.includes("/issues/abc/comments"))).toBe(
        false
      );
      expect(errorSpy).toHaveBeenCalled();
      const firstArg = errorSpy.mock.calls[0].join(" ");
      expect(firstArg).toContain("[GitHubAdapter]");
      expect(firstArg).toContain("getIssueComments");
      errorSpy.mockRestore();
    });
  });

  describe("searchIssues", () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ login: "testuser" }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "ghp_test_token" });
    });

    it("should search issues with query", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockSearchResponse),
      });

      const result = await adapter.searchIssues({
        query: "bug",
      });

      expect(mockFetch).toHaveBeenLastCalledWith(
        expect.stringContaining("https://api.github.com/search/issues"),
        expect.any(Object)
      );

      // Verify query contains is:issue and repo filter
      const url = mockFetch.mock.calls[mockFetch.mock.calls.length - 1][0];
      expect(url).toContain("is%3Aissue"); // URL encoded "is:issue"
      expect(url).toContain("repo%3Atestowner%2Ftestrepo"); // URL encoded "repo:testowner/testrepo"
      expect(url).toContain("bug");

      expect(result.issues).toHaveLength(2);
      expect(result.total).toBe(2);
      expect(result.hasMore).toBe(false);
    });

    it("fetches an issue by number for a '#42' query instead of searching", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockGitHubIssue),
      });

      const result = await adapter.searchIssues({ query: "#42" });

      expect(mockFetch).toHaveBeenLastCalledWith(
        "https://api.github.com/repos/testowner/testrepo/issues/42",
        expect.any(Object)
      );
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0].key).toBe("#42");
      expect(result.total).toBe(1);
    });

    it("answers an empty list when the numbered issue is missing or a pull request", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: "Not Found",
        json: () => Promise.resolve({ message: "Not Found" }),
        text: () => Promise.resolve("Not Found"),
      });
      expect(await adapter.searchIssues({ query: "#999" })).toEqual({
        issues: [],
        total: 0,
        hasMore: false,
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({ ...mockGitHubIssue, pull_request: { url: "x" } }),
      });
      expect((await adapter.searchIssues({ query: "#42" })).issues).toEqual([]);
    });

    it("applies the status filter to a numbered lookup", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ ...mockGitHubIssue, state: "open" }),
      });
      const result = await adapter.searchIssues({
        query: "#42",
        status: ["closed"],
      });
      expect(result.issues).toEqual([]);
    });

    it("should search with status filter", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockSearchResponse),
      });

      await adapter.searchIssues({
        status: ["open"],
      });

      const url = mockFetch.mock.calls[mockFetch.mock.calls.length - 1][0];
      expect(url).toContain("is%3Aopen"); // URL encoded "is:open"
    });

    it("should search closed issues for a close-reason status", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockSearchResponse),
      });

      await adapter.searchIssues({
        status: ["duplicate"],
      });

      const url = mockFetch.mock.calls[mockFetch.mock.calls.length - 1][0];
      expect(url).toContain("is%3Aclosed");
    });

    it("should search with assignee filter", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockSearchResponse),
      });

      await adapter.searchIssues({
        assignee: "testuser",
      });

      const url = mockFetch.mock.calls[mockFetch.mock.calls.length - 1][0];
      expect(url).toContain("assignee%3Atestuser"); // URL encoded "assignee:testuser"
    });

    it("should search with label filter", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockSearchResponse),
      });

      await adapter.searchIssues({
        labels: ["bug", "critical"],
      });

      const url = mockFetch.mock.calls[mockFetch.mock.calls.length - 1][0];
      expect(url).toContain("label"); // Should contain label filter
    });

    it("should scope by recency window (updatedWithinDays)", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockSearchResponse),
      });

      await adapter.searchIssues({
        updatedWithinDays: 30,
      });

      const url = mockFetch.mock.calls[mockFetch.mock.calls.length - 1][0];
      const decoded = decodeURIComponent(url.replace(/\+/g, " "));
      // GitHub range qualifier: updated:>=YYYY-MM-DD
      expect(decoded).toMatch(/updated:>=\d{4}-\d{2}-\d{2}/);
    });

    it("should handle pagination", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockSearchResponse),
      });

      await adapter.searchIssues({
        limit: 10,
        offset: 20,
      });

      const url = mockFetch.mock.calls[mockFetch.mock.calls.length - 1][0];
      expect(url).toContain("per_page=10");
      expect(url).toContain("page=3"); // offset 20 / limit 10 + 1 = 3
    });

    it("should indicate hasMore when results are incomplete", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            ...mockSearchResponse,
            incomplete_results: true,
          }),
      });

      const result = await adapter.searchIssues({});

      expect(result.hasMore).toBe(true);
    });

    it("should use plain query text for non-key searches", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockSearchResponse),
      });

      await adapter.searchIssues({ query: "authentication bug" });

      const url = mockFetch.mock.calls[mockFetch.mock.calls.length - 1][0];
      expect(url).toContain("authentication+bug");
      expect(url).not.toContain("number%3A");
    });
  });

  describe("getProjects", () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ login: "testuser" }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "ghp_test_token" });
    });

    it("should return user repositories", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve([
            { full_name: "user/repo1", name: "repo1" },
            { full_name: "user/repo2", name: "repo2" },
          ]),
      });

      const result = await adapter.getProjects();

      expect(mockFetch).toHaveBeenLastCalledWith(
        "https://api.github.com/user/repos?sort=updated&per_page=100&page=1",
        expect.any(Object)
      );

      expect(result).toEqual([
        { id: "user/repo1", key: "repo1", name: "user/repo1" },
        { id: "user/repo2", key: "repo2", name: "user/repo2" },
      ]);
    });

    it("walks every page of /user/repos", async () => {
      (adapter as any).rateLimitDelay = 0;
      const repos = (from: number, count: number) =>
        Array.from({ length: count }, (_, i) => ({
          full_name: `user/repo${from + i + 1}`,
          name: `repo${from + i + 1}`,
        }));
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(repos(0, 100)),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(repos(100, 3)),
        });

      const result = await adapter.getProjects();

      expect(result).toHaveLength(103);
      expect(result[102].id).toBe("user/repo103");
      const urls = mockFetch.mock.calls
        .map((c: any[]) => c[0] as string)
        .filter((u) => u.includes("/user/repos"));
      expect(urls).toEqual([
        "https://api.github.com/user/repos?sort=updated&per_page=100&page=1",
        "https://api.github.com/user/repos?sort=updated&per_page=100&page=2",
      ]);
    });
  });

  describe("linkToTestCase", () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ login: "testuser" }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "ghp_test_token" });
    });

    it("should add a comment linking to test case", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ id: 123 }),
      });

      await adapter.linkToTestCase("42", "TC-001");

      expect(mockFetch).toHaveBeenLastCalledWith(
        "https://api.github.com/repos/testowner/testrepo/issues/42/comments",
        expect.objectContaining({
          method: "POST",
          body: expect.stringContaining("Linked to test case: TC-001"),
        })
      );
    });

    it("comments on the issue in the repository its id names", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ id: 123 }),
      });

      await adapter.linkToTestCase("other/docs#7", "TC-001");

      expect(mockFetch).toHaveBeenLastCalledWith(
        "https://api.github.com/repos/other/docs/issues/7/comments",
        expect.objectContaining({ method: "POST" })
      );
    });

    it("should include metadata in comment when provided", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ id: 123 }),
      });

      await adapter.linkToTestCase("42", "TC-001", { testRun: "TR-100" });

      const body = JSON.parse(
        mockFetch.mock.calls[mockFetch.mock.calls.length - 1][1].body
      );
      expect(body.body).toContain("Metadata:");
      expect(body.body).toContain("TR-100");
    });
  });

  describe("syncIssue", () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ login: "testuser" }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "ghp_test_token" });
    });

    it("should fetch and return issue data", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockGitHubIssue),
      });

      const result = await adapter.syncIssue("42");

      expect(result.id).toBe("testowner/testrepo#42");
      expect(result.title).toBe("Test Issue");
      expect(result.status).toBe("open");
    });
  });

  describe("mapGitHubIssue", () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ login: "testuser" }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "ghp_test_token" });
    });

    it("should map GitHub issue to IssueData format", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockGitHubIssue),
      });

      const result = await adapter.getIssue("42");

      expect(result).toMatchObject({
        id: "testowner/testrepo#42",
        key: "#42",
        title: "Test Issue",
        description: "This is a test issue description",
        status: "open",
        url: "https://github.com/testowner/testrepo/issues/42",
      });
    });

    it("should extract owner/repo from repository_url in search results", async () => {
      const searchResult = {
        ...mockGitHubIssue,
        repository_url: "https://api.github.com/repos/searchowner/searchrepo",
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            total_count: 1,
            incomplete_results: false,
            items: [searchResult],
          }),
      });

      const result = await adapter.searchIssues({ query: "test" });

      expect(result.issues[0].customFields).toEqual({
        _github_owner: "searchowner",
        _github_repo: "searchrepo",
      });
    });

    it("should handle issue without assignee", async () => {
      const issueNoAssignee = {
        ...mockGitHubIssue,
        assignee: null,
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(issueNoAssignee),
      });

      const result = await adapter.getIssue("42");

      expect(result.assignee).toBeUndefined();
    });

    it("should handle issue without reporter", async () => {
      const issueNoReporter = {
        ...mockGitHubIssue,
        user: null,
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(issueNoReporter),
      });

      const result = await adapter.getIssue("42");

      expect(result.reporter).toBeUndefined();
    });
  });

  describe("createIssue with TipTap doc description (INT-05)", () => {
    beforeEach(async () => {
      // Authenticate first
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ login: "testuser" }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "ghp_test_token" });
    });

    it("renders TipTap doc description as markdown for GitHub", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockGitHubIssue),
      });

      const tiptapDoc = {
        type: "doc" as const,
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Iteration 3 of 5 failed on " },
              { type: "text", text: "Bad password", marks: [{ type: "code" }] },
              { type: "text", text: "." },
            ],
          },
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableHeader",
                    content: [
                      {
                        type: "paragraph",
                        content: [{ type: "text", text: "Parameter" }],
                      },
                    ],
                  },
                  {
                    type: "tableHeader",
                    content: [
                      {
                        type: "paragraph",
                        content: [{ type: "text", text: "Value" }],
                      },
                    ],
                  },
                ],
              },
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableCell",
                    content: [
                      {
                        type: "paragraph",
                        content: [{ type: "text", text: "username" }],
                      },
                    ],
                  },
                  {
                    type: "tableCell",
                    content: [
                      {
                        type: "paragraph",
                        content: [{ type: "text", text: "alice" }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      };

      await adapter.createIssue({
        title: "Failed iteration",
        description: tiptapDoc,
        projectId: "testowner/testrepo",
      });

      // Inspect the POST body to confirm the description was converted to markdown
      const postCall = mockFetch.mock.calls.find(
        (c) => c[1]?.method === "POST"
      );
      expect(postCall).toBeDefined();
      const body = JSON.parse(postCall![1].body as string);
      // The doc was rendered to GFM markdown — pipe table + escaped text
      expect(body.body).toContain("| Parameter | Value |");
      expect(body.body).toContain("| --- | --- |");
      expect(body.body).toContain("| username | alice |");
      // The trailing period in the prose lead is escaped per the GFM rules
      expect(body.body).toMatch(
        /Iteration 3 of 5 failed on `Bad password`\\\./
      );
    });

    it("passes plain string description through unchanged (back-compat)", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockGitHubIssue),
      });

      await adapter.createIssue({
        title: "Plain issue",
        description: "Just a plain string description",
        projectId: "testowner/testrepo",
      });

      const postCall = mockFetch.mock.calls.find(
        (c) => c[1]?.method === "POST"
      );
      const body = JSON.parse(postCall![1].body as string);
      expect(body.body).toBe("Just a plain string description");
    });

    it("handles empty string description as before (back-compat)", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockGitHubIssue),
      });

      await adapter.createIssue({
        title: "No body",
        description: "",
        projectId: "testowner/testrepo",
      });

      const postCall = mockFetch.mock.calls.find(
        (c) => c[1]?.method === "POST"
      );
      const body = JSON.parse(postCall![1].body as string);
      expect(body.body).toBe("");
    });
  });

  describe("milestone sync", () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ login: "testuser" }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "ghp_test_token" });
    });

    const milestone = {
      number: 4,
      title: "v1.2",
      description: "Release train",
      state: "open",
      due_on: "2026-11-17T00:00:00Z",
      closed_at: null,
      html_url: "https://github.com/testowner/testrepo/milestone/4",
    };

    it("declares RELEASE and ITERATION milestones with webhook support", () => {
      expect(adapter.getCapabilities().milestones).toEqual({
        kinds: ["RELEASE", "ITERATION"],
        webhooks: true,
      });
    });

    it("lists open milestones as ACTIVE releases keyed owner/repo#number", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve([milestone]),
      });

      const result = await adapter.getExternalMilestones({
        projectKey: "testowner/testrepo",
        kind: "RELEASE",
      });

      expect(mockFetch.mock.calls[mockFetch.mock.calls.length - 1][0]).toBe(
        "https://api.github.com/repos/testowner/testrepo/milestones?state=open&sort=due_on&direction=asc&per_page=100&page=1"
      );
      expect(result.hasMore).toBe(false);
      expect(result.items).toEqual([
        {
          id: "testowner/testrepo#4",
          kind: "RELEASE",
          name: "v1.2",
          description: "Release train",
          endDate: new Date("2026-11-17T00:00:00Z"),
          state: "ACTIVE",
          rawState: "open",
          url: "https://github.com/testowner/testrepo/milestone/4",
        },
      ]);
    });

    it("includes closed milestones on request, as CLOSED ending when they closed", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve([
            {
              ...milestone,
              number: 2,
              state: "closed",
              closed_at: "2026-10-01T12:00:00Z",
            },
          ]),
      });

      const result = await adapter.getExternalMilestones({
        projectKey: "testowner/testrepo",
        kind: "RELEASE",
        includeClosed: true,
      });

      expect(
        mockFetch.mock.calls[mockFetch.mock.calls.length - 1][0]
      ).toContain("state=all");
      expect(result.items[0]).toMatchObject({
        id: "testowner/testrepo#2",
        state: "CLOSED",
        rawState: "closed",
        endDate: new Date("2026-10-01T12:00:00Z"),
      });
    });

    it("pages a milestone's issues by number and drops pull requests", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve([
            mockGitHubIssue,
            { ...mockGitHubIssue, number: 43, pull_request: { url: "x" } },
          ]),
      });

      const page = await adapter.getMilestoneIssues(
        { id: "testowner/testrepo#4", kind: "RELEASE" },
        { limit: 2 }
      );

      expect(mockFetch.mock.calls[mockFetch.mock.calls.length - 1][0]).toBe(
        "https://api.github.com/repos/testowner/testrepo/issues?milestone=4&state=all&per_page=2&page=1"
      );
      expect(page.issues.map((i) => i.key)).toEqual(["#42"]);
      expect(page.hasMore).toBe(true);
      expect(page.nextPageToken).toBe("2");
    });

    it("stops paging on a short page and answers empty for a malformed ref", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve([mockGitHubIssue]),
      });
      const page = await adapter.getMilestoneIssues(
        { id: "testowner/testrepo#4", kind: "RELEASE" },
        { pageToken: "2", limit: 50 }
      );
      expect(
        mockFetch.mock.calls[mockFetch.mock.calls.length - 1][0]
      ).toContain("page=2");
      expect(page.hasMore).toBe(false);
      expect(page.nextPageToken).toBeUndefined();

      expect(
        await adapter.getMilestoneIssues({ id: "4", kind: "RELEASE" })
      ).toEqual({ issues: [], hasMore: false });
    });
  });

  describe("Project iterations", () => {
    const okJson = (payload: unknown) => ({
      ok: true,
      status: 200,
      json: () => Promise.resolve(payload),
    });

    const projectsPage = (
      nodes: unknown[],
      pageInfo = { hasNextPage: false, endCursor: null as string | null }
    ) => ({ data: { repository: { projectsV2: { pageInfo, nodes } } } });

    const sprintField = {
      id: "PVTIF_sprint",
      configuration: {
        iterations: [
          {
            id: "aaaa1111",
            title: "Sprint 12",
            startDate: "2026-11-30",
            duration: 14,
          },
          {
            id: "bbbb2222",
            title: "Sprint 13",
            startDate: "2026-12-14",
            duration: 14,
          },
        ],
        completedIterations: [
          {
            id: "cccc3333",
            title: "Sprint 11",
            startDate: "2026-11-16",
            duration: 14,
          },
        ],
      },
    };

    const project = {
      url: "https://github.com/orgs/testowner/projects/3",
      closed: false,
      // A field that is not an iteration field comes back empty.
      fields: { nodes: [{}, sprintField] },
    };

    const fieldResponse = {
      data: {
        node: {
          name: "Sprint",
          configuration: {
            iterations: [{ id: "aaaa1111" }, { id: "bbbb2222" }],
            completedIterations: [{ id: "cccc3333" }],
          },
        },
      },
    };

    const memberItem = (
      issueId: string | null,
      repository: string,
      iterationId: string | null
    ) => ({
      content: issueId
        ? { id: issueId, repository: { nameWithOwner: repository } }
        : {},
      fieldValueByName: iterationId ? { iterationId } : null,
    });

    const membersPage = (
      nodes: unknown[],
      pageInfo = { hasNextPage: false, endCursor: null as string | null }
    ) => ({ data: { node: { project: { items: { pageInfo, nodes } } } } });

    const issueNode = (
      number: number,
      extra: Record<string, unknown> = {}
    ) => ({
      number,
      title: `Issue ${number}`,
      body: "Body",
      state: "OPEN",
      stateReason: null,
      url: `https://github.com/testowner/testrepo/issues/${number}`,
      createdAt: "2026-11-20T10:00:00Z",
      updatedAt: "2026-11-21T10:00:00Z",
      repository: { nameWithOwner: "testowner/testrepo" },
      author: { login: "reporter-user" },
      assignees: {
        nodes: [{ login: "alice", avatarUrl: "https://avatars.test/alice" }],
      },
      labels: { nodes: [{ name: "bug", color: "d73a4a" }] },
      milestone: {
        number: 4,
        title: "v1.2",
        state: "OPEN",
        dueOn: "2026-12-20T00:00:00Z",
      },
      comments: { totalCount: 3 },
      issueFieldValues: {
        nodes: [
          {
            __typename: "IssueFieldMultiSelectValue",
            value: "API,Web UI",
            options: [{ name: "API" }, { name: "Web UI" }],
            field: { name: "Components", fullDatabaseId: "105" },
          },
          {
            __typename: "IssueFieldNumberValue",
            number: 5,
            field: { name: "Story points", fullDatabaseId: "103" },
          },
          {
            __typename: "IssueFieldSingleSelectValue",
            name: "High",
            field: { name: "Priority", fullDatabaseId: "101" },
          },
        ],
      },
      ...extra,
    });

    type Handlers = {
      projects?: (variables: any) => unknown;
      field?: (variables: any) => unknown;
      members?: (variables: any) => unknown;
      issues?: (variables: any, query: string) => unknown;
      milestones?: () => unknown;
    };

    /** Answers each request by what it asks for. */
    const route = (handlers: Handlers) =>
      mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
        if (!String(url).endsWith("/graphql")) {
          if (String(url).includes("/milestones?") && handlers.milestones) {
            return okJson(handlers.milestones());
          }
          throw new Error(`unexpected request ${url}`);
        }
        const { query, variables } = JSON.parse(init!.body as string);
        if (query.includes("projectsV2") && handlers.projects) {
          return okJson(handlers.projects(variables));
        }
        if (query.includes("fieldValueByName") && handlers.members) {
          return okJson(handlers.members(variables));
        }
        if (query.includes("nodes(ids") && handlers.issues) {
          return okJson(handlers.issues(variables, query));
        }
        if (handlers.field) return okJson(handlers.field(variables));
        throw new Error("unexpected GraphQL query");
      });

    const graphqlBodies = () =>
      mockFetch.mock.calls
        .filter((call) => String(call[0]).endsWith("/graphql"))
        .map((call) => JSON.parse(call[1].body as string));

    const countQueries = (marker: string) =>
      graphqlBodies().filter((body) => body.query.includes(marker)).length;

    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-05T10:00:00Z"));
      // Requests are spaced a second apart; these tests make many.
      vi.spyOn(adapter as any, "sleep").mockResolvedValue(undefined);
      mockFetch.mockResolvedValueOnce(okJson({ login: "testuser" }));
      await adapter.authenticate({ type: "api_key", apiKey: "ghp_test_token" });
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
      mockFetch.mockReset();
    });

    it("lists the open iterations of the Projects linked to the repository", async () => {
      route({ projects: () => projectsPage([project]) });

      const result = await adapter.getExternalMilestones({
        projectKey: "testowner/testrepo",
        kind: "ITERATION",
      });

      expect(graphqlBodies()[0].variables).toEqual({
        owner: "testowner",
        name: "testrepo",
        after: null,
      });
      expect(result).toEqual({
        hasMore: false,
        items: [
          {
            id: "testowner/testrepo@PVTIF_sprint:aaaa1111",
            kind: "ITERATION",
            name: "Sprint 12",
            startDate: new Date("2026-11-30T12:00:00Z"),
            endDate: new Date("2026-12-13T12:00:00Z"),
            state: "ACTIVE",
            rawState: "current",
            url: "https://github.com/orgs/testowner/projects/3",
          },
          {
            id: "testowner/testrepo@PVTIF_sprint:bbbb2222",
            kind: "ITERATION",
            name: "Sprint 13",
            startDate: new Date("2026-12-14T12:00:00Z"),
            endDate: new Date("2026-12-27T12:00:00Z"),
            state: "FUTURE",
            rawState: "planned",
            url: "https://github.com/orgs/testowner/projects/3",
          },
        ],
      });
    });

    it("includes completed iterations on request and counts a closed Project's as completed", async () => {
      route({
        projects: () =>
          projectsPage([
            project,
            {
              url: "https://github.com/orgs/testowner/projects/9",
              closed: true,
              fields: {
                nodes: [
                  {
                    id: "PVTIF_old",
                    configuration: {
                      iterations: [
                        {
                          id: "dddd4444",
                          title: "Cycle 1",
                          startDate: "2026-12-01",
                          duration: 7,
                        },
                      ],
                      completedIterations: [],
                    },
                  },
                ],
              },
            },
          ]),
      });

      const withClosed = await adapter.getExternalMilestones({
        projectKey: "testowner/testrepo",
        kind: "ITERATION",
        includeClosed: true,
      });
      expect(
        withClosed.items.map((item) => [item.name, item.state, item.rawState])
      ).toEqual([
        ["Sprint 12", "ACTIVE", "current"],
        ["Sprint 13", "FUTURE", "planned"],
        ["Sprint 11", "CLOSED", "completed"],
        ["Cycle 1", "CLOSED", "completed"],
      ]);

      const openOnly = await adapter.getExternalMilestones({
        projectKey: "testowner/testrepo",
        kind: "ITERATION",
      });
      expect(openOnly.items.map((item) => item.name)).toEqual([
        "Sprint 12",
        "Sprint 13",
      ]);
    });

    it("counts an iteration as completed once its last day is over", async () => {
      route({ projects: () => projectsPage([project]) });

      vi.setSystemTime(new Date("2026-12-13T23:59:00Z"));
      const lastDay = await adapter.getExternalMilestones({
        projectKey: "testowner/testrepo",
        kind: "ITERATION",
        includeClosed: true,
      });
      expect(lastDay.items[0]).toMatchObject({
        name: "Sprint 12",
        state: "ACTIVE",
      });

      vi.setSystemTime(new Date("2026-12-14T00:00:00Z"));
      const dayAfter = await adapter.getExternalMilestones({
        projectKey: "testowner/testrepo",
        kind: "ITERATION",
        includeClosed: true,
      });
      expect(dayAfter.items.slice(0, 2)).toMatchObject([
        { name: "Sprint 12", state: "CLOSED", rawState: "completed" },
        { name: "Sprint 13", state: "ACTIVE", rawState: "current" },
      ]);
    });

    it("reads every page of linked Projects", async () => {
      route({
        projects: (variables) =>
          variables.after === null
            ? projectsPage([project], { hasNextPage: true, endCursor: "p2" })
            : projectsPage([
                {
                  url: "https://github.com/orgs/testowner/projects/4",
                  closed: false,
                  fields: {
                    nodes: [
                      {
                        id: "PVTIF_other",
                        configuration: {
                          iterations: [
                            {
                              id: "eeee5555",
                              title: "Iteration 1",
                              startDate: "2026-12-01",
                              duration: 7,
                            },
                          ],
                        },
                      },
                    ],
                  },
                },
              ]),
      });

      const result = await adapter.getExternalMilestones({
        projectKey: "testowner/testrepo",
        kind: "ITERATION",
      });

      expect(graphqlBodies().map((body) => body.variables.after)).toEqual([
        null,
        "p2",
      ]);
      expect(result.items.map((item) => item.id)).toEqual([
        "testowner/testrepo@PVTIF_sprint:aaaa1111",
        "testowner/testrepo@PVTIF_sprint:bbbb2222",
        "testowner/testrepo@PVTIF_other:eeee5555",
      ]);
    });

    it("says which access is missing when asked for iterations alone", async () => {
      route({
        projects: () => ({
          errors: [
            {
              type: "INSUFFICIENT_SCOPES",
              message:
                "Your token has not been granted the required scopes to execute this query.",
            },
          ],
        }),
      });

      await expect(
        adapter.getExternalMilestones({
          projectKey: "testowner/testrepo",
          kind: "ITERATION",
        })
      ).rejects.toThrow(/read:project/);
    });

    it("returns both kinds together when no kind is asked for", async () => {
      route({
        milestones: () => [
          { number: 4, title: "v1.2", state: "open", due_on: null },
        ],
        projects: () => projectsPage([project]),
      });

      const result = await adapter.getExternalMilestones({
        projectKey: "testowner/testrepo",
      });

      expect(result.items.map((item) => [item.kind, item.name])).toEqual([
        ["RELEASE", "v1.2"],
        ["ITERATION", "Sprint 12"],
        ["ITERATION", "Sprint 13"],
      ]);
      expect(result).not.toHaveProperty("warnings");
    });

    it("returns the releases with a warning when iterations cannot be read", async () => {
      route({
        milestones: () => [
          { number: 4, title: "v1.2", state: "open", due_on: null },
        ],
        projects: () => ({
          errors: [{ type: "FORBIDDEN", message: "Resource not accessible" }],
        }),
      });

      const result = await adapter.getExternalMilestones({
        projectKey: "testowner/testrepo",
      });

      expect(result.items.map((item) => item.id)).toEqual([
        "testowner/testrepo#4",
      ]);
      expect(result.warnings).toEqual([
        expect.stringContaining("GitHub refused access to Projects"),
      ]);
    });

    it("has no iterations on a server that does not know Projects", async () => {
      route({
        projects: () => ({
          errors: [
            {
              message: "Field 'projectsV2' doesn't exist on type 'Repository'",
              extensions: { code: "undefinedField" },
            },
          ],
        }),
      });

      expect(
        await adapter.getExternalMilestones({
          projectKey: "testowner/testrepo",
          kind: "ITERATION",
        })
      ).toEqual({ items: [], hasMore: false });
    });

    it("lists the repository's issues in an iteration, without pull requests, drafts and other repositories", async () => {
      route({
        field: () => fieldResponse,
        members: (variables) =>
          variables.after === null
            ? membersPage(
                [
                  memberItem("I_7", "TestOwner/TestRepo", "aaaa1111"),
                  memberItem("I_8", "testowner/other", "aaaa1111"),
                  memberItem(null, "", "aaaa1111"),
                  memberItem("I_9", "testowner/testrepo", "bbbb2222"),
                ],
                { hasNextPage: true, endCursor: "m2" }
              )
            : membersPage([
                memberItem("I_10", "testowner/testrepo", "aaaa1111"),
                memberItem("I_11", "testowner/testrepo", null),
              ]),
        issues: () => ({
          data: {
            nodes: [
              issueNode(7),
              issueNode(10, {
                state: "CLOSED",
                stateReason: "DUPLICATE",
                author: { __typename: "Bot", login: "uat-app" },
                assignees: { nodes: [] },
                milestone: null,
                issueFieldValues: { nodes: [] },
              }),
            ],
          },
        }),
      });

      const page = await adapter.getMilestoneIssues({
        id: "testowner/testrepo@PVTIF_sprint:aaaa1111",
        kind: "ITERATION",
      });

      const bodies = graphqlBodies();
      expect(bodies[0].variables).toEqual({ field: "PVTIF_sprint" });
      expect(bodies[1].variables).toEqual({
        field: "PVTIF_sprint",
        name: "Sprint",
        after: null,
      });
      expect(bodies[2].variables.after).toBe("m2");
      expect(bodies[3].variables).toEqual({ ids: ["I_7", "I_10"] });

      expect(page.total).toBe(2);
      expect(page.hasMore).toBe(false);
      expect(page.nextPageToken).toBeUndefined();
      expect(page.issues[0]).toMatchObject({
        id: "testowner/testrepo#7",
        key: "#7",
        title: "Issue 7",
        description: "Body",
        status: "open",
        priority: "High",
        assignee: { id: "alice", avatarUrl: "https://avatars.test/alice" },
        reporter: { id: "reporter-user" },
        labels: ["bug"],
        labelColors: { bug: "d73a4a" },
        commentCount: 3,
        milestone: {
          id: "4",
          name: "v1.2",
          state: "open",
          dueDate: "2026-12-20T00:00:00Z",
        },
        customFields: {
          Priority: "High",
          Components: ["API", "Web UI"],
          "Story points": 5,
          _github_owner: "testowner",
          _github_repo: "testrepo",
        },
        url: "https://github.com/testowner/testrepo/issues/7",
      });
      // Field values come in the order of their fields' ids, as from REST.
      expect(Object.keys(page.issues[0].customFields!)).toEqual([
        "Priority",
        "Story points",
        "Components",
        "_github_owner",
        "_github_repo",
      ]);
      expect(page.issues[1]).toMatchObject({
        id: "testowner/testrepo#10",
        status: "duplicate",
        priority: undefined,
        assignee: undefined,
        milestone: undefined,
        reporter: { id: "uat-app[bot]", name: "uat-app[bot]" },
      });
    });

    it("reads the Project once for several iterations and pages members by offset", async () => {
      route({
        field: () => fieldResponse,
        members: () =>
          membersPage([
            memberItem("I_1", "testowner/testrepo", "aaaa1111"),
            memberItem("I_2", "testowner/testrepo", "aaaa1111"),
            memberItem("I_3", "testowner/testrepo", "aaaa1111"),
            memberItem("I_4", "testowner/testrepo", "bbbb2222"),
          ]),
        issues: (variables) => ({
          data: {
            nodes: variables.ids.map((id: string) =>
              issueNode(Number(id.slice(2)))
            ),
          },
        }),
      });

      const first = await adapter.getMilestoneIssues(
        { id: "testowner/testrepo@PVTIF_sprint:aaaa1111", kind: "ITERATION" },
        { limit: 2 }
      );
      expect(first.issues.map((issue) => issue.key)).toEqual(["#1", "#2"]);
      expect(first).toMatchObject({
        total: 3,
        hasMore: true,
        nextPageToken: "2",
      });

      const second = await adapter.getMilestoneIssues(
        { id: "testowner/testrepo@PVTIF_sprint:aaaa1111", kind: "ITERATION" },
        { limit: 2, pageToken: "2" }
      );
      expect(second.issues.map((issue) => issue.key)).toEqual(["#3"]);
      expect(second.hasMore).toBe(false);

      const other = await adapter.getMilestoneIssues({
        id: "testowner/testrepo@PVTIF_sprint:bbbb2222",
        kind: "ITERATION",
      });
      expect(other.issues.map((issue) => issue.key)).toEqual(["#4"]);

      expect(countQueries("fieldValueByName")).toBe(1);

      // Half a minute on, the Project is read again.
      vi.setSystemTime(new Date("2026-12-05T10:00:29Z"));
      await adapter.getMilestoneIssues({
        id: "testowner/testrepo@PVTIF_sprint:bbbb2222",
        kind: "ITERATION",
      });
      expect(countQueries("fieldValueByName")).toBe(1);

      vi.setSystemTime(new Date("2026-12-05T10:00:31Z"));
      await adapter.getMilestoneIssues({
        id: "testowner/testrepo@PVTIF_sprint:bbbb2222",
        kind: "ITERATION",
      });
      expect(countQueries("fieldValueByName")).toBe(2);
    });

    it("shares one read of the Project between requests made together, however long it takes", async () => {
      let release: (() => void) | undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      route({
        field: () => fieldResponse,
        members: async () => {
          await held;
          return membersPage([
            memberItem("I_1", "testowner/testrepo", "aaaa1111"),
            memberItem("I_4", "testowner/testrepo", "bbbb2222"),
          ]);
        },
        issues: (variables) => ({
          data: {
            nodes: variables.ids.map((id: string) =>
              issueNode(Number(id.slice(2)))
            ),
          },
        }),
      });

      const first = adapter.getMilestoneIssues({
        id: "testowner/testrepo@PVTIF_sprint:aaaa1111",
        kind: "ITERATION",
      });
      // The read outlasts the time a finished one is kept.
      vi.setSystemTime(new Date("2026-12-05T10:05:00Z"));
      const second = adapter.getMilestoneIssues({
        id: "testowner/testrepo@PVTIF_sprint:bbbb2222",
        kind: "ITERATION",
      });
      release!();

      expect((await first).issues.map((issue) => issue.key)).toEqual(["#1"]);
      expect((await second).issues.map((issue) => issue.key)).toEqual(["#4"]);
      expect(countQueries("fieldValueByName")).toBe(1);
    });

    it("answers empty for an iteration with no issue of the repository, without asking for issues", async () => {
      route({
        field: () => fieldResponse,
        members: () =>
          membersPage([memberItem("I_8", "testowner/other", "cccc3333")]),
      });

      expect(
        await adapter.getMilestoneIssues({
          id: "testowner/testrepo@PVTIF_sprint:cccc3333",
          kind: "ITERATION",
        })
      ).toEqual({ issues: [], total: 0, hasMore: false });
      expect(countQueries("nodes(ids")).toBe(0);
    });

    it("refuses an iteration the field no longer holds", async () => {
      route({
        field: () => fieldResponse,
        members: () => membersPage([]),
      });

      await expect(
        adapter.getMilestoneIssues({
          id: "testowner/testrepo@PVTIF_sprint:ffff9999",
          kind: "ITERATION",
        })
      ).rejects.toThrow("GitHub Project iteration ffff9999 was not found");
    });

    it("refuses a field that no longer exists and reads again on the next call", async () => {
      let exists = false;
      route({
        field: () =>
          exists
            ? fieldResponse
            : {
                data: { node: null },
                errors: [
                  {
                    type: "NOT_FOUND",
                    message: "Could not resolve to a node with the global id",
                  },
                ],
              },
        members: () => membersPage([]),
      });

      await expect(
        adapter.getMilestoneIssues({
          id: "testowner/testrepo@PVTIF_sprint:aaaa1111",
          kind: "ITERATION",
        })
      ).rejects.toThrow("Could not resolve to a node with the global id");

      exists = true;
      expect(
        await adapter.getMilestoneIssues({
          id: "testowner/testrepo@PVTIF_sprint:aaaa1111",
          kind: "ITERATION",
        })
      ).toEqual({ issues: [], total: 0, hasMore: false });
    });

    it("refuses a Project with more items than it reads", async () => {
      route({
        field: () => fieldResponse,
        members: () =>
          membersPage([memberItem("I_1", "testowner/testrepo", "aaaa1111")], {
            hasNextPage: true,
            endCursor: "next",
          }),
      });

      await expect(
        adapter.getMilestoneIssues({
          id: "testowner/testrepo@PVTIF_sprint:aaaa1111",
          kind: "ITERATION",
        })
      ).rejects.toThrow("more than 10000 items");
      expect(countQueries("fieldValueByName")).toBe(100);
    });

    it("asks a server that predates issue fields without them", async () => {
      route({
        field: () => fieldResponse,
        members: () =>
          membersPage([memberItem("I_7", "testowner/testrepo", "aaaa1111")]),
        issues: (_variables, query) =>
          query.includes("issueFieldValues")
            ? {
                errors: [
                  {
                    message: "Field 'issueFieldValues' doesn't exist",
                    extensions: { code: "undefinedField" },
                  },
                ],
              }
            : {
                data: {
                  nodes: [issueNode(7, { issueFieldValues: undefined })],
                },
              },
      });

      const page = await adapter.getMilestoneIssues({
        id: "testowner/testrepo@PVTIF_sprint:aaaa1111",
        kind: "ITERATION",
      });

      expect(countQueries("nodes(ids")).toBe(2);
      expect(graphqlBodies().at(-1).query).not.toContain("enableDuplicate");
      expect(page.issues[0]).toMatchObject({
        key: "#7",
        priority: undefined,
        customFields: { _github_owner: "testowner", _github_repo: "testrepo" },
      });
    });

    it("answers empty for a malformed iteration ref", async () => {
      expect(
        await adapter.getMilestoneIssues({
          id: "testowner/testrepo#4",
          kind: "ITERATION",
        })
      ).toEqual({ issues: [], hasMore: false });
      expect(mockFetch).toHaveBeenCalledTimes(1); // authenticate only
    });
  });

  describe("upsertIssueComment", () => {
    const MARKER = "<!-- testplanit-results https://tp.example.com/p/1 -->";
    const BODY = `${MARKER}\n### Test results`;
    const COMMENTS =
      "https://api.github.com/repos/acme/app/issues/12/comments?per_page=100&page=1";

    const okJson = (payload: unknown) => ({
      ok: true,
      status: 200,
      json: () => Promise.resolve(payload),
    });
    const refused = (status: number) => ({
      ok: false,
      status,
      text: () => Promise.resolve("refused"),
      headers: { get: () => null },
    });
    const requests = () =>
      mockFetch.mock.calls
        .slice(1)
        .map((call) => `${call[1]?.method ?? "GET"} ${call[0]}`);

    beforeEach(async () => {
      vi.spyOn(adapter as any, "sleep").mockResolvedValue(undefined);
      mockFetch.mockResolvedValueOnce(okJson({ login: "testuser" }));
      await adapter.authenticate({ type: "api_key", apiKey: "ghp_test_token" });
    });

    afterEach(() => {
      vi.restoreAllMocks();
      mockFetch.mockReset();
    });

    it("adds a comment when none starts with the marker", async () => {
      mockFetch
        .mockResolvedValueOnce(
          okJson([{ id: 1, body: `A reply quoting ${MARKER}` }])
        )
        .mockResolvedValueOnce(okJson({ id: 77 }));

      const written = await adapter.upsertIssueComment(
        "acme/app#12",
        MARKER,
        BODY
      );

      expect(requests()).toEqual([
        `GET ${COMMENTS}`,
        "POST https://api.github.com/repos/acme/app/issues/12/comments",
      ]);
      expect(JSON.parse(mockFetch.mock.lastCall![1].body)).toEqual({
        body: BODY,
      });
      expect(written).toEqual({ id: "77", created: true, changed: true });
    });

    it("replaces the newest comment that starts with the marker", async () => {
      mockFetch
        .mockResolvedValueOnce(
          okJson([
            { id: 5, body: `${MARKER}\nold` },
            { id: 6, body: "unrelated" },
            { id: 9, body: `${MARKER}\nnewer` },
          ])
        )
        .mockResolvedValueOnce(okJson({ id: 9 }));

      const written = await adapter.upsertIssueComment(
        "acme/app#12",
        MARKER,
        BODY
      );

      expect(requests()[1]).toBe(
        "PATCH https://api.github.com/repos/acme/app/issues/comments/9"
      );
      expect(JSON.parse(mockFetch.mock.lastCall![1].body)).toEqual({
        body: BODY,
      });
      expect(written).toEqual({ id: "9", created: false, changed: true });
    });

    it("leaves a comment alone that already says the same", async () => {
      mockFetch.mockResolvedValueOnce(okJson([{ id: 9, body: BODY }]));

      const written = await adapter.upsertIssueComment(
        "acme/app#12",
        MARKER,
        BODY
      );

      expect(requests()).toEqual([`GET ${COMMENTS}`]);
      expect(written).toEqual({ id: "9", created: false, changed: false });
    });

    it("adds a comment when the existing one cannot be edited", async () => {
      mockFetch
        .mockResolvedValueOnce(okJson([{ id: 9, body: `${MARKER}\nold` }]))
        .mockResolvedValueOnce(refused(403))
        .mockResolvedValueOnce(okJson({ id: 78 }));

      const written = await adapter.upsertIssueComment(
        "acme/app#12",
        MARKER,
        BODY
      );

      expect(requests().map((request) => request.split(" ")[0])).toEqual([
        "GET",
        "PATCH",
        "POST",
      ]);
      expect(written).toEqual({ id: "78", created: true, changed: true });
    });

    it("writes nothing when the comments cannot be read", async () => {
      mockFetch.mockResolvedValueOnce(refused(404));

      await expect(
        adapter.upsertIssueComment("acme/app#12", MARKER, BODY)
      ).rejects.toThrow();
      expect(requests()).toEqual([`GET ${COMMENTS}`]);
    });
  });

  describe("create-form fields", () => {
    const okJson = (payload: unknown) => ({
      ok: true,
      status: 200,
      json: () => Promise.resolve(payload),
    });
    const notFound = () => ({
      ok: false,
      status: 404,
      text: () => Promise.resolve("Not Found"),
      headers: { get: () => null },
    });
    const lastRequestUrl = () =>
      String(mockFetch.mock.calls[mockFetch.mock.calls.length - 1][0]);

    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce(okJson({ login: "testuser" }));
      await adapter.authenticate({ type: "api_key", apiKey: "ghp_test_token" });
    });

    it("createIssue sends every assignee, the milestone number and the type", async () => {
      mockFetch.mockResolvedValueOnce(okJson(mockGitHubIssue));

      await adapter.createIssue({
        title: "Test Issue",
        description: "body",
        projectId: "testowner/testrepo",
        labels: ["bug"],
        assigneeId: "ignored-when-ids-given",
        assigneeIds: ["alice", "bob", "alice"],
        milestone: "7",
        issueType: "Bug",
      });

      const body = JSON.parse(mockFetch.mock.lastCall![1].body as string);
      expect(body).toEqual({
        title: "Test Issue",
        body: "body",
        labels: ["bug"],
        assignees: ["alice", "bob"],
        milestone: 7,
        type: "Bug",
      });
    });

    it("createIssue caps assignees at ten and drops a non-numeric milestone", async () => {
      mockFetch.mockResolvedValueOnce(okJson(mockGitHubIssue));

      await adapter.createIssue({
        title: "Test Issue",
        projectId: "testowner/testrepo",
        assigneeIds: Array.from({ length: 12 }, (_, i) => `user${i}`),
        milestone: "v1.2",
      });

      const body = JSON.parse(mockFetch.mock.lastCall![1].body as string);
      expect(body.assignees).toHaveLength(10);
      expect(body).not.toHaveProperty("milestone");
    });

    it("createIssue still sends a single assigneeId as before", async () => {
      mockFetch.mockResolvedValueOnce(okJson(mockGitHubIssue));

      await adapter.createIssue({
        title: "Test Issue",
        projectId: "testowner/testrepo",
        assigneeId: "alice",
      });

      const body = JSON.parse(mockFetch.mock.lastCall![1].body as string);
      expect(body.assignees).toEqual(["alice"]);
    });

    it("updateIssue maps assigneeIds and milestone", async () => {
      mockFetch.mockResolvedValueOnce(okJson(mockGitHubIssue));

      await adapter.updateIssue("42", {
        assigneeIds: ["alice", "bob"],
        milestone: "3",
      });

      const body = JSON.parse(mockFetch.mock.lastCall![1].body as string);
      expect(body).toEqual({ assignees: ["alice", "bob"], milestone: 3 });
    });

    it("getLabels resolves the repository and reads every page", async () => {
      const page1 = Array.from({ length: 100 }, (_, i) => ({
        name: `label-${i}`,
        color: "ededed",
      }));
      mockFetch
        .mockResolvedValueOnce(okJson(page1))
        .mockResolvedValueOnce(okJson([{ name: "last", color: "ff0000" }]));

      const labels = await adapter.getLabels("testowner/testrepo");

      expect(labels).toHaveLength(101);
      expect(labels[100]).toEqual({
        id: "last",
        name: "last",
        color: "ff0000",
      });
      expect(String(mockFetch.mock.calls[1][0])).toContain(
        "/repos/testowner/testrepo/labels?"
      );
      expect(lastRequestUrl()).toContain("page=2");
    });

    it("getMilestones keys by number, keeps the due date and asks for open ones", async () => {
      mockFetch.mockResolvedValueOnce(
        okJson([
          {
            number: 4,
            title: "v1.2",
            state: "open",
            due_on: "2026-11-17T00:00:00Z",
          },
          { number: 5, title: "Backlog", state: "open", due_on: null },
        ])
      );

      const milestones = await adapter.getMilestones("testowner/testrepo");

      expect(milestones).toEqual([
        {
          id: "4",
          title: "v1.2",
          state: "open",
          dueOn: "2026-11-17T00:00:00Z",
          externalId: "testowner/testrepo#4",
        },
        {
          id: "5",
          title: "Backlog",
          state: "open",
          dueOn: null,
          externalId: "testowner/testrepo#5",
        },
      ]);
      expect(lastRequestUrl()).toContain("/milestones?state=open");
    });

    it("getOrgIssueTypes returns an empty list when the owner has none", async () => {
      mockFetch
        .mockResolvedValueOnce(notFound())
        .mockResolvedValueOnce(notFound());

      await expect(
        adapter.getOrgIssueTypes("testowner/testrepo")
      ).resolves.toEqual([]);
      expect(lastRequestUrl()).toBe(
        "https://api.github.com/orgs/testowner/issue-types"
      );
    });

    it("getOrgIssueTypes reads the repository's types, whoever owns it", async () => {
      mockFetch.mockResolvedValueOnce(
        okJson([{ id: 1, name: "Bug", is_enabled: true, color: "red" }])
      );

      const types = await adapter.getOrgIssueTypes("testowner/testrepo");

      expect(lastRequestUrl()).toBe(
        "https://api.github.com/repos/testowner/testrepo/issue-types"
      );
      expect(types.map((type) => type.id)).toEqual(["Bug"]);
    });

    it("getOrgIssueTypes asks the organization when the repository endpoint is missing", async () => {
      mockFetch
        .mockResolvedValueOnce(notFound())
        .mockResolvedValueOnce(
          okJson([{ id: 1, name: "Task", is_enabled: true }])
        );

      const types = await adapter.getOrgIssueTypes("testowner/testrepo");

      expect(lastRequestUrl()).toBe(
        "https://api.github.com/orgs/testowner/issue-types"
      );
      expect(types.map((type) => type.id)).toEqual(["Task"]);
    });

    it("getOrgIssueTypes keeps only enabled types, keyed by name", async () => {
      mockFetch.mockResolvedValueOnce(
        okJson([
          { id: 1, name: "Bug", is_enabled: true, color: "red" },
          { id: 2, name: "Task", is_enabled: false, color: "blue" },
          { id: 3, name: "Feature", is_enabled: true, description: "New" },
        ])
      );

      const types = await adapter.getOrgIssueTypes("testowner/testrepo");

      expect(types.map((type) => type.id)).toEqual(["Bug", "Feature"]);
      expect(types[1]).toEqual({
        id: "Feature",
        name: "Feature",
        description: "New",
        color: null,
      });
    });

    it("searchUsers filters the repository's assignees by login and pages them", async () => {
      mockFetch.mockResolvedValueOnce(
        okJson([
          { login: "alice", avatar_url: "https://a/alice.png" },
          { login: "bob", avatar_url: "https://a/bob.png" },
          { login: "alicia", avatar_url: "https://a/alicia.png" },
        ])
      );

      const result = await adapter.searchUsers(
        "ali",
        "testowner/testrepo",
        1,
        1
      );

      expect(lastRequestUrl()).toContain(
        "/repos/testowner/testrepo/assignees?"
      );
      expect(result).toEqual({
        users: [
          {
            accountId: "alicia",
            displayName: "alicia",
            avatarUrls: { "48x48": "https://a/alicia.png" },
          },
        ],
        total: 2,
      });
    });

    it("getCreateIssueMetadata returns the lists together and empties one that fails", async () => {
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      mockFetch.mockImplementation(async (url: string) => {
        if (url.includes("/labels")) {
          return okJson([{ name: "bug", color: "d73a4a" }]);
        }
        if (url.includes("/milestones")) {
          return okJson([{ number: 1, title: "v1", state: "open" }]);
        }
        if (url.includes("/assignees")) {
          return {
            ok: false,
            status: 403,
            text: () => Promise.resolve("Forbidden"),
            headers: { get: () => null },
          };
        }
        if (url.includes("/issue-types")) {
          return notFound();
        }
        if (url.endsWith("/graphql")) {
          return okJson(issueFieldsResponse);
        }
        throw new Error(`unexpected ${url}`);
      });

      const metadata =
        await adapter.getCreateIssueMetadata("testowner/testrepo");

      expect(metadata.fields?.map((field) => field.name)).toEqual([
        "Priority",
        "Start date",
        "Story points",
        "Notes",
        "Components",
      ]);
      expect({ ...metadata, fields: undefined }).toEqual({
        fields: undefined,
        templates: [],
        blankIssuesEnabled: true,
        labels: [{ id: "bug", name: "bug", color: "d73a4a" }],
        milestones: [
          {
            id: "1",
            title: "v1",
            state: "open",
            dueOn: null,
            externalId: "testowner/testrepo#1",
          },
        ],
        assignees: [],
        issueTypes: [],
      });
      consoleError.mockRestore();
    });

    it("getCreateIssueMetadata offers no fields when they cannot be read", async () => {
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      mockFetch.mockImplementation(async (url: string) => {
        if (url.endsWith("/graphql")) {
          return okJson({
            data: { repository: null },
            errors: [{ type: "FORBIDDEN", message: "Resource not accessible" }],
          });
        }
        return okJson([]);
      });

      const metadata =
        await adapter.getCreateIssueMetadata("testowner/testrepo");

      expect(metadata.fields).toEqual([]);
      expect(consoleError).toHaveBeenCalledWith(
        "[GitHubAdapter] getIssueFields failed:",
        expect.objectContaining({ message: "Resource not accessible" })
      );
      consoleError.mockRestore();
    });
  });

  describe("GitHub App installation", () => {
    const okJson = (payload: unknown) => ({
      ok: true,
      status: 200,
      json: () => Promise.resolve(payload),
    });
    const installationAuth = (extra: Record<string, unknown> = {}) => ({
      type: "api_key" as const,
      apiKey: "ghs_first",
      installation: true,
      ...extra,
    });
    const authorization = (callIndex: number) =>
      (mockFetch.mock.calls[callIndex][1].headers as Record<string, string>)
        .Authorization;

    beforeEach(() => {
      (adapter as any).rateLimitDelay = 0;
    });

    it("validates an installation token against the installation, not a user", async () => {
      mockFetch.mockResolvedValueOnce(
        okJson({ total_count: 0, repositories: [] })
      );

      await adapter.authenticate(installationAuth());

      expect(mockFetch.mock.calls[0][0]).toBe(
        "https://api.github.com/installation/repositories?per_page=1"
      );
      expect(authorization(0)).toBe("token ghs_first");
    });

    it("refuses an installation token GitHub does not accept", async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 401,
        text: () => Promise.resolve("Bad credentials"),
        headers: { get: () => null },
      });
      (adapter as any).maxRetries = 0;

      await expect(adapter.authenticate(installationAuth())).rejects.toThrow(
        "Invalid GitHub App installation token"
      );
    });

    it("lists the repositories the installation was given, page by page", async () => {
      mockFetch.mockResolvedValueOnce(
        okJson({ total_count: 0, repositories: [] })
      );
      await adapter.authenticate(installationAuth());
      const fullPage = Array.from({ length: 100 }, (_, index) => ({
        name: `repo-${index}`,
        full_name: `acme/repo-${index}`,
      }));
      mockFetch
        .mockResolvedValueOnce(
          okJson({ total_count: 101, repositories: fullPage })
        )
        .mockResolvedValueOnce(
          okJson({
            total_count: 101,
            repositories: [{ name: "last", full_name: "acme/last" }],
          })
        );

      const projects = await adapter.getProjects();

      expect(projects).toHaveLength(101);
      expect(projects[100]).toEqual({
        id: "acme/last",
        key: "last",
        name: "acme/last",
      });
      expect(mockFetch.mock.calls[1][0]).toBe(
        "https://api.github.com/installation/repositories?per_page=100&page=1"
      );
      expect(mockFetch.mock.calls[2][0]).toContain("page=2");
    });

    it("finds a repository named without its owner among the installation's", async () => {
      const ownerless = new GitHubAdapter({ provider: "GITHUB" });
      (ownerless as any).rateLimitDelay = 0;
      mockFetch.mockResolvedValueOnce(
        okJson({ total_count: 0, repositories: [] })
      );
      await ownerless.authenticate(installationAuth());
      mockFetch
        .mockResolvedValueOnce(
          okJson({
            total_count: 1,
            repositories: [{ name: "tracker", full_name: "acme/tracker" }],
          })
        )
        .mockResolvedValueOnce(okJson([{ name: "bug", color: "d73a4a" }]));

      await ownerless.getLabels("tracker");

      expect(mockFetch.mock.calls[1][0]).toContain(
        "/installation/repositories?"
      );
      expect(mockFetch.mock.calls[2][0]).toContain(
        "/repos/acme/tracker/labels?"
      );
    });

    it("replaces the token shortly before it expires, once for requests made together", async () => {
      const renew = vi.fn().mockResolvedValue({
        apiKey: "ghs_second",
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      });
      mockFetch.mockResolvedValueOnce(
        okJson({ total_count: 0, repositories: [] })
      );
      await adapter.authenticate(
        installationAuth({
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
          renew,
        })
      );
      expect(renew).not.toHaveBeenCalled();

      // Four minutes left: inside the renewal margin.
      (adapter as any).authData.expiresAt = new Date(
        Date.now() + 4 * 60 * 1000
      );
      mockFetch.mockResolvedValue(okJson([]));

      await Promise.all([
        adapter.getLabels("testowner/testrepo"),
        adapter.getAssignableUsers("testowner/testrepo"),
      ]);

      expect(renew).toHaveBeenCalledTimes(1);
      expect(authorization(1)).toBe("token ghs_second");
      expect(authorization(2)).toBe("token ghs_second");

      await adapter.getLabels("testowner/testrepo");
      expect(renew).toHaveBeenCalledTimes(1);
    });

    it("keeps a token that has plenty of time left", async () => {
      const renew = vi.fn();
      mockFetch.mockResolvedValueOnce(
        okJson({ total_count: 0, repositories: [] })
      );
      await adapter.authenticate(
        installationAuth({
          expiresAt: new Date(Date.now() + 30 * 60 * 1000),
          renew,
        })
      );
      mockFetch.mockResolvedValueOnce(okJson([]));

      await adapter.getLabels("testowner/testrepo");

      expect(renew).not.toHaveBeenCalled();
      expect(authorization(1)).toBe("token ghs_first");
    });
  });

  describe("issue fields", () => {
    const okJson = (payload: unknown) => ({
      ok: true,
      status: 200,
      json: () => Promise.resolve(payload),
    });

    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce(okJson({ login: "testuser" }));
      await adapter.authenticate({ type: "api_key", apiKey: "ghp_test_token" });
    });

    it("lists the repository's fields in the shape the create form renders", async () => {
      mockFetch.mockResolvedValueOnce(okJson(issueFieldsResponse));

      const fields = await adapter.getIssueFields("testowner/testrepo");

      expect(fields).toEqual([
        {
          key: "101",
          name: "Priority",
          required: false,
          schema: { type: "option" },
          allowedValues: [
            { id: "Urgent", name: "Urgent" },
            { id: "High", name: "High" },
          ],
          pinnedTo: ["", "Bug", "Feature"],
        },
        {
          key: "102",
          name: "Start date",
          required: false,
          schema: { type: "date" },
          input: "date",
          pinnedTo: ["Feature"],
        },
        {
          key: "103",
          name: "Story points",
          required: false,
          schema: { type: "number" },
          pinnedTo: ["Bug"],
        },
        {
          key: "104",
          name: "Notes",
          required: false,
          schema: { type: "string" },
          pinnedTo: [],
        },
        {
          key: "105",
          name: "Components",
          required: false,
          schema: { type: "array" },
          input: "multiselect",
          allowedValues: [
            { id: "API", name: "API" },
            { id: "Web UI", name: "Web UI" },
          ],
          pinnedTo: [""],
        },
      ]);
    });

    it("asks GraphQL for the one repository", async () => {
      mockFetch.mockResolvedValueOnce(okJson(issueFieldsResponse));

      await adapter.getIssueFields("someorg/somerepo");

      const [url, init] = mockFetch.mock.lastCall!;
      expect(url).toBe("https://api.github.com/graphql");
      expect(init.method).toBe("POST");
      const body = JSON.parse(init.body as string);
      expect(body.variables).toEqual({ owner: "someorg", name: "somerepo" });
      expect(body.query).toContain("issueFields(first: 100)");
    });

    it("uses the GraphQL root of a GitHub Enterprise Server", async () => {
      const enterprise = new GitHubAdapter({
        repository: "testowner/testrepo",
        provider: "GITHUB",
        baseUrl: "https://ghes.example.com/api/v3/",
      });
      mockFetch.mockResolvedValueOnce(okJson({ login: "testuser" }));
      await enterprise.authenticate({
        type: "api_key",
        apiKey: "ghp_test_token",
      });
      mockFetch.mockResolvedValueOnce(okJson(issueFieldsResponse));

      await enterprise.getIssueFields("testowner/testrepo");

      expect(mockFetch.mock.lastCall![0]).toBe(
        "https://ghes.example.com/api/graphql"
      );
    });

    it("has no fields on a server that does not know issue fields", async () => {
      mockFetch.mockResolvedValueOnce(
        okJson({
          errors: [
            {
              message: "Field 'issueFields' doesn't exist on type 'Repository'",
              extensions: { code: "undefinedField" },
            },
          ],
        })
      );

      await expect(
        adapter.getIssueFields("testowner/testrepo")
      ).resolves.toEqual([]);
    });

    it("shows the fields pinned to issues without a type on every type when GitHub reports no pins per type", async () => {
      const repository = issueFieldsResponse.data.repository;
      mockFetch.mockResolvedValueOnce(
        okJson({
          data: {
            repository: {
              ...repository,
              issueTypes: {
                nodes: repository.issueTypes.nodes.map((type) => ({
                  ...type,
                  pinnedFields: [],
                })),
              },
            },
          },
        })
      );

      const fields = await adapter.getIssueFields("testowner/testrepo");

      expect(
        Object.fromEntries(fields.map((field) => [field.name, field.pinnedTo]))
      ).toEqual({
        Priority: ["", "Bug", "Feature"],
        "Start date": [],
        "Story points": [],
        Notes: [],
        Components: ["", "Bug", "Feature"],
      });
    });

    it("has no fields when the owner defines none", async () => {
      mockFetch.mockResolvedValueOnce(
        okJson({
          data: {
            repository: {
              issueFields: { nodes: [] },
              pinnedIssueFields: { nodes: [] },
              issueTypes: { nodes: [{ name: "Bug", pinnedFields: [] }] },
            },
          },
        })
      );

      await expect(
        adapter.getIssueFields("testowner/testrepo")
      ).resolves.toEqual([]);
    });

    it("reports why the repository's fields could not be read", async () => {
      mockFetch.mockResolvedValueOnce(
        okJson({
          data: { repository: null },
          errors: [{ type: "NOT_FOUND", message: "Could not resolve" }],
        })
      );

      await expect(
        adapter.getIssueFields("testowner/testrepo")
      ).rejects.toThrow("Could not resolve");
    });

    it("reads the repository's issue templates and forms in one request", async () => {
      mockFetch.mockResolvedValueOnce(
        okJson({
          data: {
            repository: {
              object: {
                entries: [
                  {
                    name: "bug_report.md",
                    object: {
                      text: '---\nname: Bug report\ntitle: "[Bug]: "\nlabels: bug\n---\n\nWhat happened?\n',
                    },
                  },
                  {
                    name: "config.yml",
                    object: { text: "blank_issues_enabled: false\n" },
                  },
                  { name: "images", object: {} },
                ],
              },
            },
            defaults: {
              object: {
                entries: [
                  { name: "ignored.md", object: { text: "From the owner" } },
                ],
              },
            },
          },
        })
      );

      const set = await adapter.getIssueTemplates("someorg/somerepo");

      expect(set.blankIssuesEnabled).toBe(false);
      expect(set.templates).toEqual([
        {
          id: "bug_report.md",
          name: "Bug report",
          description: undefined,
          title: "[Bug]: ",
          labels: ["bug"],
          assignees: [],
          issueType: undefined,
          body: "What happened?\n",
        },
      ]);
      const [url, init] = mockFetch.mock.lastCall!;
      expect(url).toBe("https://api.github.com/graphql");
      const body = JSON.parse(init.body as string);
      expect(body.variables).toEqual({ owner: "someorg", name: "somerepo" });
      expect(body.query).toContain('"HEAD:.github/ISSUE_TEMPLATE"');
    });

    it("uses the templates of the owner's .github repository when the repository has none", async () => {
      mockFetch.mockResolvedValueOnce(
        okJson({
          data: {
            repository: { object: null },
            defaults: {
              object: {
                entries: [
                  { name: "task.md", object: { text: "Describe the task\n" } },
                ],
              },
            },
          },
        })
      );

      const set = await adapter.getIssueTemplates("testowner/testrepo");

      expect(set.templates.map((template) => template.id)).toEqual(["task.md"]);
    });

    it("has no templates when neither the repository nor its owner defines any", async () => {
      mockFetch.mockResolvedValueOnce(
        okJson({
          data: { repository: { object: null }, defaults: null },
          errors: [{ type: "NOT_FOUND", path: ["defaults"] }],
        })
      );

      await expect(
        adapter.getIssueTemplates("testowner/testrepo")
      ).resolves.toEqual({ templates: [], blankIssuesEnabled: true });
    });

    it("createIssue sends a value for each field that has one", async () => {
      mockFetch.mockResolvedValueOnce(okJson(mockGitHubIssue));

      await adapter.createIssue({
        title: "Test Issue",
        projectId: "testowner/testrepo",
        customFields: {
          "101": "High",
          "102": "2026-12-01",
          "103": 0,
          "104": "",
          "105": ["API", "Web UI"],
          "106": [],
          "107": null,
          reporter: { accountId: "abc" },
        },
      });

      const body = JSON.parse(mockFetch.mock.lastCall![1].body as string);
      expect(body.issue_field_values).toEqual([
        { field_id: 101, value: "High" },
        { field_id: 102, value: "2026-12-01" },
        { field_id: 103, value: 0 },
        { field_id: 105, value: ["API", "Web UI"] },
      ]);
    });

    it("createIssue sends no field values when none were entered", async () => {
      mockFetch.mockResolvedValueOnce(okJson(mockGitHubIssue));

      await adapter.createIssue({
        title: "Test Issue",
        projectId: "testowner/testrepo",
        customFields: { reporter: { accountId: "abc" } },
      });

      const body = JSON.parse(mockFetch.mock.lastCall![1].body as string);
      expect(body).not.toHaveProperty("issue_field_values");
    });

    it("reads an issue's field values by name and its priority", async () => {
      mockFetch.mockResolvedValueOnce(
        okJson({
          ...mockGitHubIssue,
          issue_field_values: [
            {
              issue_field_id: 101,
              issue_field_name: "Priority",
              data_type: "single_select",
              value: 88494873,
              single_select_option: { id: 88494873, name: "High" },
            },
            {
              issue_field_id: 102,
              issue_field_name: "Start date",
              data_type: "date",
              value: "2026-12-01",
            },
            {
              issue_field_id: 103,
              issue_field_name: "Story points",
              data_type: "number",
              value: 3.5,
            },
            {
              issue_field_id: 105,
              issue_field_name: "Components",
              data_type: "multi_select",
              value: "API,Web UI",
              multi_select_options: [
                { id: 1, name: "API" },
                { id: 2, name: "Web UI" },
              ],
            },
          ],
        })
      );

      const issue = await adapter.getIssue("42");

      expect(issue.priority).toBe("High");
      expect(issue.customFields).toEqual({
        Priority: "High",
        "Start date": "2026-12-01",
        "Story points": 3.5,
        Components: ["API", "Web UI"],
        _github_owner: "testowner",
        _github_repo: "testrepo",
      });
    });

    it("leaves priority unset when the issue has no Priority field value", async () => {
      mockFetch.mockResolvedValueOnce(
        okJson({
          ...mockGitHubIssue,
          issue_field_values: [
            {
              issue_field_id: 104,
              issue_field_name: "Priority",
              data_type: "text",
              value: "soon",
            },
          ],
        })
      );

      const issue = await adapter.getIssue("42");

      expect(issue.priority).toBeUndefined();
      expect(issue.customFields?.Priority).toBe("soon");
    });
  });
});
