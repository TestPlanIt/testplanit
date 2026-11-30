/**
 * Abstract base class for git repository file-listing adapters.
 * Used for fetching repository file trees for AI context assembly.
 * Does NOT extend BaseAdapter (which is for issue tracking, not git file fetching).
 */

import {
  assertSsrfSafeResolved,
  createPinnedDispatcher,
  isSsrfSafe,
} from "~/utils/ssrf";
import { getAllowedPrivateHosts } from "~/lib/utils/ssrf";
import {
  computeLocalCompare,
  looksBinaryPath,
  type LocalCompareChange,
  type LocalCompareResult,
} from "../diff/localDiff";

export interface RepoFileEntry {
  path: string;
  size: number; // bytes; 0 if provider doesn't return size
  type: "file";
}

export interface TestConnectionResult {
  success: boolean;
  error?: string;
  defaultBranch?: string;
}

export interface ListFilesResult {
  files: RepoFileEntry[];
  truncated?: boolean; // true if provider returned incomplete results (GitHub limit)
}

export interface ArchiveTree {
  /** Every file in the archive (repo-relative paths; `size` is 0 — resolve it
   * from the decompressed content when needed). */
  files: RepoFileEntry[];
  /** Decompress the contents of the given paths (a subset of `files`). */
  getContents(wantedPaths: Set<string>): Promise<Map<string, string>>;
}

export interface RepoBranch {
  name: string;
  sha: string;
  isDefault: boolean;
  protected?: boolean;
}

/** Most branches `listBranches` returns; longer lists are searched instead. */
export const MAX_BRANCHES = 500;
/** Most branches one `searchBranches` call returns. */
export const BRANCH_SEARCH_LIMIT = 100;

/** A branch name as a URL path, one encoded segment per slash. */
export function encodeBranchPath(name: string): string {
  return name.split("/").map(encodeURIComponent).join("/");
}

export interface RepoCommit {
  sha: string;
  shortSha: string;
  message: string;
  authorName: string;
  authorEmail?: string;
  /** ISO 8601 */
  authoredAt: string;
  parents: string[];
  url?: string;
}

export interface ListCommitsOptions {
  page?: number;
  perPage?: number;
  path?: string;
}

export interface ListCommitsResult {
  commits: RepoCommit[];
  hasMore: boolean;
}

export type PullRequestState = "open" | "merged" | "closed";

export interface RepoPullRequest {
  /** Provider-visible number, or the id where a provider has no number. */
  number: number;
  title: string;
  state: PullRequestState;
  authorName?: string;
  sourceBranch: string;
  targetBranch: string;
  /**
   * Head and base commits. A provider that does not return the base in its
   * list call leaves `baseSha` unset; callers fall back to `targetBranch`,
   * which the compare route resolves like any other ref.
   */
  headSha?: string;
  baseSha?: string;
  url?: string;
  /** ISO 8601 */
  updatedAt?: string;
}

export interface ListPullRequestsOptions {
  /** Defaults to "all"; the picker filters client-side from there. */
  state?: PullRequestState | "all";
  page?: number;
  perPage?: number;
  /** Free text the provider matches against the title, where it supports it. */
  search?: string;
}

export interface ListPullRequestsResult {
  pullRequests: RepoPullRequest[];
  hasMore: boolean;
}

/**
 * A pull request named by a commit lookup. Separate from RepoPullRequest
 * because the per-commit endpoints return neither state nor branches.
 */
export interface RepoPullRequestRef {
  number: number;
  title: string;
  url: string | null;
  /** ISO 8601, where the provider returns it. */
  mergedAt?: string;
}

/** Thrown by adapters whose provider has no pull request concept. */
export class PullRequestsUnsupportedError extends Error {
  constructor(provider: string) {
    super(`${provider} does not support pull requests`);
    this.name = "PullRequestsUnsupportedError";
  }
}

export type ChangedFileStatus = "added" | "modified" | "deleted" | "renamed";

export interface ChangedFile {
  path: string;
  previousPath?: string;
  status: ChangedFileStatus;
  additions: number;
  deletions: number;
  /** Unified diff body for this file, starting at the first hunk. Absent when
   * the file is binary or the patch exceeded a cap. */
  patch?: string;
  patchTruncated?: boolean;
  isBinary: boolean;
}

