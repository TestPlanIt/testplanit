/**
 * API Token Cache
 *
 * Short-TTL Valkey cache for successful token lookups. Extracted from
 * api-token-auth.ts so that the Prisma client extensions (in db.ts)
 * can invalidate cache entries on revoke/delete without creating a
 * circular import (db.ts → api-token-auth.ts → db.ts).
 *
 * Cache key:  apiToken:<tokenHash>, or apiToken:<tenantId>:<tokenHash> when
 *             the process serves a tenant
 * Cache TTL:  see API_TOKEN_CACHE_TTL_SECONDS
 */

import { getTenantContext } from "./tenantContext";
import valkeyConnection from "./valkey";

export const API_TOKEN_CACHE_TTL_SECONDS = 30;
export const API_TOKEN_CACHE_PREFIX = "apiToken:";

function cacheKey(tokenHash: string): string {
  const tenantId =
    getTenantContext()?.tenantId || process.env.INSTANCE_TENANT_ID;
  return tenantId
    ? `${API_TOKEN_CACHE_PREFIX}${tenantId}:${tokenHash}`
    : `${API_TOKEN_CACHE_PREFIX}${tokenHash}`;
}

export interface CachedTokenInfo {
  tokenId: string;
  userId: string;
  userAccess: string | null;
  /** Optional: entries written before these fields existed lack them (30s TTL). */
  userName?: string | null;
  userEmail?: string | null;
  scopes: string[];
  expiresAt: string | null;
}

export async function getCachedTokenInfo(
  tokenHash: string
): Promise<CachedTokenInfo | null> {
  if (!valkeyConnection) return null;
  try {
    const raw = await valkeyConnection.get(cacheKey(tokenHash));
    return raw ? (JSON.parse(raw) as CachedTokenInfo) : null;
  } catch {
    return null;
  }
}

export async function setCachedTokenInfo(
  tokenHash: string,
  info: CachedTokenInfo
): Promise<void> {
  if (!valkeyConnection) return;
  try {
    await valkeyConnection.set(
      cacheKey(tokenHash),
      JSON.stringify(info),
      "EX",
      API_TOKEN_CACHE_TTL_SECONDS
    );
  } catch {
    // Cache write failures are non-fatal
  }
}

/**
 * Invalidate a cached token after revocation/rotation. Safe to call at
 * any time. Called from the Prisma apiToken update/delete hooks so the
 * 30-second cache window never outlives a revocation.
 */
export async function invalidateApiTokenCache(
  tokenHash: string
): Promise<void> {
  if (!valkeyConnection) return;
  try {
    await valkeyConnection.del(cacheKey(tokenHash));
  } catch {
    // non-fatal
  }
}
