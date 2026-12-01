import {
  AuthenticationData,
  CreateIssueData,
  FieldMapping,
  IssueAdapter,
  IssueAdapterCapabilities,
  IssueData,
  IssueSearchOptions,
  UpdateIssueData,
  WebhookData,
} from "./IssueAdapter";
import { trackerFetch } from "../trackerFetch";

/**
 * HTTP failure raised inside the retry loop. The message keeps the
 * `HTTP <status>: <body>` shape — parseStatusFromError and upstream fail-soft
 * handlers parse it — while status and any server-requested retry delay ride
 * along as fields.
 */
export class HttpStatusError extends Error {
  constructor(
    readonly status: number,
    body: string,
    readonly retryAfterMs?: number
  ) {
    super(`HTTP ${status}: ${body}`);
    this.name = "HttpStatusError";
  }
}

/** Retry-After header value (delta-seconds or HTTP-date) to milliseconds. */
const parseRetryAfterMs = (value: string | null): number | undefined => {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
};

/**
 * Base abstract class implementing common functionality for all issue tracking adapters
 */
export abstract class BaseAdapter implements IssueAdapter {
  protected config: any;
  protected authData?: AuthenticationData;
  protected authenticated: boolean = false;

  // Rate limiting configuration
  protected rateLimitDelay: number = 1000; // Default 1 second between requests
  protected lastRequestTime: number = 0;

  // Retry configuration
  protected maxRetries: number = 3;
  protected retryDelay: number = 1000;
  // Longest Retry-After honored in-band. A window beyond this cannot reset
  // before the attempts run out, so the request fails fast instead and the
  // caller's queue-level backoff owns the wait.
  protected maxRetryAfterMs: number = 30000;

  // Request timeout configuration (in milliseconds)
  protected requestTimeout: number = 30000; // 30 seconds default

  constructor(config: any) {
    this.config = config;
  }

  /**
   * Get the capabilities of this adapter
   */
  abstract getCapabilities(): IssueAdapterCapabilities;

  /**
   * Authenticate with the issue tracking system
   */
  async authenticate(authData: AuthenticationData): Promise<void> {
    this.authData = authData;
    await this.performAuthentication(authData);
    this.authenticated = true;
  }

  /**
   * Perform adapter-specific authentication
   */
  protected abstract performAuthentication(
    authData: AuthenticationData
  ): Promise<void>;

  /**
   * Check if the current authentication is valid
   */
  async isAuthenticated(): Promise<boolean> {
    if (!this.authenticated || !this.authData) {
      return false;
    }

    // Check if token has expired
    if (this.authData.expiresAt && this.authData.expiresAt < new Date()) {
      this.authenticated = false;
      return false;
    }

    // Perform adapter-specific validation if needed
    return this.validateAuthentication();
  }

  /**
   * Validate authentication (can be overridden by adapters)
   */
  protected async validateAuthentication(): Promise<boolean> {
    return true;
  }

  /**
   * Create a new issue
   */
  abstract createIssue(data: CreateIssueData): Promise<IssueData>;

  /**
   * Update an existing issue
   */
  abstract updateIssue(
    issueId: string,
    data: UpdateIssueData
  ): Promise<IssueData>;

  /**
   * Get a single issue by ID
   */
  abstract getIssue(issueId: string): Promise<IssueData>;

  /**
   * Search for issues
   */
  abstract searchIssues(options: IssueSearchOptions): Promise<{
    issues: IssueData[];
    total: number;
    hasMore: boolean;
  }>;

  /**
   * Link an issue to a test case
   */
  async linkToTestCase(
    issueId: string,
    testCaseId: string,
    metadata?: any
  ): Promise<void> {
    // Default implementation adds a comment to the issue
    const comment = `Linked to test case: ${testCaseId}${metadata ? "\nMetadata: " + JSON.stringify(metadata) : ""}`;
    await this.addComment(issueId, comment);
  }

  /**
   * Add a comment to an issue (should be implemented by adapters that support it)
   */
  protected async addComment(
    _issueId: string,
    _comment: string
  ): Promise<void> {
    throw new Error("Adding comments is not supported by this adapter");
  }

  /**
   * Sync issue data from the external system
   */
  async syncIssue(issueId: string): Promise<IssueData> {
    return this.getIssue(issueId);
  }

  /**
   * Apply rate limiting
   */
  protected async applyRateLimit(): Promise<void> {
    const now = Date.now();
    const timeSinceLastRequest = now - this.lastRequestTime;

    if (timeSinceLastRequest < this.rateLimitDelay) {
      const delay = this.rateLimitDelay - timeSinceLastRequest;
      await this.sleep(delay);
    }

    this.lastRequestTime = Date.now();
  }

