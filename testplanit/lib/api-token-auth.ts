/**
 * API Token Authentication
 *
 * Provides authentication for API requests using Bearer tokens.
 * This is used by API routes to authenticate external API access.
 */

import { NextRequest } from "next/server";
import {
  getCachedTokenInfo,
  invalidateApiTokenCache,
  setCachedTokenInfo,
} from "./api-token-cache";
import { hashToken, isValidTokenFormat } from "./api-tokens";
import { enrichFromApiAuth } from "./auditContextWrappers";
import { baseDb } from "./db";

// Re-export so callers that previously imported from api-token-auth keep working.
export { invalidateApiTokenCache };

export interface ApiTokenAuthResult {
  /** Whether authentication was successful */
  authenticated: boolean;
  /** The authenticated user ID (if successful) */
  userId?: string;
  /** The user's display name/email, for audit-frame attribution */
  userName?: string;
  userEmail?: string;
  /** The user's access level */
  access?: string;
  /** Token scopes (empty array means full access based on user permissions) */
  scopes?: string[];
  /** Error message (if authentication failed) */
  error?: string;
  /** Error code for programmatic handling */
  errorCode?:
    | "NO_TOKEN"
    | "INVALID_FORMAT"
    | "INVALID_TOKEN"
    | "EXPIRED_TOKEN"
    | "INACTIVE_TOKEN"
    | "INACTIVE_USER"
    | "API_ACCESS_DISABLED"
    | "READ_ONLY_TOKEN";
}

/**
 * HTTP methods that mutate state. Used by `authenticateApiTokenForMethod`
 * to gate `mode:read` tokens. Set + uppercase letters because Next.js
 * NextRequest.method is always uppercase.
 */
const WRITE_HTTP_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Returns true when the token's scopes narrow it to read-only operations.
 * Recognized scope tag: `mode:read` (see schema.zmodel + packages/mcp-server/README.md).
 */
export function isReadOnly(scopes: string[] | undefined): boolean {
  return Boolean(scopes?.includes("mode:read"));
}

/**
 * Returns true when the token's scopes mark it as MCP-attributable.
 * Recognized scope tag: `client:mcp` (see schema.zmodel + packages/mcp-server/README.md).
 */
export function isMcpClient(scopes: string[] | undefined): boolean {
  return Boolean(scopes?.includes("client:mcp"));
}

/**
 * Extract Bearer token from Authorization header
 */
export function extractBearerToken(request: NextRequest): string | null {
  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return null;
  }
  return authHeader.substring(7).trim();
}

/**
 * Authenticate an API request using Bearer token
 *
 * @param request - The Next.js request object
 * @returns Authentication result with user info or error
 */
type TokenOwnerState = {
  access: string;
  isActive: boolean;
  isDeleted: boolean;
  isApi: boolean;
};

/**
 * Why a token's owner may not use it, or null when they may: the account has
 * to be active, to have API access switched on, and to have a system access
 * level.
 */
function refuseTokenOwner(
  owner: TokenOwnerState | null | undefined
): ApiTokenAuthResult | null {
  if (!owner || !owner.isActive || owner.isDeleted) {
    return {
      authenticated: false,
      error: "User account is inactive",
      errorCode: "INACTIVE_USER",
    };
  }
  if (!owner.isApi) {
    return {
      authenticated: false,
      error: "API access is disabled for this user",
      errorCode: "API_ACCESS_DISABLED",
    };
  }
  if (owner.access === "NONE") {
    return {
      authenticated: false,
      error: "User account has no access",
      errorCode: "INACTIVE_USER",
    };
  }
  return null;
}

const TOKEN_OWNER_STATE = {
  access: true,
  isActive: true,
  isDeleted: true,
  isApi: true,
} as const;