export interface CompareOptions {
  maxFiles?: number;
  maxFilesWithPatch?: number;
  maxPatchBytesPerFile?: number;
  maxTotalPatchBytes?: number;
  maxCommits?: number;
}

export interface CompareResult {
  baseSha: string;
  headSha: string;
  files: ChangedFile[];
  commits: RepoCommit[];
  /** True when any cap (ours or the provider's) cut the result short. */
  truncated: boolean;
  totalFiles?: number;
  aheadBy?: number;
  behindBy?: number;
}

export abstract class GitRepoAdapter {
  protected rateLimitDelay: number = 500; // ms between requests (baseline)
  protected lastRequestTime: number = 0;
  protected maxRetries: number = 3;
  protected retryDelay: number = 1000;
  protected requestTimeout: number = 30000; // 30 seconds
  // Archive downloads transfer the whole tree in one request and can be large,
  // so they get a longer ceiling than per-call API requests.
  protected archiveTimeout: number = 120000; // 2 minutes
  // Longest a single request will block waiting out a rate-limit window before
  // giving up. Brief/secondary limits (short reset) are absorbed transparently;
  // primary limits (reset minutes away) fail fast with an actionable message
  // rather than hanging an interactive request for minutes.
  protected maxRateLimitWaitMs: number = 15_000;

  // Populated from response headers to drive adaptive throttling
  private rateLimitRemaining: number | null = null;
  private rateLimitResetAt: number | null = null; // Unix seconds

  /**
   * Optional hook fired just before sleeping to wait out a rate limit. Lets a
   * caller (e.g. the preview SSE stream) surface "retrying in Ns" progress to
   * the user instead of leaving them on a silent spinner.
   */
  onRateLimitWait?: (waitSeconds: number, attempt: number) => void;

  /**
   * Seconds until the rate-limit window resets (from server headers).
   * Returns 0 if unknown or already reset.
   */
  get retryAfterSeconds(): number {
    if (!this.rateLimitResetAt) return 0;
    return Math.max(0, this.rateLimitResetAt - Math.floor(Date.now() / 1000));
  }

  /**
   * List all files in the repository for a given branch.
   * Returns paths and sizes only — no file content.
   */
  abstract listAllFiles(branch: string): Promise<ListFilesResult>;

  /**
   * List files scoped to specific base paths. Falls back to full listing
   * for providers that don't support path-scoped queries.
   * @param onProgress Optional callback invoked after each API page with the running file count.
   */
  async listFilesInPaths(
    branch: string,
    _basePaths: string[],
    _onProgress?: (filesFound: number) => void,
    _maxDepthByPath?: Record<string, number>
  ): Promise<ListFilesResult> {
    // Default: ignore basePaths and list everything.
    // Subclasses (e.g. Bitbucket) override for path-scoped listing.
    return this.listAllFiles(branch);
  }

  /**
   * Get the repository's default branch name.
   */
  abstract getDefaultBranch(): Promise<string>;

  /**
   * Test the connection with the provided credentials.
   * Should make a minimal authenticated API call.
   */
  abstract testConnection(): Promise<TestConnectionResult>;

  /**
   * Fetch raw text content of a single file at the given path and branch.
   */
  abstract getFileContent(path: string, branch: string): Promise<string>;

  /** Branches of the repository, at most MAX_BRANCHES of them. */
  abstract listBranches(): Promise<RepoBranch[]>;

  /**
   * Branches whose name matches `query`, asked of the provider so that a
   * repository with more branches than `listBranches` returns can still be
   * searched. Providers without a name filter fall back to an exact lookup
   * and a bounded scan. Never more than `limit` results.
   */
  async searchBranches(
    query: string,
    limit: number = BRANCH_SEARCH_LIMIT
  ): Promise<RepoBranch[]> {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const branches = await this.listBranches();
    return branches
      .filter((branch) => branch.name.toLowerCase().includes(needle))
      .slice(0, limit);
  }