  /**
   * Execute request with retry logic
   */
  protected async executeWithRetry<T>(
    operation: () => Promise<T>,
    retries: number = this.maxRetries
  ): Promise<T> {
    let lastError: Error | undefined;

    for (let i = 0; i <= retries; i++) {
      try {
        await this.applyRateLimit();
        return await operation();
      } catch (error) {
        lastError = error as Error;

        const status = this.parseStatusFromError(lastError);
        // 408/429 are the transient 4xx: the server asked for a retry.
        // Every other 4xx is permanent.
        const rateLimited = status === 429 || status === 408;
        if (status !== null && status >= 400 && status < 500 && !rateLimited) {
          throw lastError;
        }

        const retryAfterMs =
          lastError instanceof HttpStatusError
            ? lastError.retryAfterMs
            : undefined;
        // A Retry-After beyond the in-band cap cannot reset before the
        // attempts run out — retrying into a closed window just burns them.
        if (
          rateLimited &&
          retryAfterMs !== undefined &&
          retryAfterMs > this.maxRetryAfterMs
        ) {
          throw lastError;
        }

        if (i < retries) {
          const delay =
            rateLimited && retryAfterMs !== undefined
              ? retryAfterMs
              : this.retryDelay * Math.pow(2, i); // Exponential backoff
          console.warn(`Request failed, retrying in ${delay}ms...`, error);
          await this.sleep(delay);
        }
      }
    }

    throw lastError || new Error("Operation failed after retries");
  }

  /**
   * Parse the HTTP status from a makeRequest() error.
   * makeRequest throws `new Error('HTTP ${status}: ${errorText}')` on non-2xx,
   * so a regex pulls the status back out for fail-soft log-level routing.
   * Returns null for non-HTTP errors (network, abort, malformed message).
   */
  protected parseStatusFromError(error: unknown): number | null {
    if (error instanceof Error) {
      const match = error.message.match(/^HTTP (\d+):/);
      if (match) return parseInt(match[1], 10);
    }
    return null;
  }

  /**
   * Sleep for specified milliseconds
   */
  protected sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Authentication headers for the current authData, per provider. Shared
   * by makeRequest (JSON) and makeBinaryRequest (bytes).
   */
  protected buildAuthHeaders(): Record<string, string> {
    if (!this.authData) {
      throw new Error("Not authenticated");
    }

    const headers: Record<string, string> = {};

    switch (this.authData.type) {
      case "oauth":
        // ClickUp does not use the "Bearer" prefix on its Authorization
        // header for OAuth access tokens.
        headers["Authorization"] =
          this.config.provider === "CLICKUP"
            ? this.authData.accessToken!
            : `Bearer ${this.authData.accessToken}`;
        break;
      case "api_key":
        // Some APIs use Authorization header with token prefix
        if (this.authData.apiKey) {
          if (this.config.provider === "AZURE_DEVOPS") {
            // Azure DevOps uses Basic auth with PAT
            const credentials = Buffer.from(
              `:${this.authData.apiKey}`
            ).toString("base64");
            headers["Authorization"] = `Basic ${credentials}`;
          } else if (this.config.provider === "GITHUB") {
            // GitHub: token prefix works with both classic and fine-grained PATs
            headers["Authorization"] = `token ${this.authData.apiKey}`;
          } else if (this.config.provider === "GITLAB") {
            // GitLab: PRIVATE-TOKEN header for PAT authentication
            headers["PRIVATE-TOKEN"] = this.authData.apiKey;
          } else if (this.config.provider === "GITEA") {
            // Gitea: Authorization: token <pat>
            headers["Authorization"] = `token ${this.authData.apiKey}`;
          } else if (this.config.provider === "REDMINE") {
            // Redmine authenticates the REST API with the user's API key
            headers["X-Redmine-API-Key"] = this.authData.apiKey;
          } else if (this.config.provider === "MANTISBT") {
            // MantisBT sends the raw API token in the Authorization header
            // (no "Bearer"/"token" prefix).
            headers["Authorization"] = this.authData.apiKey;
          } else if (this.config.provider === "OPENPROJECT") {
            // OpenProject takes a user's API token as a Bearer token
            headers["Authorization"] = `Bearer ${this.authData.apiKey}`;
          } else {
            // Default to X-API-Key header
            headers["X-API-Key"] = this.authData.apiKey;
          }
        }
        break;
      case "basic": {
        const credentials = Buffer.from(
          `${this.authData.username}:${this.authData.password}`
        ).toString("base64");
        headers["Authorization"] = `Basic ${credentials}`;
        break;
      }
    }

    return headers;
  }

