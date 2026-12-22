import { rawDb } from "@/lib/rawDb";
import { currentTenantScope } from "@/lib/tenantContext";
import valkeyConnection, { createSubscriberClient } from "@/lib/valkey";
import { EncryptionService, getMasterKey } from "@/utils/encryption";
import type { Integration, IntegrationProvider } from "~/zenstack/models";
import { AuthenticationService } from "./AuthenticationService";
import { resolveStoredCredentials } from "./credentials";
import { mintGitHubInstallationToken } from "./githubApp";
import {
  RefreshTokenRevokedError,
  credentialsCorruptError,
  isRefreshTokenRevokedError,
} from "./errors";
import { AzureDevOpsAdapter } from "./adapters/AzureDevOpsAdapter";
import { ClickUpAdapter } from "./adapters/ClickUpAdapter";
import { GiteaAdapter } from "./adapters/GiteaAdapter";
import { GitHubAdapter } from "./adapters/GitHubAdapter";
import { GitLabAdapter } from "./adapters/GitLabAdapter";
import { IssueAdapter } from "./adapters/IssueAdapter";
import { JiraAdapter } from "./adapters/JiraAdapter";
import { MantisBTAdapter } from "./adapters/MantisBTAdapter";
import { OpenProjectAdapter } from "./adapters/OpenProjectAdapter";
import { RedmineAdapter } from "./adapters/RedmineAdapter";
import { SimpleUrlAdapter } from "./adapters/SimpleUrlAdapter";
import { getAppUrl } from "~/lib/appUrl";

/**
 * The same client without its access policy. A ZenStack policy client drops
 * the policy with `$unuseAll()`; a raw client (or a test double) is used as is.
 */
function withoutAccessPolicy<T>(db: T): T {
  const unuseAll = (db as { $unuseAll?: () => T }).$unuseAll;
  return typeof unuseAll === "function" ? unuseAll.call(db) : db;
}

/**
 * Central service for managing integrations and their adapters
 */
export class IntegrationManager {
  private static instance: IntegrationManager;
  private adapterRegistry: Map<
    IntegrationProvider,
    new (config: any) => IssueAdapter
  > = new Map();
  private adapterCache: Map<string, IssueAdapter> = new Map();
  // Access-token expiry (epoch ms) for cached OAuth adapters. A cached adapter
  // holding an expired token must be rebuilt (so its token can refresh) rather
  // than served stale — otherwise reads start failing one hour after connect.
  private adapterCacheExpiry: Map<string, number> = new Map();

  // Refresh OAuth tokens this long before their recorded expiry so a token
  // can't lapse mid-request (or mid-way through a long sync). Also the
  // freshness bar a concurrent-refresh loser waits for.
  private static readonly TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

  // How many further auth rows a borrowed read tries after the newest one's
  // refresh token turns out to be dead.
  private static readonly MAX_BORROW_FALLBACKS = 2;

  // Valkey pub/sub channel used to broadcast adapter-cache invalidations to
  // every other process. Each process caches adapters in its own memory, so a
  // credential/settings change on one pod must tell the others to evict too.
  private static readonly INVALIDATION_CHANNEL =
    "integration:adapter:invalidate";
  // Dedicated subscriber connection (a subscribed client can't issue normal
  // commands). Null when Valkey isn't configured (dev / build / single-pod),
  // in which case invalidation degrades to local-only — today's behavior.
  private subscriber: ReturnType<typeof createSubscriberClient> = null;

  private constructor() {
    // Initialize with built-in adapters
    this.registerAdapters();
    // Listen for cross-process cache invalidations.
    this.initInvalidationSubscriber();
  }

  /**
   * Get singleton instance
   */
  static getInstance(): IntegrationManager {
    if (!IntegrationManager.instance) {
      IntegrationManager.instance = new IntegrationManager();
    }
    return IntegrationManager.instance;
  }

  /**
   * Register built-in adapters
   */
  private registerAdapters(): void {
    this.registerAdapter("JIRA", JiraAdapter);
    this.registerAdapter("GITHUB", GitHubAdapter);
    this.registerAdapter("AZURE_DEVOPS", AzureDevOpsAdapter);
    this.registerAdapter("SIMPLE_URL", SimpleUrlAdapter);
    this.registerAdapter("GITLAB", GitLabAdapter);
    this.registerAdapter("GITEA", GiteaAdapter);
    this.registerAdapter("REDMINE", RedmineAdapter);
    this.registerAdapter("MANTISBT", MantisBTAdapter);
    this.registerAdapter("CLICKUP", ClickUpAdapter);
    this.registerAdapter("OPENPROJECT", OpenProjectAdapter);
  }