export async function authenticateApiToken(
  request: NextRequest
): Promise<ApiTokenAuthResult> {
  const token = extractBearerToken(request);

  if (!token) {
    return {
      authenticated: false,
      error: "No Bearer token provided",
      errorCode: "NO_TOKEN",
    };
  }

  if (!isValidTokenFormat(token)) {
    return {
      authenticated: false,
      error: "Invalid token format",
      errorCode: "INVALID_FORMAT",
    };
  }

  // Hash the token to look up in database/cache
  const tokenHash = hashToken(token);

  // Fast path: cached lookup (saves a DB query per request under load).
  const cached = await getCachedTokenInfo(tokenHash);
  if (cached) {
    // Revalidate expiration inline (clock may have advanced since we cached).
    if (cached.expiresAt && new Date(cached.expiresAt) < new Date()) {
      await invalidateApiTokenCache(tokenHash);
      return {
        authenticated: false,
        error: "API token has expired",
        errorCode: "EXPIRED_TOKEN",
      };
    }

    // The token lookup is cached; the owner's state is read every time, so
    // a deactivated, deleted or demoted account loses its tokens at once.
    const owner = await baseDb.user.findUnique({
      where: { id: cached.userId },
      select: TOKEN_OWNER_STATE,
    });
    const refusal = refuseTokenOwner(owner);
    if (refusal) {
      await invalidateApiTokenCache(tokenHash);
      return refusal;
    }

    // Update lastUsedAt asynchronously, same as the slow path.
    const clientIp =
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      request.headers.get("x-real-ip") ||
      "unknown";
    baseDb.apiToken
      .update({
        where: { id: cached.tokenId },
        data: { lastUsedAt: new Date(), lastUsedIp: clientIp },
      })
      .catch((err) => {
        console.error("Failed to update API token last used:", err);
      });

    return {
      authenticated: true,
      userId: cached.userId,
      userName: cached.userName ?? undefined,
      userEmail: cached.userEmail ?? undefined,
      access: owner!.access,
      scopes: cached.scopes,
    };
  }

  // Slow path: DB lookup, validate everything, populate cache on success.
  const apiToken = await baseDb.apiToken.findUnique({
    where: { token: tokenHash },
    include: {
      user: {
        select: {
          id: true,
          name: true,
          email: true,
          access: true,
          isActive: true,
          isDeleted: true,
          isApi: true,
        },
      },
    },
  });

  if (!apiToken) {
    return {
      authenticated: false,
      error: "Invalid API token",
      errorCode: "INVALID_TOKEN",
    };
  }

  // Check if token is active
  if (!apiToken.isActive) {
    return {
      authenticated: false,
      error: "API token has been revoked",
      errorCode: "INACTIVE_TOKEN",
    };
  }

  // Check if token has expired
  if (apiToken.expiresAt && apiToken.expiresAt < new Date()) {
    return {
      authenticated: false,
      error: "API token has expired",
      errorCode: "EXPIRED_TOKEN",
    };
  }

  // The owner has to be active, have API access and a system access level.
  const ownerRefusal = refuseTokenOwner(apiToken.user);
  if (ownerRefusal) return ownerRefusal;

  // Cache the successful lookup for subsequent requests.
  await setCachedTokenInfo(tokenHash, {
    tokenId: apiToken.id,
    userId: apiToken.userId,
    userAccess: apiToken.user.access ?? null,
    userName: apiToken.user.name ?? null,
    userEmail: apiToken.user.email ?? null,
    scopes: apiToken.scopes,
    expiresAt: apiToken.expiresAt ? apiToken.expiresAt.toISOString() : null,
  });

  // Update last used timestamp (async, don't block the response)
  const clientIp =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "unknown";

  baseDb.apiToken
    .update({
      where: { id: apiToken.id },
      data: {
        lastUsedAt: new Date(),
        lastUsedIp: clientIp,
      },
    })
    .catch((err) => {
      console.error("Failed to update API token last used:", err);
    });

  return {
    authenticated: true,
    userId: apiToken.userId,
    userName: apiToken.user.name ?? undefined,
    userEmail: apiToken.user.email ?? undefined,
    access: apiToken.user.access,
    scopes: apiToken.scopes,
  };
}

/**
 * Whether `token` belongs to an active, unexpired API token of an active user
 * with API access. The proxy counts only these against the API rate limit, so
 * requests with made-up tokens cannot use up the instance's quota.
 */
export async function isLiveApiToken(token: string): Promise<boolean> {
  if (!isValidTokenFormat(token)) return false;
  const tokenHash = hashToken(token);

  const cached = await getCachedTokenInfo(tokenHash);
  if (cached) {
    return !cached.expiresAt || new Date(cached.expiresAt) >= new Date();
  }

  const apiToken = await baseDb.apiToken.findUnique({
    where: { token: tokenHash },
    select: {
      isActive: true,
      expiresAt: true,
      user: { select: TOKEN_OWNER_STATE },
    },
  });
  return (
    !!apiToken &&
    apiToken.isActive &&
    (!apiToken.expiresAt || apiToken.expiresAt >= new Date()) &&
    refuseTokenOwner(apiToken.user) === null
  );
}

