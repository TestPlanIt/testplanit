import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => new Map<string, string>());
const valkey = vi.hoisted(() => ({
  get: vi.fn(async (key: string) => store.get(key) ?? null),
  set: vi.fn(async (key: string, value: string) => {
    store.set(key, value);
    return "OK";
  }),
  del: vi.fn(async (key: string) => (store.delete(key) ? 1 : 0)),
}));

vi.mock("./valkey", () => ({ default: valkey }));
vi.mock("./tenantSecrets", () => ({
  getTenantEncryptionKey: vi.fn(async (id: string) => `key-for-${id}`),
}));

import {
  type CachedTokenInfo,
  getCachedTokenInfo,
  invalidateApiTokenCache,
  setCachedTokenInfo,
} from "./api-token-cache";
import { runWithTenantContext } from "./tenantContext";

const hash = "a".repeat(64);
const info: CachedTokenInfo = {
  tokenId: "token-1",
  userId: "user-1",
  userAccess: "ADMIN",
  scopes: [],
  expiresAt: null,
};

describe("api token cache key", () => {
  beforeEach(() => {
    store.clear();
    vi.clearAllMocks();
    vi.stubEnv("INSTANCE_TENANT_ID", "");
    vi.stubEnv("MULTI_TENANT_MODE", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is the token hash alone on an instance that names no tenant", async () => {
    await setCachedTokenInfo(hash, info);
    expect(valkey.set).toHaveBeenCalledWith(
      `apiToken:${hash}`,
      JSON.stringify(info),
      "EX",
      30
    );

    expect(await getCachedTokenInfo(hash)).toEqual(info);
    expect(valkey.get).toHaveBeenCalledWith(`apiToken:${hash}`);

    await invalidateApiTokenCache(hash);
    expect(valkey.del).toHaveBeenCalledWith(`apiToken:${hash}`);
  });

  it("carries the tenant id on an instance that names its tenant", async () => {
    vi.stubEnv("INSTANCE_TENANT_ID", "tenant-a");

    await setCachedTokenInfo(hash, info);
    expect(await getCachedTokenInfo(hash)).toEqual(info);
    await invalidateApiTokenCache(hash);

    const key = `apiToken:tenant-a:${hash}`;
    expect(valkey.set.mock.calls[0][0]).toBe(key);
    expect(valkey.get).toHaveBeenCalledWith(key);
    expect(valkey.del).toHaveBeenCalledWith(key);
  });

  it("neither reads nor evicts another tenant's entry", async () => {
    vi.stubEnv("INSTANCE_TENANT_ID", "tenant-a");
    await setCachedTokenInfo(hash, info);

    vi.stubEnv("INSTANCE_TENANT_ID", "tenant-b");
    expect(await getCachedTokenInfo(hash)).toBeNull();
    await invalidateApiTokenCache(hash);
    expect(store.has(`apiToken:tenant-a:${hash}`)).toBe(true);

    vi.stubEnv("INSTANCE_TENANT_ID", "tenant-a");
    expect(await getCachedTokenInfo(hash)).toEqual(info);
  });

  it("does not read an entry without a tenant on a tenant's instance", async () => {
    store.set(`apiToken:${hash}`, JSON.stringify(info));
    vi.stubEnv("INSTANCE_TENANT_ID", "tenant-a");

    expect(await getCachedTokenInfo(hash)).toBeNull();
    await invalidateApiTokenCache(hash);

    expect(store.has(`apiToken:${hash}`)).toBe(true);
  });

  it("uses the job's tenant on the shared worker", async () => {
    vi.stubEnv("MULTI_TENANT_MODE", "true");

    await runWithTenantContext("tenant-b", () => invalidateApiTokenCache(hash));
    expect(valkey.del).toHaveBeenLastCalledWith(`apiToken:tenant-b:${hash}`);

    await invalidateApiTokenCache(hash);
    expect(valkey.del).toHaveBeenLastCalledWith(`apiToken:${hash}`);
  });

  it("prefers the job's tenant to the instance's", async () => {
    vi.stubEnv("INSTANCE_TENANT_ID", "tenant-a");

    await runWithTenantContext("tenant-b", () =>
      setCachedTokenInfo(hash, info)
    );

    expect([...store.keys()]).toEqual([`apiToken:tenant-b:${hash}`]);
  });
});