  /**
   * Register a new adapter type
   */
  registerAdapter(
    type: IntegrationProvider,
    adapterClass: new (config: any) => IssueAdapter
  ): void {
    this.adapterRegistry.set(type, adapterClass);
  }

  /**
   * Get adapter for a specific integration
   */
  async getAdapter(
    integrationId: string,
    dbClient?: typeof rawDb,
    userId?: string,
    options?: {
      allowInactive?: boolean;
      /**
       * Build the adapter from the integration's own settings and client
       * credentials only — no stored user token is decrypted, refreshed or
       * validated. For the OAuth authorize/callback handshake, which must
       * work precisely when the stored token is missing or dead.
       */
      skipAuthentication?: boolean;
    }
  ): Promise<IssueAdapter | null> {
    return this.loadAdapter(integrationId, dbClient, userId, options, []);
  }

  private async loadAdapter(
    integrationId: string,
    dbClient: typeof rawDb | undefined,
    userId: string | undefined,
    options:
      { allowInactive?: boolean; skipAuthentication?: boolean } | undefined,
    // Auth rows already found dead during this call (borrowed reads only).
    excludeAuthIds: string[]
  ): Promise<IssueAdapter | null> {
    // Scope the cache key by tenant. A shared multi-tenant worker serves many
    // tenants from ONE IntegrationManager singleton, so without the tenant
    // prefix integration id 3 from tenant A and tenant B collide — and one
    // tenant could be served the other's adapter, complete with its decrypted
    // OAuth credentials and access token. App pods are single-tenant, so the
    // prefix is a constant there and costs nothing. The scope mirrors
    // getMasterKey's tenant domain, so an entry is scoped to the same tenant
    // whose key built it.
    // OAuth adapters also carry a per-user token, so they cache per user too.
    const scope = currentTenantScope();
    const cacheKey = userId
      ? `${scope}:${integrationId}:${userId}`
      : `${scope}:${integrationId}`;

    // Check cache first — but never serve an OAuth adapter whose access token
    // has expired. Evict it so the rebuild below refreshes the token; otherwise
    // borrowed reads keep using the stale token and fail with a 401.
    if (!options?.skipAuthentication && this.adapterCache.has(cacheKey)) {
      const expiry = this.adapterCacheExpiry.get(cacheKey);
      if (expiry === undefined || expiry > Date.now()) {
        return this.adapterCache.get(cacheKey)!;
      }
      this.adapterCache.delete(cacheKey);
      this.adapterCacheExpiry.delete(cacheKey);
    }

    // Fetch integration from database (use provided client for multi-tenant support)
    const db = dbClient || rawDb;
    const row = await db.integration.findUnique({
      where: { id: parseInt(integrationId) },
      include: {
        userIntegrationAuths: {
          // A caller with a userId gets their own row. A borrowed read takes
          // the newest row that is not known to be dead, so one user's
          // revoked token cannot take the integration down for everyone.
          where: {
            isActive: true,
            ...(userId ? { userId } : { needsReauthAt: null }),
            ...(excludeAuthIds.length > 0
              ? { id: { notIn: excludeAuthIds } }
              : {}),
          },
          orderBy: { updatedAt: "desc" },
          take: 1,
        },
      },
    });

    if (!row) {
      throw new Error(`Integration not found: ${integrationId}`);
    }

    // A caller's policy client hides the credentials from non-admins.
    const stored = await withoutAccessPolicy(db).integration.findUnique({
      where: { id: row.id },
      select: { credentials: true },
    });
    const integration = { ...row, credentials: stored?.credentials ?? null };

    // OAuth 2.0 (3LO) integrations are intentionally inactive until a user
    // completes authorization — and the authorization flow itself needs the
    // adapter to build the authorize URL and to exchange the code for tokens.
    // Those two routes pass allowInactive so the setup handshake isn't blocked
    // by the very state it exists to resolve (otherwise an OAuth integration
    // can never become active). Every other caller still requires ACTIVE.
    if (integration.status !== "ACTIVE" && !options?.allowInactive) {
      throw new Error(`Integration is not active: ${integrationId}`);
    }

    const AdapterClass = this.adapterRegistry.get(integration.provider);
    if (!AdapterClass) {
      throw new Error(
        `No adapter registered for integration provider: ${integration.provider}`
      );
    }

    // Create adapter instance with configuration
    const config = await this.buildAdapterConfig(integration);
    const adapter = new AdapterClass(config);

    const masterKey = getMasterKey();
    const authData: any = {
      type: this.mapAuthType(integration.authType),
    };

    if (options?.skipAuthentication) {
      // Never cached: see the allowInactive note at the end of this method.
      return adapter;
    }

    // A GitHub App authenticates as its installation: the stored private key
    // buys an access token that lasts an hour. The cached adapter is rebuilt
    // before that token lapses, and renews it itself during a long job. User
    // rows left by an earlier OAuth setup play no part.
    if (integration.authType === "GITHUB_APP") {
      const credentials = integration.credentials
        ? await resolveStoredCredentials(
            integration.credentials,
            integration.provider
          )
        : {};
      const settings = (
        integration.settings && typeof integration.settings === "object"
          ? integration.settings
          : {}
      ) as Record<string, any>;
      const app = {
        baseUrl: settings.baseUrl,
        appId: settings.appId,
        installationId: settings.installationId,
        privateKey: credentials.privateKey,
      };
      const renew = async () => {
        const fresh = await mintGitHubInstallationToken(app);
        return { apiKey: fresh.token, expiresAt: fresh.expiresAt };
      };
      const first = await renew();
      authData.apiKey = first.apiKey;
      authData.expiresAt = first.expiresAt;
      authData.installation = true;
      authData.renew = renew;
      if (settings.baseUrl) authData.baseUrl = settings.baseUrl;

      await adapter.authenticate(authData);
    }
    // Handle API key or PAT authentication
    else if (
      (integration.authType === "API_KEY" ||
        integration.authType === "PERSONAL_ACCESS_TOKEN") &&
      integration.credentials
    ) {
      // Throws when a secret cannot be decrypted or was stored in cleartext,
      // so an unreadable value is never forwarded to the provider as a
      // credential.
      const credentials = await resolveStoredCredentials(
        integration.credentials,
        integration.provider
      );

      // Add API key auth data from credentials
      if (credentials.email) authData.email = credentials.email;
      if (credentials.apiToken) authData.apiToken = credentials.apiToken;
      // Jira Server / Data Center Basic auth (username + password) — see
      // jiraDeployment.ts. Harmless for every other provider, which never
      // populates these credential keys.
      if (credentials.username) authData.username = credentials.username;
      if (credentials.password) authData.password = credentials.password;
      // For GitHub PAT authentication
      if (credentials.personalAccessToken)
        authData.apiKey = credentials.personalAccessToken;

      // Add baseUrl from settings
      if (integration.settings && typeof integration.settings === "object") {
        const settings = integration.settings as Record<string, any>;
        if (settings.baseUrl) authData.baseUrl = settings.baseUrl;
      }

      await adapter.authenticate(authData);
    }
    // Handle OAuth authentication
    else if (integration.userIntegrationAuths.length > 0) {
      const auth = integration.userIntegrationAuths[0];
      authData.expiresAt = auth.tokenExpiresAt || undefined;

      // Decrypt sensitive fields. A stored token that will not decrypt is
      // surfaced as a re-authorization prompt rather than a raw crypto error.
      let accessToken: string | undefined;
      let refreshToken: string | undefined;
      try {
        accessToken = auth.accessToken
          ? EncryptionService.decrypt(auth.accessToken, masterKey)
          : undefined;
        refreshToken = auth.refreshToken
          ? EncryptionService.decrypt(auth.refreshToken, masterKey)
          : undefined;
      } catch (error) {
        throw credentialsCorruptError(integration.provider, { cause: error });
      }

      // Transparently refresh an access token within TOKEN_REFRESH_MARGIN_MS
      // of expiry. Refresh on behalf of the token's owner: read paths (issue
      // hover/details) borrow a token without passing a userId, so fall back
      // to the owning user recorded on the auth row. Without this, borrowed
      // reads can never refresh and start failing an hour after the admin
      // connects. The new token is persisted so subsequent requests skip the
      // refresh.
      const isExpired =
        !!auth.tokenExpiresAt &&
        auth.tokenExpiresAt.getTime() <
          Date.now() + IntegrationManager.TOKEN_REFRESH_MARGIN_MS;
      const ownerId = userId ?? auth.userId;
      let revoked: RefreshTokenRevokedError | undefined;
      if (isExpired && auth.needsReauthAt) {
        // Already known dead — don't spend another provider call on it.
        revoked = new RefreshTokenRevokedError(
          integration.provider,
          "authorization is flagged for re-authorization"
        );
      } else if (
        isExpired &&
        refreshToken &&
        ownerId &&
        adapter.refreshTokens
      ) {
        // Providers rotate refresh tokens — Atlassian revokes the whole token
        // family when one is used twice — so exactly one process may refresh a
        // given auth row at a time. Losers wait for the winner to persist the
        // rotated tokens and re-read them instead of refreshing themselves.
        const lockKey = `oauth-refresh-lock:${scope}:${integration.id}:${auth.userId}`;
        const lockAcquired = !valkeyConnection
          ? true
          : (await valkeyConnection.set(lockKey, "1", "EX", 30, "NX")) === "OK";

        if (!lockAcquired) {
          const reread = await this.waitForRefreshedTokens(
            db,
            auth.id,
            masterKey
          );
          if (reread) {
            accessToken = reread.accessToken;
            refreshToken = reread.refreshToken ?? refreshToken;
            authData.expiresAt = reread.expiresAt;
          }
          // If the winner failed, fall through with the stale token — the
          // downstream request 401s, same as a failed refresh below.
        } else {
          try {
            // Another process may have refreshed between our row read and the
            // lock grant — re-check before burning the single-use refresh token.
            const current = await db.userIntegrationAuth.findUnique({
              where: { id: auth.id },
            });
            if (
              current?.tokenExpiresAt &&
              current.tokenExpiresAt.getTime() >
                Date.now() + IntegrationManager.TOKEN_REFRESH_MARGIN_MS
            ) {
              accessToken = EncryptionService.decrypt(
                current.accessToken,
                masterKey
              );
              refreshToken = current.refreshToken
                ? EncryptionService.decrypt(current.refreshToken, masterKey)
                : refreshToken;
              authData.expiresAt = current.tokenExpiresAt;
            } else {
              const refreshed = await adapter.refreshTokens(refreshToken);
              accessToken = refreshed.accessToken;
              refreshToken = refreshed.refreshToken || refreshToken;
              authData.expiresAt = refreshed.expiresAt;
              await AuthenticationService.storeUserAuth(
                ownerId,
                integration.id,
                {
                  accessToken: refreshed.accessToken,
                  refreshToken,
                  expiresAt: refreshed.expiresAt,
                }
              );
            }
          } catch (error) {
            // Leave the stale token in place; the downstream request will fail
            // with 401 and the UI surfaces the re-authorization prompt.
            console.error(
              `Failed to refresh OAuth token for integration ${integration.id}:`,
              error
            );
            // The refresh token itself is dead (revoked, rotated away, or
            // past the provider's inactivity window) — flag the row so the
            // owner is notified to reconnect. Timeouts and 5xx never land
            // here: the token may still be good once the provider recovers.
            if (isRefreshTokenRevokedError(error)) {
              await AuthenticationService.markNeedsReauth(
                auth.userId,
                integration.id
              );
              revoked = error;
            }
          } finally {
            if (valkeyConnection) {
              await valkeyConnection.del(lockKey).catch(() => {});
            }
          }
        }
      }

      if (revoked) {
        // A borrowed read moves on to the next newest row. A caller using
        // their own row has nothing to fall back to and must reconnect.
        if (
          !userId &&
          excludeAuthIds.length < IntegrationManager.MAX_BORROW_FALLBACKS
        ) {
          return this.loadAdapter(integrationId, dbClient, userId, options, [
            ...excludeAuthIds,
            auth.id,
          ]);
        }
        throw revoked;
      }

      authData.accessToken = accessToken;
      authData.refreshToken = refreshToken;

      await adapter.authenticate(authData);
    } else if (excludeAuthIds.length > 0) {
      throw new RefreshTokenRevokedError(
        integration.provider,
        "no other active authorization to fall back to"
      );
    }

    // Cache the adapter — but never the transient ones built for the OAuth
    // setup handshake (allowInactive). Those are constructed before a user
    // token exists, so they are unauthenticated and have no cloud ID. Caching
    // one under the shared integration key poisons later real requests on this
    // pod with "Cloud ID not set" until it restarts — and because each pod has
    // its own cache (and the callback's clearAdapter only clears the pod it
    // runs on), other replicas would keep serving the stale adapter. The auth
    // and callback routes each use their adapter once, so skipping the cache
    // costs nothing.
    if (!options?.allowInactive) {
      this.adapterCache.set(cacheKey, adapter);
      // Track the access-token expiry so the cache hit above can evict and
      // rebuild once it lapses (OAuth only; API-key adapters have no expiry).
      // Evict a margin early so the rebuild refreshes the token before it
      // actually dies rather than after.
      if (authData.expiresAt) {
        this.adapterCacheExpiry.set(
          cacheKey,
          new Date(authData.expiresAt).getTime() -
            IntegrationManager.TOKEN_REFRESH_MARGIN_MS
        );
      }
    }

    return adapter;
  }

