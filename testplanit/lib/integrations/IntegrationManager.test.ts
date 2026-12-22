import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AzureDevOpsAdapter } from "./adapters/AzureDevOpsAdapter";
import { GitHubAdapter } from "./adapters/GitHubAdapter";
import { JiraAdapter } from "./adapters/JiraAdapter";
import { RefreshTokenRevokedError } from "./errors";
import { IntegrationManager } from "./IntegrationManager";

// Mock rawDb
vi.mock("@/lib/rawDb", () => ({
  rawDb: {
    integration: {
      findUnique: vi.fn(),
    },
    userIntegrationAuth: {
      findUnique: vi.fn(),
    },
  },
}));

// Mock Valkey so the single-flight refresh lock is deterministic: `set`
// resolves "OK" (lock acquired) unless a test overrides it.
vi.mock("@/lib/valkey", () => ({
  default: {
    set: vi.fn(),
    del: vi.fn(),
    publish: vi.fn(),
  },
  createSubscriberClient: vi.fn(() => null),
}));

// Mock encryption
// Identity crypto: fixtures store credential values verbatim, so the tests
// exercise adapter wiring rather than the cipher. `isEncrypted` reports true
// for the same reason — cleartext and undecryptable handling is covered
// against the real implementation in credentials.test.ts.
vi.mock("@/utils/encryption", () => ({
  EncryptionService: {
    decrypt: vi.fn((encrypted: string) => encrypted),
  },
  getMasterKey: vi.fn(() => "test-master-key"),
  decrypt: vi.fn(async (encrypted: string) => encrypted),
  isEncrypted: vi.fn(() => true),
}));

// Mock AuthenticationService so token persistence during refresh is observable
// without touching the database.
vi.mock("./AuthenticationService", () => ({
  AuthenticationService: {
    storeUserAuth: vi.fn(),
    markNeedsReauth: vi.fn(),
  },
}));

// The installation-token exchange is covered in githubApp.test.ts.
vi.mock("./githubApp", () => ({
  mintGitHubInstallationToken: vi.fn(),
}));

// Get the mocked rawDb
import { rawDb } from "@/lib/rawDb";
import valkeyConnection from "@/lib/valkey";
import { EncryptionService, decrypt, isEncrypted } from "@/utils/encryption";
import { AuthenticationService } from "./AuthenticationService";
import { mintGitHubInstallationToken } from "./githubApp";

const mockDb = rawDb as unknown as {
  integration: {
    findUnique: ReturnType<typeof vi.fn>;
  };
  userIntegrationAuth: {
    findUnique: ReturnType<typeof vi.fn>;
  };
};

/** Builds of an adapter: the row load, not the credential read after it. */
const rowLoads = () =>
  mockDb.integration.findUnique.mock.calls.filter(
    (call) => (call[0] as { include?: unknown } | undefined)?.include
  ).length;