  /** True for the error `makeRequest` throws on an HTTP 404. */
  protected isNotFoundError(err: unknown): boolean {
    return err instanceof Error && /^HTTP 404\b/.test(err.message);
  }

  /**
   * Commits reachable from `ref` (branch, tag, or sha), newest first.
   * `path` restricts the log to commits touching that path.
   */
  abstract listCommits(
    ref: string,
    opts?: ListCommitsOptions
  ): Promise<ListCommitsResult>;

  /**
   * Files changed between two commits (base..head), with per-file patches
   * where the provider exposes them or the local fallback can compute them.
   */
  abstract compareCommits(
    baseSha: string,
    headSha: string,
    opts?: CompareOptions
  ): Promise<CompareResult>;

  /**
   * Where two refs diverged, or null when the provider cannot say.
   *
   * A pull request is judged from this point, not from the target branch tip,
   * so the diff describes what the branch did rather than also reporting
   * everything that landed on the target meanwhile, in reverse. Comparing two
   * commits chosen by hand stays a direct comparison, which is the question
   * that mode asks.
   */
  async getMergeBase(
    _baseRef: string,
    _headRef: string
  ): Promise<string | null> {
    return null;
  }

  /**
   * Pull requests, newest first. Concrete rather than abstract so a provider
   * that grows support only adds an override, and the UI can ask whether the
   * mode is offered at all.
   */
  async listPullRequests(
    _opts?: ListPullRequestsOptions
  ): Promise<ListPullRequestsResult> {
    throw new PullRequestsUnsupportedError(this.constructor.name);
  }

  /**
   * The pull requests a commit was merged through, where the provider
   * indexes that. A commit no pull request contains returns `[]`.
   */
  async pullRequestsForCommit(_sha: string): Promise<RepoPullRequestRef[]> {
    throw new PullRequestsUnsupportedError(this.constructor.name);
  }

  /**
   * File content at an exact commit. Defaults to getFileContent, which every
   * provider accepts a sha for except Azure DevOps (it overrides this).
   */
  async getFileContentAtCommit(path: string, sha: string): Promise<string> {
    return this.getFileContent(path, sha);
  }

  protected isSha(ref: string): boolean {
    return /^[0-9a-f]{7,40}$/i.test(ref);
  }

  /**
   * A repository path for a URL path, one segment at a time. A ".." segment
   * cannot be encoded (URLs resolve "%2e%2e" as ".." too), so it is refused.
   */
  protected encodeRepoPath(path: string): string {
    return path
      .split("/")
      .map((segment) => {
        if (segment === "..") {
          throw new Error(`Invalid repository path: ${path}`);
        }
        return encodeURIComponent(segment);
      })
      .join("/");
  }

  /**
   * Shared fallback for providers whose compare endpoint returns changed paths
   * but no patch text: fetch both sides of each file and diff locally.
   */
  protected async computeLocalCompare(
    baseSha: string,
    headSha: string,
    changes: LocalCompareChange[],
    opts: CompareOptions = {}
  ): Promise<LocalCompareResult> {
    // A caller that wants no patches wants only the changed paths, which the
    // provider already listed; skip the per-file content fetches entirely.
    if (opts.maxFilesWithPatch === 0) {
      return {
        files: changes.map((change) => ({
          path: change.path,
          ...(change.previousPath ? { previousPath: change.previousPath } : {}),
          status: change.status,
          additions: 0,
          deletions: 0,
          isBinary: looksBinaryPath(change.path),
        })),
        truncated: false,
      };
    }
    return computeLocalCompare(
      {
        getFileContentAtCommit: (path, sha) =>
          this.getFileContentAtCommit(path, sha),
      },
      baseSha,
      headSha,
      changes,
      { maxPatchBytesPerFile: opts.maxPatchBytesPerFile }
    );
  }