  /**
   * Wait for a concurrent refresh (another process holds the refresh lock) to
   * persist its rotated tokens, then return them decrypted. Polls the auth
   * row briefly; null when the winner didn't produce a fresh token in time.
   */
  private async waitForRefreshedTokens(
    db: typeof rawDb,
    authId: string,
    masterKey: ReturnType<typeof getMasterKey>
  ): Promise<{
    accessToken: string;
    refreshToken?: string;
    expiresAt: Date;
  } | null> {
    for (let attempt = 0; attempt < 4; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const row = await db.userIntegrationAuth.findUnique({
        where: { id: authId },
      });
      if (
        row?.isActive &&
        row.tokenExpiresAt &&
        row.tokenExpiresAt.getTime() >
          Date.now() + IntegrationManager.TOKEN_REFRESH_MARGIN_MS
      ) {
        try {
          return {
            accessToken: EncryptionService.decrypt(row.accessToken, masterKey),
            refreshToken: row.refreshToken
              ? EncryptionService.decrypt(row.refreshToken, masterKey)
              : undefined,
            expiresAt: row.tokenExpiresAt,
          };
        } catch (error) {
          // Treated as "the winner did not produce a usable token" so the
          // caller falls through with the stale one, rather than escaping
          // this helper as a raw crypto error.
          console.error(
            `Failed to decrypt tokens refreshed by another process for auth ${authId}:`,
            error
          );
          return null;
        }
      }
    }
    return null;
  }