/**
 * Check if a request has a Bearer token (without validating it)
 * Used by middleware to detect API token requests
 */
export function hasBearerToken(request: NextRequest): boolean {
  const authHeader = request.headers.get("authorization");
  return authHeader?.startsWith("Bearer tpi_") ?? false;
}

export interface AuthenticatedUser {
  userId: string;
  access?: string | null;
}

/**
 * Authenticate a request using session first, falling back to API token.
 *
 * Use this in custom API routes that need to support both browser sessions
 * and programmatic API token access (CI/CD, load testing, external tools).
 * A `mode:read` token is rejected on write methods (POST/PUT/PATCH/DELETE)
 * with `errorCode: "READ_ONLY_TOKEN"` and `status: 403`, unless the caller
 * passes `{ readOperation: true }` for a POST that only reads.
 *
 * @param request - The Next.js request object (needed for API token extraction)
 * @param session - The result of getServerSession(authOptions) or getServerAuthSession()
 * @returns The authenticated user info, or null if neither auth method succeeds
 */
export async function authenticateRequest(
  request: NextRequest,
  session: {
    user?: { id?: string; access?: string | null; [key: string]: unknown };
  } | null,
  opts: {
    /**
     * The route reads data even though it is reached with a write HTTP
     * method (report-builder POSTs carry their filters in the body). A
     * `mode:read` token is then accepted regardless of the method.
     */
    readOperation?: boolean;
  } = {}
): Promise<
  | { authenticated: true; user: AuthenticatedUser }
  | { authenticated: false; error: string; errorCode?: string; status: number }
> {
  // Try session auth first
  if (session?.user?.id) {
    return {
      authenticated: true,
      user: { userId: session.user.id, access: session.user.access },
    };
  }

  // Fall back to API token
  const token = extractBearerToken(request);
  if (!token) {
    return {
      authenticated: false,
      error: "Unauthorized",
      status: 401,
    };
  }

  const apiAuth = opts.readOperation
    ? await authenticateApiToken(request)
    : await authenticateApiTokenForMethod(request);
  if (!apiAuth.authenticated) {
    // READ_ONLY_TOKEN is a permissions failure (the token is valid; the
    // write is forbidden), not an authentication failure — map to 403.
    return {
      authenticated: false,
      error: apiAuth.error ?? "Unauthorized",
      errorCode: apiAuth.errorCode,
      status: apiAuth.errorCode === "READ_ONLY_TOKEN" ? 403 : 401,
    };
  }

  // Attribute downstream audit hooks to the token's user (no-op outside an
  // audit frame).
  enrichFromApiAuth({
    userId: apiAuth.userId!,
    userEmail: apiAuth.userEmail,
    userName: apiAuth.userName,
    scopes: apiAuth.scopes,
  });

  return {
    authenticated: true,
    user: { userId: apiAuth.userId!, access: apiAuth.access },
  };
}

/**
 * Authenticate an API request using a Bearer token, then enforce
 * `mode:read` against the request's HTTP method.
 *
 * Wraps `authenticateApiToken`: if the underlying call fails, the original
 * errorCode is returned unchanged (so an `INVALID_TOKEN` is never masked
 * as `READ_ONLY_TOKEN` — see T-05-01). On a successful auth, write-method
 * requests (POST/PUT/PATCH/DELETE) made with a `mode:read` token are
 * rejected with `errorCode: "READ_ONLY_TOKEN"`. Reads pass through.
 *
 * Used by mutation routes; non-mutation routes can keep calling
 * `authenticateApiToken` directly.
 */
export async function authenticateApiTokenForMethod(
  request: NextRequest
): Promise<ApiTokenAuthResult> {
  const result = await authenticateApiToken(request);
  if (!result.authenticated) {
    return result;
  }

  if (WRITE_HTTP_METHODS.has(request.method) && isReadOnly(result.scopes)) {
    // Note: error message intentionally does NOT echo the raw token (T-05-06).
    return {
      authenticated: false,
      error: "Token is read-only; write operations are not permitted.",
      errorCode: "READ_ONLY_TOKEN",
    };
  }

  return result;
}
