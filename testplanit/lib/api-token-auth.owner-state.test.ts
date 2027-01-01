import { NextRequest } from "next/server";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

// The token lookup comes from the cache in these tests; what is under test is
// that the owner's state is read from the database every time all the same.
const cache = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  invalidate: vi.fn(),
}));
vi.mock("./api-token-cache", () => ({
  getCachedTokenInfo: cache.get,
  setCachedTokenInfo: cache.set,
  invalidateApiTokenCache: cache.invalidate,
}));

vi.mock("./db", () => ({
  baseDb: {
    apiToken: { findUnique: vi.fn(), update: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));

import { authenticateApiToken, isLiveApiToken } from "./api-token-auth";
import { generateApiToken } from "./api-tokens";
import { baseDb } from "./db";

const request = (token: string): NextRequest =>
  ({
    headers: new Headers({ authorization: `Bearer ${token}` }),
    method: "GET",
  }) as unknown as NextRequest;

const ACTIVE_OWNER = {
  access: "USER",
  isActive: true,
  isDeleted: false,
  isApi: true,
};

describe("an API token and the state of its owner", () => {
  const originalSecret = process.env.NEXTAUTH_SECRET;
  beforeAll(() => {
    process.env.NEXTAUTH_SECRET = "test-secret-for-api-token-hashing";
  });
  afterAll(() => {
    if (originalSecret) process.env.NEXTAUTH_SECRET = originalSecret;
    else delete process.env.NEXTAUTH_SECRET;
  });

  let plaintext: string;

  beforeEach(() => {
    vi.clearAllMocks();
    plaintext = generateApiToken().plaintext;
    (baseDb.apiToken.update as any).mockResolvedValue({});
    cache.get.mockResolvedValue({
      tokenId: "token-id",
      userId: "user-123",
      // What the owner was when the token was cached.
      userAccess: "ADMIN",
      userName: "Token Owner",
      userEmail: "owner@example.com",
      scopes: [],
      expiresAt: null,
    });
    cache.invalidate.mockResolvedValue(undefined);
  });

  describe("a cached token", () => {
    it("authenticates with the owner's access as it is now", async () => {
      (baseDb.user.findUnique as any).mockResolvedValue(ACTIVE_OWNER);

      const result = await authenticateApiToken(request(plaintext));

      expect(result.authenticated).toBe(true);
      expect(result.access).toBe("USER");
      expect(baseDb.user.findUnique).toHaveBeenCalledWith({
        where: { id: "user-123" },
        select: { access: true, isActive: true, isDeleted: true, isApi: true },
      });
      expect(baseDb.apiToken.findUnique).not.toHaveBeenCalled();
      expect(cache.invalidate).not.toHaveBeenCalled();
    });

    it.each([
      ["deactivated", { ...ACTIVE_OWNER, isActive: false }, "INACTIVE_USER"],
      ["deleted", { ...ACTIVE_OWNER, isDeleted: true }, "INACTIVE_USER"],
      ["gone", null, "INACTIVE_USER"],
      [
        "without API access",
        { ...ACTIVE_OWNER, isApi: false },
        "API_ACCESS_DISABLED",
      ],
      [
        "set to no access level",
        { ...ACTIVE_OWNER, access: "NONE" },
        "INACTIVE_USER",
      ],
    ])(
      "stops working at once when its owner is %s",
      async (_label, owner, errorCode) => {
        (baseDb.user.findUnique as any).mockResolvedValue(owner);

        const result = await authenticateApiToken(request(plaintext));

        expect(result.authenticated).toBe(false);
        expect(result.errorCode).toBe(errorCode);
        expect(cache.invalidate).toHaveBeenCalledTimes(1);
        expect(baseDb.apiToken.update).not.toHaveBeenCalled();
      }
    );
  });

  describe("a token that is not cached", () => {
    const stored = (user: unknown) => ({
      id: "token-id",
      isActive: true,
      expiresAt: null,
      userId: "user-123",
      scopes: [],
      user,
    });

    beforeEach(() => {
      cache.get.mockResolvedValue(null);
    });

    it("is refused, and not cached, when its owner has no access level", async () => {
      (baseDb.apiToken.findUnique as any).mockResolvedValue(
        stored({ id: "user-123", ...ACTIVE_OWNER, access: "NONE" })
      );

      const result = await authenticateApiToken(request(plaintext));

      expect(result.authenticated).toBe(false);
      expect(result.errorCode).toBe("INACTIVE_USER");
      expect(result.error).toBe("User account has no access");
      expect(cache.set).not.toHaveBeenCalled();
    });

    it("does not count against the rate limit as a live token then", async () => {
      (baseDb.apiToken.findUnique as any).mockResolvedValue(
        stored({ ...ACTIVE_OWNER, access: "NONE" })
      );
      expect(await isLiveApiToken(plaintext)).toBe(false);

      (baseDb.apiToken.findUnique as any).mockResolvedValue(
        stored(ACTIVE_OWNER)
      );
      expect(await isLiveApiToken(plaintext)).toBe(true);
    });
  });
});