  /**
   * Map IntegrationAuthType enum to authentication type string
   */
  private mapAuthType(authType: string): "oauth" | "api_key" | "basic" {
    switch (authType) {
      case "OAUTH2":
        return "oauth";
      case "PERSONAL_ACCESS_TOKEN":
      case "API_KEY":
      case "GITHUB_APP":
        return "api_key";
      default:
        return "basic";
    }
  }

  /**
   * Build adapter configuration from integration data
   */
  private async buildAdapterConfig(
    integration: Integration & { credentials?: unknown }
  ): Promise<any> {
    const config: any = {
      integrationId: integration.id,
      name: integration.name,
      provider: integration.provider,
    };

    // Add provider-specific settings
    if (integration.settings && typeof integration.settings === "object") {
      Object.assign(config, integration.settings);
    }

    // OAuth integrations store their client credentials per-integration so that
    // self-hosted instances (Gitea/Forgejo, self-managed GitLab, GHES) can each
    // register their own OAuth app. Decrypt them and pass them to the adapter
    // along with the redirect URI for the generic OAuth callback route.
    if (integration.authType === "OAUTH2" && integration.credentials) {
      const credentials = await resolveStoredCredentials(
        integration.credentials,
        integration.provider
      );
      if (credentials.clientId) config.clientId = credentials.clientId;
      if (credentials.clientSecret)
        config.clientSecret = credentials.clientSecret;
      config.redirectUri = `${getAppUrl()}/api/integrations/oauth/${integration.provider.toLowerCase()}/callback`;
    }

    return config;
  }