  /**
   * HTTP request with timeout via AbortController.
   * Throws on non-2xx status codes.
   */
  protected async makeRequest<T>(
    url: string,
    options: RequestInit = {}
  ): Promise<T> {
    await this.applyRateLimit();

    return this.executeWithRetry(async () => {
      const controller = new AbortController();
      const timeoutId = setTimeout(
        () => controller.abort(),
        this.requestTimeout
      );

      try {
        const safeUrl = this.sanitizeUrl(url);
        // Resolve DNS, verify the IP is not private, and pin the connection
        // to it so DNS cannot rebind between the check and the request.
        const pinnedIp = await assertSsrfSafeResolved(safeUrl);
        const dispatcher = pinnedIp
          ? createPinnedDispatcher(pinnedIp)
          : undefined;
        const init: RequestInit & { dispatcher?: unknown } = {
          ...options,
          signal: controller.signal,
          redirect: "manual", // prevent redirect-based SSRF bypass
        };
        if (dispatcher) init.dispatcher = dispatcher;
        const response = await fetch(safeUrl, init);
        // Graceful close: undici lets the in-flight response finish, so the
        // body stays readable.
        dispatcher?.close().catch(() => {});

        // If the server redirects, validate the target before following
        if (response.status >= 300 && response.status < 400) {
          return this.followSafeRedirect<T>(
            response,
            options,
            controller.signal,
            "json"
          );
        }

        // Track rate limit state from response headers for adaptive throttling
        this.trackRateLimitHeaders(response);
        const remaining = response.headers.get("X-RateLimit-Remaining");
        const reset = response.headers.get("X-RateLimit-Reset");
        const retryAfter = response.headers.get("Retry-After");

        if (!response.ok) {
          // Handle rate limiting: 429 is always a rate limit; 403 with
          // exhausted quota is also treated as one.
          const isRateLimited =
            response.status === 429 ||
            (response.status === 403 &&
              (remaining === "0" || retryAfter !== null));

          if (isRateLimited) {
            // Force adaptive throttling to pause until the window resets
            this.rateLimitRemaining = 0;
            if (!this.rateLimitResetAt) {
              // No reset header — default to 60s from now
              this.rateLimitResetAt = Math.floor(Date.now() / 1000) + 60;
            }

            let suffix = "";
            if (retryAfter) {
              const secs = parseInt(retryAfter);
              suffix =
                secs >= 60
                  ? ` Try again in ${Math.ceil(secs / 60)} minute${Math.ceil(secs / 60) !== 1 ? "s" : ""}.`
                  : ` Try again in ${secs} seconds.`;
            } else if (reset) {
              const resetDate = new Date(parseInt(reset) * 1000);
              const minutesLeft = Math.ceil(
                (resetDate.getTime() - Date.now()) / 60_000
              );
              suffix =
                minutesLeft > 0
                  ? ` Try again in ${minutesLeft} minute${minutesLeft !== 1 ? "s" : ""}.`
                  : ` Try again shortly.`;
            } else {
              suffix = " Try again in a few minutes.";
            }
            throw new Error(`Rate limit exceeded.${suffix}`);
          }
          const errorText = await response.text().catch(() => "");
          throw this.httpError(response, errorText);
        }

        // Read as text and parse ourselves so a non-JSON body (e.g. a path that
        // resolves to a file instead of a directory listing) surfaces a clear,
        // actionable error rather than a raw JSON.parse SyntaxError.
        const rawBody = await response.text();
        try {
          return JSON.parse(rawBody) as T;
        } catch {
          const contentType = response.headers.get("content-type") ?? "";
          const preview = rawBody.trim().slice(0, 80);
          throw new Error(
            `Expected a JSON response but received non-JSON content` +
              (contentType ? ` (content-type: ${contentType})` : "") +
              `. This usually means the requested path points to a file ` +
              `rather than a directory listing.` +
              (preview
                ? ` Response began with: ${JSON.stringify(preview)}`
                : "")
          );
        }
      } finally {
        clearTimeout(timeoutId);
      }
    });
  }