  /**
   * Make HTTP request with authentication headers
   */
  protected async makeRequest<T>(
    url: string,
    options: RequestInit = {}
  ): Promise<T> {
    if (!this.authData) {
      throw new Error("Not authenticated");
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...((options.headers as Record<string, string>) || {}),
      ...this.buildAuthHeaders(),
    };

    // A FormData body must let fetch set the multipart boundary itself — a
    // preset JSON Content-Type would corrupt the upload.
    if (options.body instanceof FormData) {
      delete headers["Content-Type"];
    }

    try {
      // The status check lives inside the retried operation so retryable
      // statuses (408/429/5xx) actually reach executeWithRetry's loop — a
      // resolved non-2xx Response would otherwise bypass it entirely.
      const response = await this.executeWithRetry(async () => {
        const controller = new AbortController();
        const timeoutId = setTimeout(
          () => controller.abort(),
          this.requestTimeout
        );
        try {
          const res = await trackerFetch(url, {
            ...options,
            headers,
            signal: controller.signal,
          });
          if (!res.ok) {
            const errorText = await res.text();
            // Retry-After is only consulted for the retryable-4xx pair, so
            // permanent-failure paths never depend on the headers object.
            const retryAfterMs =
              res.status === 429 || res.status === 408
                ? parseRetryAfterMs(res.headers.get("Retry-After"))
                : undefined;
            throw new HttpStatusError(res.status, errorText, retryAfterMs);
          }
          return res;
        } finally {
          clearTimeout(timeoutId);
        }
      });

      // Some APIs answer successful mutations with an empty body (e.g. Redmine
      // returns 204 No Content on issue update). Calling response.json() on an
      // empty body throws, so short-circuit those to undefined.
      if (response.status === 204) {
        return undefined as T;
      }

      return response.json();
    } catch (error: any) {
      // Provide a clear error message for timeout
      if (error.name === "AbortError") {
        throw new Error(
          `Request timeout after ${this.requestTimeout}ms: ${url}`
        );
      }

      throw error;
    }
  }

  /**
   * Authenticated GET returning raw bytes (attachment downloads).
   * `makeRequest` always parses JSON so it cannot serve binary content.
   *
   * `maxBytes` is a hard cap enforced twice: via Content-Length before the
   * body is read, and on the actual buffer afterwards (servers may omit or
   * understate Content-Length). Redirects are followed by fetch; Node's
   * fetch drops the Authorization header on cross-origin redirects, which
   * is exactly right for the providers that 302 to pre-signed CDN URLs
   * (Jira Cloud media).
   */
  protected async makeBinaryRequest(
    url: string,
    maxBytes: number
  ): Promise<{ buffer: Buffer; contentType?: string }> {
    // Auth comes from buildAuthHeaders(), which throws when unauthenticated
    // — subclasses with their own auth state (Jira's API-key mode) override
    // it rather than this method.
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.requestTimeout);
    try {
      const response = await trackerFetch(url, {
        headers: this.buildAuthHeaders(),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${await response.text()}`);
      }

      const declaredLength = Number(response.headers.get("content-length"));
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        throw new Error(
          `Binary response too large: ${declaredLength} bytes (max ${maxBytes})`
        );
      }

      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.byteLength > maxBytes) {
        throw new Error(
          `Binary response too large: ${buffer.byteLength} bytes (max ${maxBytes})`
        );
      }

      return {
        buffer,
        contentType:
          response.headers.get("content-type")?.split(";")[0]?.trim() ||
          undefined,
      };
    } catch (error: any) {
      if (error.name === "AbortError") {
        throw new Error(
          `Request timeout after ${this.requestTimeout}ms: ${url}`
        );
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Build full URL from base URL and path
   */
  protected buildUrl(path: string): string {
    const baseUrl = this.authData?.baseUrl || this.config.baseUrl;
    if (!baseUrl) {
      throw new Error("Base URL not configured");
    }

    // Ensure base URL doesn't end with slash and path starts with slash
    const cleanBaseUrl = baseUrl.replace(/\/$/, "");
    const cleanPath = path.startsWith("/") ? path : `/${path}`;

    return `${cleanBaseUrl}${cleanPath}`;
  }

  /**
   * Default implementation for webhook registration (not supported by default)
   */
  async registerWebhook?(
    _url: string,
    _events: string[],
    _secret?: string
  ): Promise<WebhookData> {
    throw new Error("Webhook registration is not supported by this adapter");
  }

  /**
   * Default implementation for webhook unregistration
   */
  async unregisterWebhook?(_webhookId: string): Promise<void> {
    throw new Error("Webhook unregistration is not supported by this adapter");
  }

  /**
   * Default implementation for webhook processing
   */
  async processWebhook?(_payload: any, _signature?: string): Promise<void> {
    throw new Error("Webhook processing is not supported by this adapter");
  }

  /**
   * Get field mappings (can be overridden by adapters)
   */
  getFieldMappings?(): FieldMapping[] {
    return [];
  }

  /**
   * Validate configuration (can be overridden by adapters)
   */
  async validateConfiguration?(): Promise<{
    valid: boolean;
    errors?: string[];
  }> {
    const errors: string[] = [];

    if (!this.authData) {
      errors.push("No authentication data provided");
    }

    if (!this.config.baseUrl && !this.authData?.baseUrl) {
      errors.push("Base URL is required");
    }

    return {
      valid: errors.length === 0,
      errors: errors.length > 0 ? errors : undefined,
    };
  }
}