  /**
   * Clear adapter from cache — locally AND on every other process.
   *
   * Evicting only the local cache is not enough: each pod (and the shared
   * worker) holds its own in-memory adapters, so a credential/settings change
   * handled by one pod would leave the others serving the stale adapter — the
   * old OAuth client_id in the authorize URL, stale tokens on reads — until
   * their token-expiry eviction or a restart. We evict locally, then broadcast
   * the eviction over Valkey so the other processes drop it too.
   *
   * The eviction is scoped to the CURRENT tenant (see getAdapter's cache key),
   * so a change for one tenant never disturbs another's cache.
   */
  clearAdapter(integrationId: string): void {
    const scope = currentTenantScope();
    this.evictLocal(scope, integrationId);
    this.publishInvalidation(scope, integrationId);
  }

  /**
   * Evict a tenant's cached adapters for one integration from THIS process
   * only. Used by clearAdapter and by the pub/sub handler — the handler must
   * never re-publish, or an invalidation would loop between processes forever.
   */
  private evictLocal(scope: string, integrationId: string): void {
    const exact = `${scope}:${integrationId}`;
    // Trailing colon so integration 3 doesn't match 30's per-user variants.
    const userPrefix = `${exact}:`;
    for (const key of this.adapterCache.keys()) {
      if (key === exact || key.startsWith(userPrefix)) {
        this.adapterCache.delete(key);
        this.adapterCacheExpiry.delete(key);
      }
    }
  }