  /**
   * Same as makeRequest but returns plain text instead of JSON.
   * Shares the same rate-limit header parsing and retry logic.
   */
  protected async makeTextRequest(
    url: string,
    options: RequestInit = {}
  ): Promise<string> {
    await this.applyRateLimit();

    return this.executeWithRetry(async () => {
      const controller = new AbortController();
      const timeoutId = setTimeout(
        () => controller.abort(),
        this.requestTimeout
      );

      try {
        const safeUrl = this.sanitizeUrl(url);
        // Resolve DNS, verify the IP is not private, and pin the connection
        // to it so DNS cannot rebind between the check and the request.
        const pinnedIp = await assertSsrfSafeResolved(safeUrl);
        const dispatcher = pinnedIp
          ? createPinnedDispatcher(pinnedIp)
          : undefined;
        const init: RequestInit & { dispatcher?: unknown } = {
          ...options,
          signal: controller.signal,
          redirect: "manual", // prevent redirect-based SSRF bypass
        };
        if (dispatcher) init.dispatcher = dispatcher;
        const response = await fetch(safeUrl, init);
        // Graceful close: undici lets the in-flight response finish, so the
        // body stays readable.
        dispatcher?.close().catch(() => {});

        if (response.status >= 300 && response.status < 400) {
          return this.followSafeRedirect<string>(
            response,
            options,
            controller.signal,
            "text"
          );
        }

        // Track rate limit state from response headers
        this.trackRateLimitHeaders(response);
        const remaining = response.headers.get("X-RateLimit-Remaining");
        const retryAfter = response.headers.get("Retry-After");

        if (!response.ok) {
          const isRateLimited =
            response.status === 429 ||
            (response.status === 403 &&
              (remaining === "0" || retryAfter !== null));

          if (isRateLimited) {
            this.rateLimitRemaining = 0;
            if (!this.rateLimitResetAt) {
              this.rateLimitResetAt = Math.floor(Date.now() / 1000) + 60;
            }
            throw new Error(`Rate limit exceeded.`);
          }
          const errorText = await response.text().catch(() => "");
          throw this.httpError(response, errorText);
        }

        return await response.text();
      } finally {
        clearTimeout(timeoutId);
      }
    });
  }

  /**
   * The error for a non-2xx response. Some rejections arrive as a whole HTML
   * page (Bitbucket's 403 on an archive download); its markup tells the reader
   * nothing, so only the status line is kept for those.
   */
  private httpError(response: Response, body: string): Error {
    const detail = /^\s*<(!doctype|html)/i.test(body) ? "" : body.slice(0, 200);
    return new Error(
      `HTTP ${response.status} ${response.statusText}${detail ? `: ${detail}` : ""}`
    );
  }

  /** `headers` without the credential, for a request to another host. */
  private withoutAuthorization(
    headers: HeadersInit | undefined
  ): HeadersInit | undefined {
    if (!headers) return headers;
    const copy = new Headers(headers);
    copy.delete("Authorization");
    return copy;
  }

  /**
   * Download a binary payload (e.g. a repository archive) with the same SSRF +
   * single-redirect + rate-limit handling as the JSON/text requests. Archives
   * can be large and slow, so this uses a longer timeout than API calls.
   */
  protected async makeBinaryRequest(
    url: string,
    options: RequestInit = {}
  ): Promise<Buffer> {
    await this.applyRateLimit();

    return this.executeWithRetry(async () => {
      const controller = new AbortController();
      const timeoutId = setTimeout(
        () => controller.abort(),
        this.archiveTimeout
      );

      try {
        const safeUrl = this.sanitizeUrl(url);
        // Resolve DNS, verify the IP is not private, and pin the connection
        // to it so DNS cannot rebind between the check and the request.
        const pinnedIp = await assertSsrfSafeResolved(safeUrl);
        const dispatcher = pinnedIp
          ? createPinnedDispatcher(pinnedIp)
          : undefined;
        const init: RequestInit & { dispatcher?: unknown } = {
          ...options,
          signal: controller.signal,
          redirect: "manual", // prevent redirect-based SSRF bypass
        };
        if (dispatcher) init.dispatcher = dispatcher;
        const response = await fetch(safeUrl, init);
        // Graceful close: undici lets the in-flight response finish, so the
        // body stays readable.
        dispatcher?.close().catch(() => {});

        if (response.status >= 300 && response.status < 400) {
          return this.followSafeRedirect<Buffer>(
            response,
            options,
            controller.signal,
            "binary"
          );
        }

        this.trackRateLimitHeaders(response);
        const remaining = response.headers.get("X-RateLimit-Remaining");
        const retryAfter = response.headers.get("Retry-After");

        if (!response.ok) {
          const isRateLimited =
            response.status === 429 ||
            (response.status === 403 &&
              (remaining === "0" || retryAfter !== null));
          if (isRateLimited) {
            this.rateLimitRemaining = 0;
            if (!this.rateLimitResetAt) {
              this.rateLimitResetAt = Math.floor(Date.now() / 1000) + 60;
            }
            throw new Error(`Rate limit exceeded.`);
          }
          const errorText = await response.text().catch(() => "");
          throw this.httpError(response, errorText);
        }

        return Buffer.from(await response.arrayBuffer());
      } finally {
        clearTimeout(timeoutId);
      }
    });
  }