describe("IntegrationManager", () => {
  let manager: IntegrationManager;

  beforeEach(() => {
    vi.clearAllMocks();
    // Lock acquired, no concurrent refresh persisted — the common case.
    vi.mocked(valkeyConnection!.set).mockResolvedValue("OK");
    vi.mocked(valkeyConnection!.del).mockResolvedValue(1);
    vi.mocked(valkeyConnection!.publish).mockResolvedValue(0);
    mockDb.userIntegrationAuth.findUnique.mockResolvedValue(null);
    // clearAllMocks resets calls but not implementations, so re-assert the
    // identity crypto defaults for tests that override them.
    vi.mocked(decrypt).mockImplementation(async (v: string) => v);
    vi.mocked(isEncrypted).mockReturnValue(true);
    // Get fresh instance and clear any cached state
    manager = IntegrationManager.getInstance();
    manager.clearAllAdapters();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("getInstance", () => {
    it("should return singleton instance", () => {
      const instance1 = IntegrationManager.getInstance();
      const instance2 = IntegrationManager.getInstance();

      expect(instance1).toBe(instance2);
    });
  });

  describe("getRegisteredTypes", () => {
    it("should return all registered adapter types", () => {
      const types = manager.getRegisteredTypes();

      expect(types).toContain("JIRA");
      expect(types).toContain("GITHUB");
      expect(types).toContain("AZURE_DEVOPS");
      expect(types).toContain("SIMPLE_URL");
      expect(types).toContain("GITLAB");
      expect(types).toContain("GITEA");
      expect(types).toContain("REDMINE");
      expect(types).toContain("MANTISBT");
      expect(types).toContain("CLICKUP");
      expect(types).toContain("OPENPROJECT");
      expect(types).toHaveLength(10);
    });
  });

  describe("isTypeRegistered", () => {
    it("should return true for registered types", () => {
      expect(manager.isTypeRegistered("JIRA")).toBe(true);
      expect(manager.isTypeRegistered("GITHUB")).toBe(true);
      expect(manager.isTypeRegistered("AZURE_DEVOPS")).toBe(true);
      expect(manager.isTypeRegistered("SIMPLE_URL")).toBe(true);
      expect(manager.isTypeRegistered("CLICKUP")).toBe(true);
    });

    it("should return false for unregistered types", () => {
      expect(manager.isTypeRegistered("UNKNOWN" as any)).toBe(false);
    });
  });

  describe("registerAdapter", () => {
    it("should register a new adapter type", () => {
      class MockAdapter extends JiraAdapter {}

      // Register with a type that doesn't exist
      manager.registerAdapter("JIRA", MockAdapter);

      expect(manager.isTypeRegistered("JIRA")).toBe(true);
    });
  });

  describe("buildAdapterConfig (OAuth)", () => {
    it("decrypts per-integration OAuth client credentials and computes the redirect URI", async () => {
      vi.stubEnv("NEXTAUTH_URL", "https://app.example.com");
      vi.mocked(decrypt).mockResolvedValue(
        JSON.stringify({ clientId: "gh-client", clientSecret: "gh-secret" })
      );

      const integration = {
        id: 1,
        name: "GitHub OAuth",
        provider: "GITHUB",
        authType: "OAUTH2",
        credentials: { encrypted: "ignored-by-mock" },
        settings: { baseUrl: "https://api.github.com" },
      };

      const config = await (manager as any).buildAdapterConfig(integration);

      expect(config.clientId).toBe("gh-client");
      expect(config.clientSecret).toBe("gh-secret");
      expect(config.redirectUri).toBe(
        "https://app.example.com/api/integrations/oauth/github/callback"
      );

      vi.unstubAllEnvs();
    });

    it("does not add OAuth fields for non-OAuth integrations", async () => {
      const integration = {
        id: 2,
        name: "GitHub PAT",
        provider: "GITHUB",
        authType: "PERSONAL_ACCESS_TOKEN",
        credentials: { encrypted: "x" },
        settings: {},
      };

      const config = await (manager as any).buildAdapterConfig(integration);

      expect(config.clientId).toBeUndefined();
      expect(config.clientSecret).toBeUndefined();
      expect(config.redirectUri).toBeUndefined();
    });
  });

  describe("getAdapter OAuth token refresh", () => {
    it("refreshes an expired OAuth token and persists the new one", async () => {
      vi.stubEnv("NEXTAUTH_URL", "https://app.example.com");
      vi.mocked(EncryptionService.decrypt).mockImplementation(
        (value: string) => value
      );

      const integration = {
        id: 50,
        name: "GitLab OAuth",
        provider: "GITLAB",
        status: "ACTIVE",
        authType: "OAUTH2",
        credentials: {
          encrypted: JSON.stringify({
            clientId: "gl-client",
            clientSecret: "gl-secret",
          }),
        },
        settings: { instanceUrl: "https://gitlab.com" },
        userIntegrationAuths: [
          {
            isActive: true,
            accessToken: "old-access",
            refreshToken: "the-refresh-token",
            tokenExpiresAt: new Date(Date.now() - 1000),
            updatedAt: new Date(),
          },
        ],
      };
      mockDb.integration.findUnique.mockResolvedValue(integration);

      const mockFetch = vi
        .fn()
        // 1) refresh token exchange
        .mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              access_token: "fresh-access",
              refresh_token: "fresh-refresh",
              expires_in: 7200,
            }),
        })
        // 2) token validation (/api/v4/user)
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ id: 1, username: "u" }),
        });
      global.fetch = mockFetch;

      await manager.getAdapter("50", undefined, "user-1");

      // Refresh was attempted against the GitLab token endpoint
      expect(mockFetch.mock.calls[0][0]).toBe("https://gitlab.com/oauth/token");
      expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toMatchObject({
        grant_type: "refresh_token",
        refresh_token: "the-refresh-token",
      });
      // The refreshed token was persisted for the requesting user
      expect(AuthenticationService.storeUserAuth).toHaveBeenCalledWith(
        "user-1",
        50,
        expect.objectContaining({
          accessToken: "fresh-access",
          refreshToken: "fresh-refresh",
        })
      );

      vi.unstubAllEnvs();
    });

    it("does not refresh a still-valid OAuth token", async () => {
      vi.stubEnv("NEXTAUTH_URL", "https://app.example.com");
      vi.mocked(EncryptionService.decrypt).mockImplementation(
        (value: string) => value
      );

      const integration = {
        id: 51,
        name: "GitLab OAuth",
        provider: "GITLAB",
        status: "ACTIVE",
        authType: "OAUTH2",
        credentials: {
          encrypted: JSON.stringify({
            clientId: "gl-client",
            clientSecret: "gl-secret",
          }),
        },
        settings: { instanceUrl: "https://gitlab.com" },
        userIntegrationAuths: [
          {
            isActive: true,
            accessToken: "valid-access",
            refreshToken: "the-refresh-token",
            tokenExpiresAt: new Date(Date.now() + 3600_000),
            updatedAt: new Date(),
          },
        ],
      };
      mockDb.integration.findUnique.mockResolvedValue(integration);

      // Only the validation request should fire — no refresh exchange.
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ id: 1, username: "u" }),
      });

      await manager.getAdapter("51", undefined, "user-1");

      expect(AuthenticationService.storeUserAuth).not.toHaveBeenCalled();

      vi.unstubAllEnvs();
    });

    it("refreshes a borrowed (no caller userId) token on the token owner's behalf", async () => {
      // Read paths (issue hover/details) borrow a token via getAdapter without
      // passing a userId. Such a read must still refresh an expired token —
      // using the owner recorded on the auth row — otherwise reads start failing
      // one hour after the admin connects.
      vi.stubEnv("NEXTAUTH_URL", "https://app.example.com");
      vi.mocked(EncryptionService.decrypt).mockImplementation(
        (value: string) => value
      );

      const integration = {
        id: 60,
        name: "GitLab OAuth",
        provider: "GITLAB",
        status: "ACTIVE",
        authType: "OAUTH2",
        credentials: {
          encrypted: JSON.stringify({
            clientId: "gl-client",
            clientSecret: "gl-secret",
          }),
        },
        settings: { instanceUrl: "https://gitlab.com" },
        userIntegrationAuths: [
          {
            userId: "owner-9",
            isActive: true,
            accessToken: "old-access",
            refreshToken: "the-refresh-token",
            tokenExpiresAt: new Date(Date.now() - 1000),
            updatedAt: new Date(),
          },
        ],
      };
      mockDb.integration.findUnique.mockResolvedValue(integration);

      const mockFetch = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              access_token: "fresh-access",
              refresh_token: "fresh-refresh",
              expires_in: 7200,
            }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ id: 1, username: "u" }),
        });
      global.fetch = mockFetch;

      // Borrowed read: NO userId argument.
      await manager.getAdapter("60");

      // The refresh fired even without a caller userId…
      expect(mockFetch.mock.calls[0][0]).toBe("https://gitlab.com/oauth/token");
      // …and the new token was persisted for the token's OWNER, not skipped.
      expect(AuthenticationService.storeUserAuth).toHaveBeenCalledWith(
        "owner-9",
        60,
        expect.objectContaining({
          accessToken: "fresh-access",
          refreshToken: "fresh-refresh",
        })
      );

      vi.unstubAllEnvs();
    });

    it("refreshes a token that is inside the expiry margin but not yet expired", async () => {
      // A token with 2 minutes left would lapse mid-request (or mid-sync);
      // the 5-minute margin refreshes it proactively.
      vi.stubEnv("NEXTAUTH_URL", "https://app.example.com");
      vi.mocked(EncryptionService.decrypt).mockImplementation(
        (value: string) => value
      );

      const integration = {
        id: 62,
        name: "GitLab OAuth",
        provider: "GITLAB",
        status: "ACTIVE",
        authType: "OAUTH2",
        credentials: {
          encrypted: JSON.stringify({
            clientId: "gl-client",
            clientSecret: "gl-secret",
          }),
        },
        settings: { instanceUrl: "https://gitlab.com" },
        userIntegrationAuths: [
          {
            userId: "owner-9",
            isActive: true,
            accessToken: "nearly-dead-access",
            refreshToken: "the-refresh-token",
            tokenExpiresAt: new Date(Date.now() + 2 * 60 * 1000),
            updatedAt: new Date(),
          },
        ],
      };
      mockDb.integration.findUnique.mockResolvedValue(integration);

      const mockFetch = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              access_token: "fresh-access",
              refresh_token: "fresh-refresh",
              expires_in: 7200,
            }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ id: 1, username: "u" }),
        });
      global.fetch = mockFetch;

      await manager.getAdapter("62");

      expect(mockFetch.mock.calls[0][0]).toBe("https://gitlab.com/oauth/token");
      expect(AuthenticationService.storeUserAuth).toHaveBeenCalled();

      vi.unstubAllEnvs();
    });

    describe("dead refresh tokens", () => {
      const DEAD =
        '{"error":"unauthorized_client","error_description":"refresh_token is invalid"}';
      const expired = () => new Date(Date.now() - 1000);
      const authRow = (id: string, userId: string, extra = {}) => ({
        id,
        userId,
        isActive: true,
        needsReauthAt: null as Date | null,
        accessToken: `${id}-access`,
        refreshToken: `${id}-refresh`,
        tokenExpiresAt: expired(),
        updatedAt: new Date(),
        ...extra,
      });

      /**
       * A Jira OAuth integration whose auth rows are served the way the real
       * query would: newest first, honouring the userId / needsReauthAt /
       * notIn filters getAdapter sends.
       */
      const serveJira = (id: number, rows: ReturnType<typeof authRow>[]) => {
        const integration = {
          id,
          name: "Jira OAuth",
          provider: "JIRA",
          status: "ACTIVE",
          authType: "OAUTH2",
          credentials: {
            encrypted: JSON.stringify({
              clientId: "jira-client",
              clientSecret: "jira-secret",
            }),
          },
          settings: {},
        };
        mockDb.integration.findUnique.mockImplementation(async (args: any) => {
          const where = args?.include?.userIntegrationAuths?.where;
          if (!where) return integration;
          const excluded: string[] = where.id?.notIn ?? [];
          const matching = rows.filter(
            (row) =>
              !excluded.includes(row.id) &&
              (where.userId === undefined || row.userId === where.userId) &&
              (!("needsReauthAt" in where) || row.needsReauthAt === null)
          );
          return { ...integration, userIntegrationAuths: matching.slice(0, 1) };
        });
      };

      const tokenResponse = (status: number, body: string) => ({
        ok: status < 400,
        status,
        text: () => Promise.resolve(body),
        json: () => Promise.resolve(JSON.parse(body)),
      });
      const resources = {
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve([
            { id: "cloud-1", url: "https://x.atlassian.net", name: "x" },
          ]),
      };

      beforeEach(() => {
        vi.stubEnv("NEXTAUTH_URL", "https://app.example.com");
        vi.mocked(EncryptionService.decrypt).mockImplementation(
          (value: string) => value
        );
      });
      afterEach(() => {
        vi.unstubAllEnvs();
        mockDb.integration.findUnique.mockReset();
      });

      it("flags the row when Atlassian answers unauthorized_client / refresh_token is invalid", async () => {
        serveJira(70, [authRow("david", "david-id")]);
        global.fetch = vi.fn().mockResolvedValueOnce(tokenResponse(403, DEAD));

        await expect(manager.getAdapter("70")).rejects.toBeInstanceOf(
          RefreshTokenRevokedError
        );

        expect(AuthenticationService.markNeedsReauth).toHaveBeenCalledWith(
          "david-id",
          70
        );
        expect(AuthenticationService.storeUserAuth).not.toHaveBeenCalled();
      });

      it.each([
        [
          "a 503 from the token endpoint",
          () => tokenResponse(503, "upstream connect error"),
        ],
        [
          "a timeout",
          () => {
            throw Object.assign(new Error("fetch failed"), {
              cause: { code: "ETIMEDOUT" },
            });
          },
        ],
      ])("does not flag the row on %s", async (_name, refreshResult) => {
        serveJira(71, [authRow("david", "david-id")]);
        global.fetch = vi
          .fn()
          .mockImplementationOnce(async () => refreshResult())
          // authenticate() proceeds with the stale access token
          .mockResolvedValueOnce(resources);

        await manager.getAdapter("71");

        expect(AuthenticationService.markNeedsReauth).not.toHaveBeenCalled();
      });

      it("a borrowed read falls back to the next newest row when the newest is dead", async () => {
        serveJira(72, [authRow("david", "david-id"), authRow("dan", "dan-id")]);
        const mockFetch = vi
          .fn()
          .mockResolvedValueOnce(tokenResponse(403, DEAD))
          .mockResolvedValueOnce(
            tokenResponse(
              200,
              '{"access_token":"dan-fresh","refresh_token":"dan-rotated","expires_in":3600}'
            )
          )
          .mockResolvedValueOnce(resources);
        global.fetch = mockFetch;

        const adapter = await manager.getAdapter("72");

        expect(adapter).toBeInstanceOf(JiraAdapter);
        expect(AuthenticationService.markNeedsReauth).toHaveBeenCalledWith(
          "david-id",
          72
        );
        expect(AuthenticationService.storeUserAuth).toHaveBeenCalledWith(
          "dan-id",
          72,
          expect.objectContaining({ accessToken: "dan-fresh" })
        );
        expect(JSON.parse(mockFetch.mock.calls[1][1].body).refresh_token).toBe(
          "dan-refresh"
        );
      });

      it("a borrowed read skips a row already flagged for re-authorization", async () => {
        serveJira(73, [
          authRow("david", "david-id", { needsReauthAt: new Date() }),
          authRow("dan", "dan-id", {
            tokenExpiresAt: new Date(Date.now() + 3600_000),
          }),
        ]);
        const mockFetch = vi.fn().mockResolvedValueOnce(resources);
        global.fetch = mockFetch;

        await manager.getAdapter("73");

        // No token exchange at all: David's row was never touched.
        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(mockFetch.mock.calls[0][1].headers.Authorization).toBe(
          "Bearer dan-access"
        );
      });

      it("a caller on their own dead row is told to reconnect, never handed another user's token", async () => {
        serveJira(74, [authRow("david", "david-id"), authRow("dan", "dan-id")]);
        const mockFetch = vi
          .fn()
          .mockResolvedValueOnce(tokenResponse(403, DEAD));
        global.fetch = mockFetch;

        await expect(
          manager.getAdapter("74", undefined, "david-id")
        ).rejects.toBeInstanceOf(RefreshTokenRevokedError);
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });

      it("does not re-try a refresh token already flagged dead", async () => {
        serveJira(75, [
          authRow("david", "david-id", { needsReauthAt: new Date() }),
        ]);
        const mockFetch = vi.fn();
        global.fetch = mockFetch;

        await expect(
          manager.getAdapter("75", undefined, "david-id")
        ).rejects.toBeInstanceOf(RefreshTokenRevokedError);
        expect(mockFetch).not.toHaveBeenCalled();
      });

      it("skipAuthentication builds the authorize URL without touching a dead stored token", async () => {
        serveJira(76, [authRow("david", "david-id")]);
        const mockFetch = vi.fn();
        global.fetch = mockFetch;
        vi.mocked(EncryptionService.decrypt).mockClear();

        const adapter = await manager.getAdapter("76", undefined, undefined, {
          allowInactive: true,
          skipAuthentication: true,
        });

        expect(adapter!.getAuthorizationUrl!("state-1")).toContain(
          "https://auth.atlassian.com/authorize?"
        );
        expect(mockFetch).not.toHaveBeenCalled();
        expect(EncryptionService.decrypt).not.toHaveBeenCalled();
        expect(valkeyConnection!.set).not.toHaveBeenCalled();
      });

      it("flags a GitLab row on a standard invalid_grant", async () => {
        const integration = {
          id: 63,
          name: "GitLab OAuth",
          provider: "GITLAB",
          status: "ACTIVE",
          authType: "OAUTH2",
          credentials: {
            encrypted: JSON.stringify({
              clientId: "gl-client",
              clientSecret: "gl-secret",
            }),
          },
          settings: { instanceUrl: "https://gitlab.com" },
        };
        mockDb.integration.findUnique.mockImplementation(async (args: any) => ({
          ...integration,
          userIntegrationAuths: args?.include?.userIntegrationAuths?.where?.id
            ? []
            : [authRow("owner", "owner-9")],
        }));
        global.fetch = vi
          .fn()
          .mockResolvedValueOnce(
            tokenResponse(
              400,
              '{"error":"invalid_grant","error_description":"revoked"}'
            )
          );

        await expect(manager.getAdapter("63")).rejects.toBeInstanceOf(
          RefreshTokenRevokedError
        );
        expect(AuthenticationService.markNeedsReauth).toHaveBeenCalledWith(
          "owner-9",
          63
        );
      });
    });

    it("does not refresh when the row was already refreshed by another process", async () => {
      // Double-checked locking: between the initial row read and the lock
      // grant, another process may have persisted rotated tokens. Burning the
      // old (single-use) refresh token anyway would revoke the token family.
      vi.stubEnv("NEXTAUTH_URL", "https://app.example.com");
      vi.mocked(EncryptionService.decrypt).mockImplementation(
        (value: string) => value
      );

      const integration = {
        id: 64,
        name: "GitLab OAuth",
        provider: "GITLAB",
        status: "ACTIVE",
        authType: "OAUTH2",
        credentials: {
          encrypted: JSON.stringify({
            clientId: "gl-client",
            clientSecret: "gl-secret",
          }),
        },
        settings: { instanceUrl: "https://gitlab.com" },
        userIntegrationAuths: [
          {
            id: "auth-row-64",
            userId: "owner-9",
            isActive: true,
            accessToken: "old-access",
            refreshToken: "old-refresh-token",
            tokenExpiresAt: new Date(Date.now() - 1000),
            updatedAt: new Date(),
          },
        ],
      };
      mockDb.integration.findUnique.mockResolvedValue(integration);
      mockDb.userIntegrationAuth.findUnique.mockResolvedValue({
        id: "auth-row-64",
        userId: "owner-9",
        isActive: true,
        accessToken: "winner-access",
        refreshToken: "winner-refresh",
        tokenExpiresAt: new Date(Date.now() + 2 * 3600_000),
      });

      // Only the validation request should fire — no token exchange.
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ id: 1, username: "u" }),
      });
      global.fetch = mockFetch;

      await manager.getAdapter("64");

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch.mock.calls[0][0]).toBe("https://gitlab.com/api/v4/user");
      expect(AuthenticationService.storeUserAuth).not.toHaveBeenCalled();

      vi.unstubAllEnvs();
    });

    it("waits for the lock holder and reuses its persisted tokens", async () => {
      // Lock lost = another process is mid-refresh. The loser polls the auth
      // row for the winner's rotated tokens instead of refreshing itself.
      vi.stubEnv("NEXTAUTH_URL", "https://app.example.com");
      vi.mocked(EncryptionService.decrypt).mockImplementation(
        (value: string) => value
      );
      vi.mocked(valkeyConnection!.set).mockResolvedValue(null as any);

      const integration = {
        id: 65,
        name: "GitLab OAuth",
        provider: "GITLAB",
        status: "ACTIVE",
        authType: "OAUTH2",
        credentials: {
          encrypted: JSON.stringify({
            clientId: "gl-client",
            clientSecret: "gl-secret",
          }),
        },
        settings: { instanceUrl: "https://gitlab.com" },
        userIntegrationAuths: [
          {
            id: "auth-row-65",
            userId: "owner-9",
            isActive: true,
            accessToken: "old-access",
            refreshToken: "old-refresh-token",
            tokenExpiresAt: new Date(Date.now() - 1000),
            updatedAt: new Date(),
          },
        ],
      };
      mockDb.integration.findUnique.mockResolvedValue(integration);
      mockDb.userIntegrationAuth.findUnique.mockResolvedValue({
        id: "auth-row-65",
        userId: "owner-9",
        isActive: true,
        accessToken: "winner-access",
        refreshToken: "winner-refresh",
        tokenExpiresAt: new Date(Date.now() + 2 * 3600_000),
      });

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ id: 1, username: "u" }),
      });
      global.fetch = mockFetch;

      vi.useFakeTimers();
      try {
        const adapterPromise = manager.getAdapter("65");
        await vi.advanceTimersByTimeAsync(1000);
        await adapterPromise;
      } finally {
        vi.useRealTimers();
      }

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch.mock.calls[0][0]).toBe("https://gitlab.com/api/v4/user");
      expect(AuthenticationService.storeUserAuth).not.toHaveBeenCalled();

      vi.unstubAllEnvs();
    });

    it("evicts a cached OAuth adapter once its access token expires", async () => {
      // A cached OAuth adapter holds a 1-hour token. Once it lapses, the next
      // getAdapter must rebuild (and refresh) rather than serve the stale token.
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      vi.stubEnv("NEXTAUTH_URL", "https://app.example.com");
      vi.mocked(EncryptionService.decrypt).mockImplementation(
        (value: string) => value
      );

      const integration = {
        id: 61,
        name: "GitLab OAuth",
        provider: "GITLAB",
        status: "ACTIVE",
        authType: "OAUTH2",
        credentials: {
          encrypted: JSON.stringify({
            clientId: "gl-client",
            clientSecret: "gl-secret",
          }),
        },
        settings: { instanceUrl: "https://gitlab.com" },
        userIntegrationAuths: [
          {
            userId: "owner-x",
            isActive: true,
            accessToken: "access",
            refreshToken: "refresh",
            tokenExpiresAt: new Date(Date.now() + 3600_000),
            updatedAt: new Date(),
          },
        ],
      };
      mockDb.integration.findUnique.mockResolvedValue(integration);

      // Token endpoint returns fresh tokens; everything else is the validation
      // call. Keyed off the URL so both the first build and the post-expiry
      // rebuild (which refreshes) are satisfied.
      global.fetch = vi.fn().mockImplementation((url: string) =>
        String(url).includes("oauth/token")
          ? Promise.resolve({
              ok: true,
              json: () =>
                Promise.resolve({
                  access_token: "fresh-access",
                  refresh_token: "fresh-refresh",
                  expires_in: 3600,
                }),
            })
          : Promise.resolve({
              ok: true,
              json: () => Promise.resolve({ id: 1, username: "u" }),
            })
      );

      const first = await manager.getAdapter("61");
      const stillCached = await manager.getAdapter("61");
      expect(stillCached).toBe(first); // cache hit while token valid
      expect(rowLoads()).toBe(1);

      // An hour passes — the cached adapter's token is now expired.
      vi.advanceTimersByTime(3600_000 + 1000);

      const afterExpiry = await manager.getAdapter("61");
      expect(afterExpiry).not.toBe(first); // evicted + rebuilt
      expect(rowLoads()).toBe(2);

      vi.unstubAllEnvs();
      vi.useRealTimers();
    });
  });

  describe("getAdapter", () => {
    it("should throw error when integration not found", async () => {
      mockDb.integration.findUnique.mockResolvedValue(null);

      await expect(manager.getAdapter("999")).rejects.toThrow(
        "Integration not found: 999"
      );
    });

    it("should throw error when integration is not active", async () => {
      mockDb.integration.findUnique.mockResolvedValue({
        id: 1,
        provider: "JIRA",
        status: "INACTIVE",
        userIntegrationAuths: [],
      });

      await expect(manager.getAdapter("1")).rejects.toThrow(
        "Integration is not active: 1"
      );
    });

    it("builds an adapter for an inactive integration when allowInactive is set (OAuth authorization flow)", async () => {
      // OAuth integrations are inactive until authorized; the authorize and
      // callback routes must still be able to build the adapter to run the
      // handshake. Without allowInactive this would throw and deadlock setup.
      mockDb.integration.findUnique.mockResolvedValue({
        id: 2,
        name: "Jira OAuth",
        provider: "JIRA",
        status: "INACTIVE",
        authType: "OAUTH2",
        credentials: { clientId: "abc", clientSecret: "shh" },
        settings: { baseUrl: "https://test.atlassian.net" },
        userIntegrationAuths: [],
      });

      const adapter = await manager.getAdapter("2", undefined, undefined, {
        allowInactive: true,
      });

      expect(adapter).toBeTruthy();
    });

    it("does NOT cache adapters built with allowInactive (avoids poisoning a pod with an unauthenticated, cloud-id-less adapter)", async () => {
      mockDb.integration.findUnique.mockResolvedValue({
        id: 2,
        name: "Jira OAuth",
        provider: "JIRA",
        status: "INACTIVE",
        authType: "OAUTH2",
        credentials: { clientId: "abc", clientSecret: "shh" },
        settings: { baseUrl: "https://test.atlassian.net" },
        userIntegrationAuths: [],
      });

      // First call builds the transient setup adapter…
      await manager.getAdapter("2", undefined, undefined, {
        allowInactive: true,
      });
      // …a second call must rebuild from the DB rather than return a cached
      // (unauthenticated, no cloud ID) instance.
      await manager.getAdapter("2", undefined, undefined, {
        allowInactive: true,
      });

      expect(rowLoads()).toBe(2);
    });

    it("reads the credentials without the caller's access policy, which hides them from non-admins", async () => {
      const unrestricted = {
        integration: {
          findUnique: vi.fn().mockResolvedValue({
            credentials: { email: "test@example.com", apiToken: "test-token" },
          }),
        },
      };
      const policyClient = {
        integration: {
          findUnique: vi.fn().mockResolvedValue({
            id: 7,
            name: "Jira",
            provider: "JIRA",
            status: "ACTIVE",
            authType: "API_KEY",
            credentials: null,
            settings: { baseUrl: "https://policy.atlassian.net" },
            userIntegrationAuths: [],
          }),
        },
        $unuseAll: () => unrestricted,
      };
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ accountId: "test-user" }),
      });
      global.fetch = mockFetch;

      const adapter = await manager.getAdapter("7", policyClient as never);

      expect(adapter).toBeInstanceOf(JiraAdapter);
      expect(unrestricted.integration.findUnique).toHaveBeenCalledWith({
        where: { id: 7 },
        select: { credentials: true },
      });
      expect(JSON.stringify(mockFetch.mock.calls[0][1])).toContain(
        Buffer.from("test@example.com:test-token").toString("base64")
      );
    });

    it("should throw error when no adapter registered for provider", async () => {
      mockDb.integration.findUnique.mockResolvedValue({
        id: 1,
        provider: "UNKNOWN_PROVIDER",
        status: "ACTIVE",
        userIntegrationAuths: [],
      });

      await expect(manager.getAdapter("1")).rejects.toThrow(
        "No adapter registered for integration provider: UNKNOWN_PROVIDER"
      );
    });

    it("should create and cache Jira adapter with API key auth", async () => {
      const mockIntegration = {
        id: 1,
        name: "Test Jira",
        provider: "JIRA",
        status: "ACTIVE",
        authType: "API_KEY",
        credentials: {
          email: "test@example.com",
          apiToken: "test-token",
        },
        settings: {
          baseUrl: "https://test.atlassian.net",
        },
        userIntegrationAuths: [],
      };

      mockDb.integration.findUnique.mockResolvedValue(mockIntegration);

      // Mock fetch for Jira authentication
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ accountId: "test-user" }),
      });
      global.fetch = mockFetch;

      const adapter = await manager.getAdapter("1");

      expect(adapter).toBeInstanceOf(JiraAdapter);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://test.atlassian.net/rest/api/3/myself",
        expect.any(Object)
      );

      // Should return cached adapter on subsequent calls
      const cachedAdapter = await manager.getAdapter("1");
      expect(cachedAdapter).toBe(adapter);
    });

    it("forwards credentials.username/password to authData for Jira Data Center Basic auth", async () => {
      // Regression guard for the documented DC Basic flow: a saved
      // integration's `credentials` (the shape the admin form now collects
      // via the username/password fields) must reach the adapter's
      // authenticate() call — previously only email/apiToken/
      // personalAccessToken were forwarded, so this credential shape could
      // never reach production even though the adapter/route supported it.
      const mockIntegration = {
        id: 6,
        name: "Test Jira DC",
        provider: "JIRA",
        status: "ACTIVE",
        authType: "API_KEY",
        credentials: {
          username: "alice",
          password: "secret",
        },
        settings: {
          baseUrl: "https://jira.mycompany.domain",
        },
        userIntegrationAuths: [],
      };

      mockDb.integration.findUnique.mockResolvedValue(mockIntegration);

      const mockFetch = vi.fn().mockImplementation((url: string) => {
        if (url === "https://jira.mycompany.domain/rest/api/3/myself") {
          return Promise.resolve({
            ok: false,
            status: 404,
            statusText: "Not Found",
          });
        }
        if (url === "https://jira.mycompany.domain/rest/api/2/serverInfo") {
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ deploymentType: "Server" }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ name: "alice" }),
        });
      });
      global.fetch = mockFetch;

      const adapter = await manager.getAdapter("6");

      expect(adapter).toBeInstanceOf(JiraAdapter);
      const v2MyselfCall = mockFetch.mock.calls.find(
        (c: any[]) => c[0] === "https://jira.mycompany.domain/rest/api/2/myself"
      );
      expect(v2MyselfCall).toBeTruthy();
      const auth = (v2MyselfCall![1] as any).headers.Authorization;
      expect(auth).toMatch(/^Basic /);
      expect(Buffer.from(auth.slice(6), "base64").toString("utf8")).toBe(
        "alice:secret"
      );
    });

    it("should create GitHub adapter with PAT auth", async () => {
      const mockIntegration = {
        id: 2,
        name: "Test GitHub",
        provider: "GITHUB",
        status: "ACTIVE",
        authType: "PERSONAL_ACCESS_TOKEN",
        credentials: {
          personalAccessToken: "ghp_test_token",
        },
        settings: {
          repository: "owner/repo",
        },
        userIntegrationAuths: [],
      };

      mockDb.integration.findUnique.mockResolvedValue(mockIntegration);

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ login: "testuser" }),
      });
      global.fetch = mockFetch;

      const adapter = await manager.getAdapter("2");

      expect(adapter).toBeInstanceOf(GitHubAdapter);
    });

    it("authenticates a GitHub App integration as its installation and renews through the stored key", async () => {
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
      vi.mocked(mintGitHubInstallationToken).mockResolvedValue({
        token: "ghs_installation",
        expiresAt,
      });
      mockDb.integration.findUnique.mockResolvedValue({
        id: 9,
        name: "GitHub App",
        provider: "GITHUB",
        status: "ACTIVE",
        authType: "GITHUB_APP",
        credentials: {
          privateKey: "pem-contents",
          // Left behind by an earlier personal access token setup.
          personalAccessToken: "ghp_stale",
        },
        settings: {
          appId: "123456",
          installationId: "987",
          baseUrl: "https://ghes.example.com/api/v3",
        },
        // Left behind by an earlier OAuth setup.
        userIntegrationAuths: [
          {
            id: "stale-row",
            userId: "user-1",
            accessToken: "gho_stale",
            refreshToken: null,
            tokenExpiresAt: null,
            needsReauthAt: null,
          },
        ],
      });
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ total_count: 0, repositories: [] }),
      });
      global.fetch = mockFetch;

      const adapter = await manager.getAdapter("9");

      expect(adapter).toBeInstanceOf(GitHubAdapter);
      expect(mintGitHubInstallationToken).toHaveBeenCalledWith({
        baseUrl: "https://ghes.example.com/api/v3",
        appId: "123456",
        installationId: "987",
        privateKey: "pem-contents",
      });
      expect(mockFetch.mock.calls[0][0]).toBe(
        "https://ghes.example.com/api/v3/installation/repositories?per_page=1"
      );
      expect(mockFetch.mock.calls[0][1].headers.Authorization).toBe(
        "token ghs_installation"
      );

      const authData = (adapter as any).authData;
      expect(authData.installation).toBe(true);
      expect(authData.expiresAt).toBe(expiresAt);
      vi.mocked(mintGitHubInstallationToken).mockResolvedValue({
        token: "ghs_renewed",
        expiresAt,
      });
      await expect(authData.renew()).resolves.toEqual({
        apiKey: "ghs_renewed",
        expiresAt,
      });
    });

    it("does not load a GitHub App integration GitHub refuses", async () => {
      vi.mocked(mintGitHubInstallationToken).mockRejectedValue(
        new Error("HTTP 401: A JSON web token could not be decoded")
      );
      mockDb.integration.findUnique.mockResolvedValue({
        id: 10,
        name: "GitHub App",
        provider: "GITHUB",
        status: "ACTIVE",
        authType: "GITHUB_APP",
        credentials: { privateKey: "pem-contents" },
        settings: { appId: "123456", installationId: "987" },
        userIntegrationAuths: [],
      });

      await expect(manager.getAdapter("10")).rejects.toThrow(
        "HTTP 401: A JSON web token could not be decoded"
      );
    });

    it("should create Azure DevOps adapter", async () => {
      const mockIntegration = {
        id: 3,
        name: "Test Azure DevOps",
        provider: "AZURE_DEVOPS",
        status: "ACTIVE",
        authType: "PERSONAL_ACCESS_TOKEN",
        credentials: {
          personalAccessToken: "azure-pat-token",
        },
        settings: {
          organizationUrl: "https://dev.azure.com/testorg",
          project: "TestProject",
        },
        userIntegrationAuths: [],
      };

      mockDb.integration.findUnique.mockResolvedValue(mockIntegration);

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });
      global.fetch = mockFetch;

      const adapter = await manager.getAdapter("3");

      expect(adapter).toBeInstanceOf(AzureDevOpsAdapter);
    });

    it("should create adapter with OAuth authentication", async () => {
      // Set up Jira OAuth environment variables
      vi.stubEnv("JIRA_CLIENT_ID", "test-client-id");
      vi.stubEnv("JIRA_CLIENT_SECRET", "test-client-secret");
      vi.stubEnv("JIRA_REDIRECT_URI", "https://app.com/callback");

      const mockIntegration = {
        id: 4,
        name: "Test OAuth Jira",
        provider: "JIRA",
        status: "ACTIVE",
        authType: "OAUTH2",
        credentials: null,
        settings: {},
        userIntegrationAuths: [
          {
            isActive: true,
            accessToken: "encrypted-access-token",
            refreshToken: "encrypted-refresh-token",
            tokenExpiresAt: new Date(Date.now() + 3600000),
            updatedAt: new Date(),
          },
        ],
      };

      mockDb.integration.findUnique.mockResolvedValue(mockIntegration);

      // Mock EncryptionService to return decrypted tokens
      vi.mocked(EncryptionService.decrypt).mockReturnValue(
        "decrypted-access-token"
      );

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve([
            { id: "cloud-123", url: "https://test.atlassian.net" },
          ]),
      });
      global.fetch = mockFetch;

      const adapter = await manager.getAdapter("4");

      expect(adapter).toBeInstanceOf(JiraAdapter);
      expect(EncryptionService.decrypt).toHaveBeenCalled();

      // Clean up env vars
      vi.unstubAllEnvs();
    });

    it("should scope the OAuth token lookup to the requesting user", async () => {
      vi.stubEnv("JIRA_CLIENT_ID", "test-client-id");
      vi.stubEnv("JIRA_CLIENT_SECRET", "test-client-secret");
      vi.stubEnv("JIRA_REDIRECT_URI", "https://app.com/callback");

      const mockIntegration = {
        id: 7,
        name: "Test OAuth Jira",
        provider: "JIRA",
        status: "ACTIVE",
        authType: "OAUTH2",
        credentials: null,
        settings: {},
        userIntegrationAuths: [
          {
            isActive: true,
            accessToken: "encrypted-access-token",
            refreshToken: "encrypted-refresh-token",
            tokenExpiresAt: new Date(Date.now() + 3600000),
            updatedAt: new Date(),
          },
        ],
      };

      mockDb.integration.findUnique.mockResolvedValue(mockIntegration);
      vi.mocked(EncryptionService.decrypt).mockReturnValue(
        "decrypted-access-token"
      );
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve([
            { id: "cloud-123", url: "https://test.atlassian.net" },
          ]),
      });

      await manager.getAdapter("7", undefined, "user-abc");

      const findUniqueArgs = mockDb.integration.findUnique.mock.calls[0][0];
      expect(findUniqueArgs.include.userIntegrationAuths.where).toMatchObject({
        isActive: true,
        userId: "user-abc",
      });

      vi.unstubAllEnvs();
    });

    it("should cache OAuth adapters per user", async () => {
      vi.stubEnv("JIRA_CLIENT_ID", "test-client-id");
      vi.stubEnv("JIRA_CLIENT_SECRET", "test-client-secret");
      vi.stubEnv("JIRA_REDIRECT_URI", "https://app.com/callback");

      const mockIntegration = {
        id: 8,
        name: "Test OAuth Jira",
        provider: "JIRA",
        status: "ACTIVE",
        authType: "OAUTH2",
        credentials: null,
        settings: {},
        userIntegrationAuths: [
          {
            isActive: true,
            accessToken: "encrypted-access-token",
            refreshToken: "encrypted-refresh-token",
            tokenExpiresAt: new Date(Date.now() + 3600000),
            updatedAt: new Date(),
          },
        ],
      };

      mockDb.integration.findUnique.mockResolvedValue(mockIntegration);
      vi.mocked(EncryptionService.decrypt).mockReturnValue(
        "decrypted-access-token"
      );
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve([
            { id: "cloud-123", url: "https://test.atlassian.net" },
          ]),
      });

      const adapterUserA = await manager.getAdapter("8", undefined, "user-a");
      const adapterUserACached = await manager.getAdapter(
        "8",
        undefined,
        "user-a"
      );
      const adapterUserB = await manager.getAdapter("8", undefined, "user-b");

      expect(adapterUserACached).toBe(adapterUserA);
      expect(adapterUserB).not.toBe(adapterUserA);

      vi.unstubAllEnvs();
    });

    it("should decrypt encrypted credentials", async () => {
      const mockIntegration = {
        id: 5,
        name: "Test Encrypted",
        provider: "JIRA",
        status: "ACTIVE",
        authType: "API_KEY",
        credentials: {
          encrypted: "encrypted-credentials-string",
        },
        settings: {
          baseUrl: "https://test.atlassian.net",
        },
        userIntegrationAuths: [],
      };

      mockDb.integration.findUnique.mockResolvedValue(mockIntegration);

      vi.mocked(decrypt).mockResolvedValue(
        JSON.stringify({
          email: "test@example.com",
          apiToken: "decrypted-token",
        })
      );

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ accountId: "test-user" }),
      });
      global.fetch = mockFetch;

      await manager.getAdapter("5");

      expect(decrypt).toHaveBeenCalledWith("encrypted-credentials-string");
    });

    it("builds the adapter from cleartext OAuth2 client credentials", async () => {
      // Regression: OAuth2 client credentials predate the encrypting write
      // path, so these rows hold a cleartext clientSecret. Refusing them broke
      // every Jira OAuth2 path — authorize URL, callback, and every later
      // adapter build — with a re-enter-your-credentials message that
      // re-entering could not fix.
      vi.mocked(isEncrypted).mockReturnValue(false);
      vi.stubEnv("NEXTAUTH_URL", "https://app.com");

      mockDb.integration.findUnique.mockResolvedValue({
        id: 6,
        name: "Jira OAuth Cleartext",
        provider: "JIRA",
        status: "ACTIVE",
        authType: "OAUTH2",
        credentials: {
          clientId: "cleartext-client-id",
          // Contains "-", so it is not base64 and isEncrypted reports cleartext.
          clientSecret: "ATOA-cleartext_client_secret",
        },
        settings: { baseUrl: "https://test.atlassian.net" },
        userIntegrationAuths: [],
      });

      const adapter = await manager.getAdapter("6");

      expect(adapter).toBeInstanceOf(JiraAdapter);
      expect(adapter!.getAuthorizationUrl!("state-123")).toContain(
        "client_id=cleartext-client-id"
      );
      expect((adapter as any).config.clientSecret).toBe(
        "ATOA-cleartext_client_secret"
      );

      vi.unstubAllEnvs();
    });

    it("refuses to build an adapter when a stored secret will not decrypt", async () => {
      // Still refused: ciphertext we cannot read authenticates nothing, so it
      // must not reach the provider.
      vi.mocked(isEncrypted).mockReturnValue(true);
      vi.mocked(decrypt).mockRejectedValueOnce(
        new Error("Failed to decrypt data")
      );

      mockDb.integration.findUnique.mockResolvedValue({
        id: 16,
        name: "Jira Undecryptable",
        provider: "JIRA",
        status: "ACTIVE",
        authType: "API_KEY",
        credentials: {
          email: "test@example.com",
          apiToken: "undecryptable-token",
        },
        settings: { baseUrl: "https://test.atlassian.net" },
        userIntegrationAuths: [],
      });

      const mockFetch = vi.fn();
      global.fetch = mockFetch;

      const error = await manager.getAdapter("16").then(
        () => null,
        (e) => e
      );

      expect(error?.kind).toBe("credentials_corrupt");
      // The credential is never forwarded to the provider.
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });

  describe("clearAdapter", () => {
    it("should clear specific adapter from cache", async () => {
      const mockIntegration = {
        id: 1,
        name: "Test Jira",
        provider: "JIRA",
        status: "ACTIVE",
        authType: "API_KEY",
        credentials: {
          email: "test@example.com",
          apiToken: "test-token",
        },
        settings: {
          baseUrl: "https://test.atlassian.net",
        },
        userIntegrationAuths: [],
      };

      mockDb.integration.findUnique.mockResolvedValue(mockIntegration);

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ accountId: "test-user" }),
      });
      global.fetch = mockFetch;

      const adapter1 = await manager.getAdapter("1");
      manager.clearAdapter("1");

      // Next call should create a new adapter
      const adapter2 = await manager.getAdapter("1");
      expect(adapter2).not.toBe(adapter1);
    });

    it("should clear per-user OAuth variants for an integration", async () => {
      vi.stubEnv("JIRA_CLIENT_ID", "test-client-id");
      vi.stubEnv("JIRA_CLIENT_SECRET", "test-client-secret");
      vi.stubEnv("JIRA_REDIRECT_URI", "https://app.com/callback");

      const mockIntegration = {
        id: 9,
        name: "Test OAuth Jira",
        provider: "JIRA",
        status: "ACTIVE",
        authType: "OAUTH2",
        credentials: null,
        settings: {},
        userIntegrationAuths: [
          {
            isActive: true,
            accessToken: "encrypted-access-token",
            refreshToken: "encrypted-refresh-token",
            tokenExpiresAt: new Date(Date.now() + 3600000),
            updatedAt: new Date(),
          },
        ],
      };

      mockDb.integration.findUnique.mockResolvedValue(mockIntegration);
      vi.mocked(EncryptionService.decrypt).mockReturnValue(
        "decrypted-access-token"
      );
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve([
            { id: "cloud-123", url: "https://test.atlassian.net" },
          ]),
      });

      const adapter1 = await manager.getAdapter("9", undefined, "user-a");
      manager.clearAdapter("9");
      const adapter2 = await manager.getAdapter("9", undefined, "user-a");

      expect(adapter2).not.toBe(adapter1);

      vi.unstubAllEnvs();
    });
  });

  describe("clearAllAdapters", () => {
    it("should clear all cached adapters", async () => {
      const mockIntegration = {
        id: 1,
        name: "Test Jira",
        provider: "JIRA",
        status: "ACTIVE",
        authType: "API_KEY",
        credentials: {
          email: "test@example.com",
          apiToken: "test-token",
        },
        settings: {
          baseUrl: "https://test.atlassian.net",
        },
        userIntegrationAuths: [],
      };

      mockDb.integration.findUnique.mockResolvedValue(mockIntegration);

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ accountId: "test-user" }),
      });
      global.fetch = mockFetch;

      const adapter1 = await manager.getAdapter("1");
      manager.clearAllAdapters();

      // Next call should create a new adapter
      const adapter2 = await manager.getAdapter("1");
      expect(adapter2).not.toBe(adapter1);
    });
  });

  describe("getCapabilities", () => {
    it("should return adapter capabilities", async () => {
      const mockIntegration = {
        id: 1,
        name: "Test Jira",
        provider: "JIRA",
        status: "ACTIVE",
        authType: "API_KEY",
        credentials: {
          email: "test@example.com",
          apiToken: "test-token",
        },
        settings: {
          baseUrl: "https://test.atlassian.net",
        },
        userIntegrationAuths: [],
      };

      mockDb.integration.findUnique.mockResolvedValue(mockIntegration);

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ accountId: "test-user" }),
      });
      global.fetch = mockFetch;

      const capabilities = await manager.getCapabilities("1");

      expect(capabilities).toEqual({
        createIssue: true,
        updateIssue: true,
        linkIssue: true,
        syncIssue: true,
        searchIssues: true,
        webhooks: true,
        customFields: true,
        attachments: true,
        linkedIssues: true,
        comments: true,
        milestones: { kinds: ["RELEASE", "ITERATION"], webhooks: true },
      });
    });

    it("should return null when adapter not found", async () => {
      mockDb.integration.findUnique.mockResolvedValue(null);

      await expect(manager.getCapabilities("999")).rejects.toThrow(
        "Integration not found: 999"
      );
    });
  });

  describe("validateIntegration", () => {
    it("should return valid when integration is properly configured", async () => {
      const mockIntegration = {
        id: 1,
        name: "Test Jira",
        provider: "JIRA",
        status: "ACTIVE",
        authType: "API_KEY",
        credentials: {
          email: "test@example.com",
          apiToken: "test-token",
        },
        settings: {
          baseUrl: "https://test.atlassian.net",
        },
        userIntegrationAuths: [],
      };

      mockDb.integration.findUnique.mockResolvedValue(mockIntegration);

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ accountId: "test-user" }),
      });
      global.fetch = mockFetch;

      const result = await manager.validateIntegration("1");

      expect(result.valid).toBe(true);
      expect(result.errors).toBeUndefined();
    });

    it("should return invalid when integration not found", async () => {
      mockDb.integration.findUnique.mockResolvedValue(null);

      const result = await manager.validateIntegration("999");

      expect(result.valid).toBe(false);
      expect(result.errors).toContain("Integration not found: 999");
    });

    it("should return invalid when authentication fails", async () => {
      const mockIntegration = {
        id: 1,
        name: "Test Jira",
        provider: "JIRA",
        status: "ACTIVE",
        authType: "API_KEY",
        credentials: {
          email: "test@example.com",
          apiToken: "invalid-token",
        },
        settings: {
          baseUrl: "https://test.atlassian.net",
        },
        userIntegrationAuths: [],
      };

      mockDb.integration.findUnique.mockResolvedValue(mockIntegration);

      const mockFetch = vi.fn().mockResolvedValue({
        ok: false,
        statusText: "Unauthorized",
      });
      global.fetch = mockFetch;

      const result = await manager.validateIntegration("1");

      expect(result.valid).toBe(false);
      expect(result.errors).toBeDefined();
      expect(result.errors?.length).toBeGreaterThan(0);
    });
  });
});