  /**
   * Subscribe to cross-process cache invalidations. Best-effort: when Valkey
   * isn't configured (dev / build / single-pod) the subscriber is null and
   * invalidation stays local-only, exactly as before this existed.
   */
  private initInvalidationSubscriber(): void {
    try {
      // Construction must never throw — this singleton is imported everywhere,
      // and some tests mock lib/valkey with only its default export. A missing
      // or unbuildable subscriber just means invalidation stays local-only.
      if (typeof createSubscriberClient !== "function") return;
      const sub = createSubscriberClient();
      if (!sub) return;
      this.subscriber = sub;
      sub.on("error", (err: unknown) =>
        console.warn("[IntegrationManager] invalidation subscriber error", err)
      );
      sub
        .subscribe(IntegrationManager.INVALIDATION_CHANNEL)
        .catch((err: unknown) =>
          console.warn(
            "[IntegrationManager] failed to subscribe to invalidation channel",
            err
          )
        );
      sub.on("message", (channel: string, message: string) => {
        if (channel !== IntegrationManager.INVALIDATION_CHANNEL) return;
        try {
          const { tenantId, integrationId } = JSON.parse(message);
          if (
            typeof tenantId === "string" &&
            typeof integrationId === "string"
          ) {
            // Local-only: this eviction IS the broadcast being applied.
            this.evictLocal(tenantId, integrationId);
          }
        } catch (err) {
          console.warn("[IntegrationManager] bad invalidation message", {
            message,
            err,
          });
        }
      });
    } catch (err) {
      console.warn(
        "[IntegrationManager] invalidation subscriber setup failed",
        err
      );
    }
  }

  /**
   * Broadcast an adapter-cache invalidation to every process. Best-effort and
   * fire-and-forget: a dropped message just means a remote process keeps a
   * stale adapter until its token expiry or restart (the pre-broadcast
   * behavior), so failures are logged and swallowed rather than surfaced.
   */
  private publishInvalidation(scope: string, integrationId: string): void {
    if (!valkeyConnection) return;
    const body = JSON.stringify({ tenantId: scope, integrationId });
    valkeyConnection
      .publish(IntegrationManager.INVALIDATION_CHANNEL, body)
      .catch((err: unknown) =>
        console.warn(
          "[IntegrationManager] failed to publish adapter invalidation",
          { integrationId, scope, err }
        )
      );
  }

  /**
   * Clear all cached adapters
   */
  clearAllAdapters(): void {
    this.adapterCache.clear();
    this.adapterCacheExpiry.clear();
  }

  /**
   * Get all registered adapter types
   */
  getRegisteredTypes(): IntegrationProvider[] {
    return Array.from(this.adapterRegistry.keys());
  }

  /**
   * Check if adapter type is registered
   */
  isTypeRegistered(type: IntegrationProvider): boolean {
    return this.adapterRegistry.has(type);
  }

  /**
   * Get adapter capabilities for a specific integration
   */
  async getCapabilities(
    integrationId: string
  ): Promise<ReturnType<IssueAdapter["getCapabilities"]> | null> {
    const adapter = await this.getAdapter(integrationId);
    return adapter ? adapter.getCapabilities() : null;
  }

  /**
   * Validate integration configuration
   */
  async validateIntegration(
    integrationId: string
  ): Promise<{ valid: boolean; errors?: string[] }> {
    try {
      const adapter = await this.getAdapter(integrationId);
      if (!adapter) {
        return { valid: false, errors: ["Adapter not found"] };
      }

      // Check authentication
      const isAuthenticated = await adapter.isAuthenticated();
      if (!isAuthenticated) {
        return { valid: false, errors: ["Authentication failed"] };
      }

      // Run adapter-specific validation if available
      if (adapter.validateConfiguration) {
        return await adapter.validateConfiguration();
      }

      return { valid: true };
    } catch (error) {
      return {
        valid: false,
        errors: [error instanceof Error ? error.message : "Unknown error"],
      };
    }
  }
}

// Export singleton instance
export const integrationManager = IntegrationManager.getInstance();