  /**
   * Build the single-request archive download for a ref (a zip of the whole
   * tree at that ref). Adapters that support archive download override this;
   * the default returns null so the caller falls back to per-file fetching.
   */
  protected buildArchiveRequest(
    _ref: string
  ): { url: string; headers: Record<string, string> } | null {
    return null;
  }

  /**
   * Whether the provider's archive wraps every entry in a single top-level
   * directory (e.g. `workspace-repo-<hash>/…`). True for GitHub/GitLab/Gitea/
   * Bitbucket; adapters whose archive is rooted at the repo root set this false.
   */
  protected archiveStripsTopDir = true;

  /**
   * Download the repository archive (zip) for `ref` ONCE and expose both the
   * full file list AND lazy content extraction from it — the same idea as
   * `git clone`. This lets the cache refresh derive its file list from the
   * archive it already downloads instead of a slow, rate-limited API tree-walk,
   * then decompress only the path-matched files. Returns null when the adapter
   * doesn't support archive download (caller falls back to the tree-walk +
   * per-file path). Throws on network/rate-limit errors like the other requests.
   */
  async downloadArchiveTree(ref: string): Promise<ArchiveTree | null> {
    const request = this.buildArchiveRequest(ref);
    if (!request) return null;

    const buffer = await this.makeBinaryRequest(request.url, {
      headers: request.headers,
    });
    return this.archiveTreeFromZip(buffer, this.archiveStripsTopDir);
  }

  /**
   * The file list and lazy content extraction for a zip of a repository tree.
   * `stripTopDir` removes the single wrapper directory providers put around
   * every entry.
   */
  protected async archiveTreeFromZip(
    buffer: Buffer,
    stripTopDir: boolean
  ): Promise<ArchiveTree> {
    const JSZip = (await import("jszip")).default;
    const zip = await JSZip.loadAsync(buffer);

    // Enumerate entries cheaply (no decompression) to build the file list.
    // Contents are decompressed lazily, and only for the paths the caller wants.
    const byPath = new Map<
      string,
      { async(type: "string"): Promise<string> }
    >();
    const files: RepoFileEntry[] = [];
    for (const entry of Object.values(zip.files)) {
      if (entry.dir) continue;
      const path = stripTopDir
        ? entry.name.replace(/^[^/]*\//, "")
        : entry.name;
      if (!path) continue;
      files.push({ path, size: 0, type: "file" });
      byPath.set(path, entry);
    }

    return {
      files,
      async getContents(
        wantedPaths: Set<string>
      ): Promise<Map<string, string>> {
        const out = new Map<string, string>();
        await Promise.all(
          [...wantedPaths].map(async (path) => {
            const entry = byPath.get(path);
            if (entry) out.set(path, await entry.async("string"));
          })
        );
        return out;
      },
    };
  }

  /**
   * Bulk-fetch file contents in ONE archive download. Returns path→content,
   * limited to `wantedPaths` when provided. Returns null when the adapter has no
   * archive support (caller falls back to per-file fetching).
   */
  async getAllFileContents(
    ref: string,
    wantedPaths?: Set<string>
  ): Promise<Map<string, string> | null> {
    const tree = await this.downloadArchiveTree(ref);
    if (!tree) return null;
    return tree.getContents(
      wantedPaths ?? new Set(tree.files.map((f) => f.path))
    );
  }

  /**
   * Validate a URL is safe for server-side requests (blocks private/internal addresses).
   * Returns the parsed+normalized URL so callers use the validated value for
   * fetch — this breaks the taint chain for static analysis (CodeQL).
   */
  protected sanitizeUrl(url: string): string {
    const parsed = new URL(url);
    if (!isSsrfSafe(parsed.href)) {
      // Check operator-level allowlist for self-hosted providers (Gitea, etc.)
      const allowedPrivateHosts = getAllowedPrivateHosts();

      if (!allowedPrivateHosts.has(parsed.hostname.toLowerCase())) {
        throw new Error(
          `Request blocked: URL targets a private or internal address. ` +
            `To allow this, add "${parsed.hostname}" to the ALLOWED_PRIVATE_HOSTS environment variable.`
        );
      }
    }
    // new URL() adds a trailing slash to origin-only URLs (e.g. "https://gitlab.com"
    // becomes "https://gitlab.com/"). Preserve the original's trailing-slash behavior
    // so base URLs don't produce double-slashes during path concatenation.
    let result = parsed.href;
    if (!url.endsWith("/") && result.endsWith("/")) {
      result = result.slice(0, -1);
    }
    return result;
  }

  /**
   * Follow a single redirect after validating the Location URL against SSRF rules.
   * Only one hop is allowed — a second redirect throws.
   */
  private async followSafeRedirect<T>(
    response: Response,
    options: RequestInit,
    signal: AbortSignal,
    mode: "json" | "text" | "binary"
  ): Promise<T> {
    const location = response.headers.get("Location");
    if (!location) {
      throw new Error(`Redirect (${response.status}) with no Location header`);
    }

    // Resolve relative redirects against the original request URL
    const redirectUrl = this.sanitizeUrl(new URL(location, response.url).href);
    const pinnedIp = await assertSsrfSafeResolved(redirectUrl);
    const dispatcher = pinnedIp ? createPinnedDispatcher(pinnedIp) : undefined;

    // A hop to another host drops the credential, as fetch's own redirect
    // handling would: a signed download URL (an archive handed off to object
    // storage) authenticates itself and rejects a second Authorization header,
    // and the token must not reach a host it was never issued for.
    const originalOrigin = response.url ? new URL(response.url).origin : null;
    const sameOrigin = new URL(redirectUrl).origin === originalOrigin;
    const redirectInit: RequestInit & { dispatcher?: unknown } = {
      ...options,
      headers: sameOrigin
        ? options.headers
        : this.withoutAuthorization(options.headers),
      signal,
      redirect: "error", // no further redirects
    };
    if (dispatcher) redirectInit.dispatcher = dispatcher;
    const redirectResponse = await fetch(redirectUrl, redirectInit);
    dispatcher?.close().catch(() => {});

    this.trackRateLimitHeaders(redirectResponse);

    if (!redirectResponse.ok) {
      const errorText = await redirectResponse.text().catch(() => "");
      throw this.httpError(redirectResponse, errorText);
    }

    if (mode === "binary") {
      return Buffer.from(await redirectResponse.arrayBuffer()) as T;
    }
    return mode === "json"
      ? ((await redirectResponse.json()) as T)
      : ((await redirectResponse.text()) as T);
  }

  /**
   * Extract rate-limit headers from a response and update internal state.
   */
  private trackRateLimitHeaders(response: Response): void {
    const remaining = response.headers.get("X-RateLimit-Remaining");
    const reset = response.headers.get("X-RateLimit-Reset");
    const retryAfter = response.headers.get("Retry-After");
    if (remaining !== null) this.rateLimitRemaining = parseInt(remaining);
    if (reset !== null) this.rateLimitResetAt = parseInt(reset);
    if (retryAfter !== null)
      this.rateLimitResetAt =
        Math.floor(Date.now() / 1000) + parseInt(retryAfter);
  }

  protected async applyRateLimit(): Promise<void> {
    const now = Date.now();

    // Exponential backoff as remaining budget shrinks.
    // Thresholds double the delay at each step so we naturally slow to a crawl
    // before exhausting the quota rather than slamming the wall at 0.
    let delay = this.rateLimitDelay;
    if (this.rateLimitRemaining !== null) {
      if (this.rateLimitRemaining < 10) {
        // Nearly exhausted — wait until the window resets, but never block
        // longer than maxRateLimitWaitMs. If the reset is further out than
        // that, let the request proceed and surface a fast rate-limit error
        // (handled by executeWithRetry) instead of hanging for minutes.
        const waitMs = this.rateLimitResetAt
          ? this.rateLimitResetAt * 1000 - now
          : 30_000;
        delay = Math.max(
          delay,
          Math.min(waitMs > 0 ? waitMs : 0, this.maxRateLimitWaitMs)
        );
      } else if (this.rateLimitRemaining < 50) {
        delay = Math.max(delay, 8_000);
      } else if (this.rateLimitRemaining < 100) {
        delay = Math.max(delay, 4_000);
      } else if (this.rateLimitRemaining < 200) {
        delay = Math.max(delay, 2_000);
      } else if (this.rateLimitRemaining < 500) {
        delay = Math.max(delay, 1_000);
      }
    }

    const elapsed = now - this.lastRequestTime;
    if (elapsed < delay) {
      await new Promise((r) => setTimeout(r, delay - elapsed));
    }
    this.lastRequestTime = Date.now();
  }

  protected async executeWithRetry<T>(
    fn: () => Promise<T>,
    retriesLeft: number = this.maxRetries,
    attempt: number = 0
  ): Promise<T> {
    try {
      return await fn();
    } catch (err: any) {
      if (retriesLeft <= 0) throw err;
      // Don't retry client errors (4xx) except rate limits
      const isRateLimit = err.message?.includes("Rate limit exceeded");
      if (
        !isRateLimit &&
        err.message?.includes("HTTP 4") &&
        !err.message?.includes("HTTP 429")
      ) {
        throw err;
      }

      let backoff: number;
      if (isRateLimit) {
        // Honor the server's reset window (parsed from Retry-After /
        // X-RateLimit-Reset). The plain exponential backoff is far too short
        // for a real rate limit — retrying after a few seconds just hits the
        // wall again. If the window is further out than we're willing to block
        // this request, don't burn retries: let the actionable "try again in N
        // minutes" error propagate now.
        const resetMs = this.retryAfterSeconds * 1000;
        if (resetMs > this.maxRateLimitWaitMs) throw err;
        backoff = Math.max(resetMs, this.retryDelay * Math.pow(2, attempt));
        this.onRateLimitWait?.(Math.ceil(backoff / 1000), attempt);
      } else {
        backoff = this.retryDelay * Math.pow(2, attempt);
      }
      // Small additive jitter so batched retries don't fire in lockstep
      backoff += Math.floor(Math.random() * 250);
      await new Promise((r) => setTimeout(r, backoff));
      return this.executeWithRetry(fn, retriesLeft - 1, attempt + 1);
    }
  }
}

/**
 * Factory: instantiate the correct GitRepoAdapter for a given provider.
 * credentials and settings shapes match the CodeRepository DB record.
 */
export function createGitRepoAdapter(
  provider: string,
  credentials: Record<string, string>,
  settings: Record<string, string> | null | undefined
): GitRepoAdapter {
  // Import lazily to avoid circular deps — dynamic requires are fine in Node.js/Next.js API routes
  switch (provider) {
    case "GITHUB": {
      const { GitHubRepoAdapter } = require("./GitHubRepoAdapter");
      return new GitHubRepoAdapter(credentials, settings);
    }
    case "GITLAB": {
      const { GitLabRepoAdapter } = require("./GitLabRepoAdapter");
      return new GitLabRepoAdapter(credentials, settings);
    }
    case "BITBUCKET": {
      const { BitbucketRepoAdapter } = require("./BitbucketRepoAdapter");
      return new BitbucketRepoAdapter(credentials, settings);
    }
    case "AZURE_DEVOPS": {
      const { AzureDevOpsRepoAdapter } = require("./AzureDevOpsRepoAdapter");
      return new AzureDevOpsRepoAdapter(credentials, settings);
    }
    case "GITEA": {
      const { GiteaRepoAdapter } = require("./GiteaRepoAdapter");
      return new GiteaRepoAdapter(credentials, settings);
    }
    default:
      throw new Error(`Unknown git provider: ${provider}`);
  }
}
