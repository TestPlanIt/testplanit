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
import {
  authenticateApiToken,
  authenticateApiTokenForMethod,
  authenticateRequest,
  extractBearerToken,
  hasBearerToken,
  isLiveApiToken,
  isMcpClient,
  isReadOnly,
} from "./api-token-auth";
import { generateApiToken } from "./api-tokens";

// Mock baseDb
vi.mock("./db", () => ({
  baseDb: {
    apiToken: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
  },
}));

import { baseDb } from "./db";

describe("API Token Authentication", () => {
  // Set up test secret for HMAC hashing
  const originalSecret = process.env.NEXTAUTH_SECRET;

  beforeAll(() => {
    process.env.NEXTAUTH_SECRET = "test-secret-for-api-token-hashing";
  });

  afterAll(() => {
    if (originalSecret) {
      process.env.NEXTAUTH_SECRET = originalSecret;
    } else {
      delete process.env.NEXTAUTH_SECRET;
    }
  });

  beforeEach(() => {
    vi.clearAllMocks();
    // Default mock: update succeeds
    (baseDb.apiToken.update as any).mockResolvedValue({});
  });

  const createMockRequest = (
    authHeader?: string,
    method: string = "GET"
  ): NextRequest => {
    const headers = new Headers();
    if (authHeader) {
      headers.set("authorization", authHeader);
    }
    return {
      headers,
      method,
    } as unknown as NextRequest;
  };

  describe("extractBearerToken", () => {
    it("extracts token from valid Bearer header", () => {
      const request = createMockRequest("Bearer tpi_test_token");
      const token = extractBearerToken(request);
      expect(token).toBe("tpi_test_token");
    });

    it("returns null when no Authorization header", () => {
      const request = createMockRequest();
      const token = extractBearerToken(request);
      expect(token).toBeNull();
    });

    it("returns null for non-Bearer auth schemes", () => {
      const request = createMockRequest("Basic dXNlcjpwYXNz");
      const token = extractBearerToken(request);
      expect(token).toBeNull();
    });

    it("returns null for Bearer without token (Headers strips trailing space)", () => {
      const request = createMockRequest("Bearer ");
      const token = extractBearerToken(request);
      // Note: Headers API normalizes "Bearer " to "Bearer", stripping trailing space
      // So "Bearer".startsWith("Bearer ") returns false, and we return null
      expect(token).toBeNull();
    });

    it("trims whitespace from token", () => {
      const request = createMockRequest("Bearer   tpi_test_token   ");
      const token = extractBearerToken(request);
      expect(token).toBe("tpi_test_token");
    });

    it("handles Bearer with lowercase", () => {
      const request = createMockRequest("bearer tpi_test_token");
      const token = extractBearerToken(request);
      // Should not match as Bearer is case-sensitive
      expect(token).toBeNull();
    });
  });

  describe("hasBearerToken", () => {
    it("returns true for valid tpi_ Bearer token", () => {
      const request = createMockRequest("Bearer tpi_some_token_value");
      expect(hasBearerToken(request)).toBe(true);
    });

    it("returns false when no Authorization header", () => {
      const request = createMockRequest();
      expect(hasBearerToken(request)).toBe(false);
    });

    it("returns false for Bearer without tpi_ prefix", () => {
      const request = createMockRequest("Bearer some_other_token");
      expect(hasBearerToken(request)).toBe(false);
    });

    it("returns false for non-Bearer auth", () => {
      const request = createMockRequest("Basic tpi_looks_like_token");
      expect(hasBearerToken(request)).toBe(false);
    });
  });

  describe("authenticateApiToken", () => {
    const createValidToken = () => {
      const { plaintext, hash } = generateApiToken();
      return { plaintext, hash };
    };

    it("returns NO_TOKEN error when no token provided", async () => {
      const request = createMockRequest();
      const result = await authenticateApiToken(request);

      expect(result.authenticated).toBe(false);
      expect(result.errorCode).toBe("NO_TOKEN");
      expect(result.error).toBe("No Bearer token provided");
    });

    it("returns INVALID_FORMAT error for malformed token", async () => {
      const request = createMockRequest("Bearer invalid_token_format");
      const result = await authenticateApiToken(request);

      expect(result.authenticated).toBe(false);
      expect(result.errorCode).toBe("INVALID_FORMAT");
      expect(result.error).toBe("Invalid token format");
    });

    it("returns INVALID_FORMAT error for token without prefix", async () => {
      const request = createMockRequest("Bearer " + "a".repeat(50));
      const result = await authenticateApiToken(request);

      expect(result.authenticated).toBe(false);
      expect(result.errorCode).toBe("INVALID_FORMAT");
    });

    it("returns INVALID_TOKEN error when token not found in database", async () => {
      (baseDb.apiToken.findUnique as any).mockResolvedValue(null);

      const { plaintext } = createValidToken();
      const request = createMockRequest(`Bearer ${plaintext}`);
      const result = await authenticateApiToken(request);

      expect(result.authenticated).toBe(false);
      expect(result.errorCode).toBe("INVALID_TOKEN");
      expect(result.error).toBe("Invalid API token");
    });

    it("returns INACTIVE_TOKEN error when token is revoked", async () => {
      const { plaintext, hash } = createValidToken();

      (baseDb.apiToken.findUnique as any).mockResolvedValue({
        id: "token-id",
        token: hash,
        isActive: false,
        expiresAt: null,
        userId: "user-123",
        scopes: [],
        user: {
          id: "user-123",
          access: "USER",
          isActive: true,
          isDeleted: false,
          isApi: true,
        },
      });

      const request = createMockRequest(`Bearer ${plaintext}`);
      const result = await authenticateApiToken(request);

      expect(result.authenticated).toBe(false);
      expect(result.errorCode).toBe("INACTIVE_TOKEN");
      expect(result.error).toBe("API token has been revoked");
    });

    it("returns EXPIRED_TOKEN error when token is expired", async () => {
      const { plaintext, hash } = createValidToken();
      const expiredDate = new Date(Date.now() - 1000 * 60 * 60); // 1 hour ago

      (baseDb.apiToken.findUnique as any).mockResolvedValue({
        id: "token-id",
        token: hash,
        isActive: true,
        expiresAt: expiredDate,
        userId: "user-123",
        scopes: [],
        user: {
          id: "user-123",
          access: "USER",
          isActive: true,
          isDeleted: false,
          isApi: true,
        },
      });

      const request = createMockRequest(`Bearer ${plaintext}`);
      const result = await authenticateApiToken(request);

      expect(result.authenticated).toBe(false);
      expect(result.errorCode).toBe("EXPIRED_TOKEN");
      expect(result.error).toBe("API token has expired");
    });

    it("returns INACTIVE_USER error when user is inactive", async () => {
      const { plaintext, hash } = createValidToken();

      (baseDb.apiToken.findUnique as any).mockResolvedValue({
        id: "token-id",
        token: hash,
        isActive: true,
        expiresAt: null,
        userId: "user-123",
        scopes: [],
        user: {
          id: "user-123",
          access: "USER",
          isActive: false,
          isDeleted: false,
          isApi: true,
        },
      });

      const request = createMockRequest(`Bearer ${plaintext}`);
      const result = await authenticateApiToken(request);

      expect(result.authenticated).toBe(false);
      expect(result.errorCode).toBe("INACTIVE_USER");
      expect(result.error).toBe("User account is inactive");
    });

    it("returns INACTIVE_USER error when user is deleted", async () => {
      const { plaintext, hash } = createValidToken();

      (baseDb.apiToken.findUnique as any).mockResolvedValue({
        id: "token-id",
        token: hash,
        isActive: true,
        expiresAt: null,
        userId: "user-123",
        scopes: [],
        user: {
          id: "user-123",
          access: "USER",
          isActive: true,
          isDeleted: true,
          isApi: true,
        },
      });

      const request = createMockRequest(`Bearer ${plaintext}`);
      const result = await authenticateApiToken(request);

      expect(result.authenticated).toBe(false);
      expect(result.errorCode).toBe("INACTIVE_USER");
      expect(result.error).toBe("User account is inactive");
    });

    it("returns API_ACCESS_DISABLED error when user has API access disabled", async () => {
      const { plaintext, hash } = createValidToken();

      (baseDb.apiToken.findUnique as any).mockResolvedValue({
        id: "token-id",
        token: hash,
        isActive: true,
        expiresAt: null,
        userId: "user-123",
        scopes: [],
        user: {
          id: "user-123",
          access: "USER",
          isActive: true,
          isDeleted: false,
          isApi: false,
        },
      });

      const request = createMockRequest(`Bearer ${plaintext}`);
      const result = await authenticateApiToken(request);

      expect(result.authenticated).toBe(false);
      expect(result.errorCode).toBe("API_ACCESS_DISABLED");
      expect(result.error).toBe("API access is disabled for this user");
    });

    it("authenticates successfully with valid active token", async () => {
      const { plaintext, hash } = createValidToken();

      (baseDb.apiToken.findUnique as any).mockResolvedValue({
        id: "token-id",
        token: hash,
        isActive: true,
        expiresAt: null,
        userId: "user-123",
        scopes: ["read", "write"],
        user: {
          id: "user-123",
          name: "Token Owner",
          email: "owner@example.com",
          access: "ADMIN",
          isActive: true,
          isDeleted: false,
          isApi: true,
        },
      });

      const request = createMockRequest(`Bearer ${plaintext}`);
      const result = await authenticateApiToken(request);

      expect(result.authenticated).toBe(true);
      expect(result.userId).toBe("user-123");
      // Carried so Bearer routes can attribute audit rows with the actor's
      // display identity, not just the id.
      expect(result.userName).toBe("Token Owner");
      expect(result.userEmail).toBe("owner@example.com");
      expect(result.access).toBe("ADMIN");
      expect(result.scopes).toEqual(["read", "write"]);
      expect(result.error).toBeUndefined();
      expect(result.errorCode).toBeUndefined();
    });

    it("authenticates successfully with non-expired token", async () => {
      const { plaintext, hash } = createValidToken();
      const futureDate = new Date(Date.now() + 1000 * 60 * 60 * 24); // 24 hours from now

      (baseDb.apiToken.findUnique as any).mockResolvedValue({
        id: "token-id",
        token: hash,
        isActive: true,
        expiresAt: futureDate,
        userId: "user-123",
        scopes: [],
        user: {
          id: "user-123",
          access: "USER",
          isActive: true,
          isDeleted: false,
          isApi: true,
        },
      });

      const request = createMockRequest(`Bearer ${plaintext}`);
      const result = await authenticateApiToken(request);

      expect(result.authenticated).toBe(true);
    });

    it("updates lastUsedAt timestamp on successful auth", async () => {
      const { plaintext, hash } = createValidToken();

      (baseDb.apiToken.findUnique as any).mockResolvedValue({
        id: "token-id-123",
        token: hash,
        isActive: true,
        expiresAt: null,
        userId: "user-123",
        scopes: [],
        user: {
          id: "user-123",
          access: "USER",
          isActive: true,
          isDeleted: false,
          isApi: true,
        },
      });

      const headers = new Headers();
      headers.set("authorization", `Bearer ${plaintext}`);
      headers.set("x-forwarded-for", "192.168.1.1, 10.0.0.1");

      const request = {
        headers,
      } as unknown as NextRequest;

      await authenticateApiToken(request);

      // Give time for async update
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(baseDb.apiToken.update).toHaveBeenCalledWith({
        where: { id: "token-id-123" },
        data: {
          lastUsedAt: expect.any(Date),
          lastUsedIp: "192.168.1.1",
        },
      });
    });

    it("uses x-real-ip header when x-forwarded-for is not available", async () => {
      const { plaintext, hash } = createValidToken();

      (baseDb.apiToken.findUnique as any).mockResolvedValue({
        id: "token-id-123",
        token: hash,
        isActive: true,
        expiresAt: null,
        userId: "user-123",
        scopes: [],
        user: {
          id: "user-123",
          access: "USER",
          isActive: true,
          isDeleted: false,
          isApi: true,
        },
      });

      const headers = new Headers();
      headers.set("authorization", `Bearer ${plaintext}`);
      headers.set("x-real-ip", "10.0.0.5");

      const request = {
        headers,
      } as unknown as NextRequest;

      await authenticateApiToken(request);

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(baseDb.apiToken.update).toHaveBeenCalledWith({
        where: { id: "token-id-123" },
        data: {
          lastUsedAt: expect.any(Date),
          lastUsedIp: "10.0.0.5",
        },
      });
    });

    it("uses 'unknown' when no IP headers are present", async () => {
      const { plaintext, hash } = createValidToken();

      (baseDb.apiToken.findUnique as any).mockResolvedValue({
        id: "token-id-123",
        token: hash,
        isActive: true,
        expiresAt: null,
        userId: "user-123",
        scopes: [],
        user: {
          id: "user-123",
          access: "USER",
          isActive: true,
          isDeleted: false,
          isApi: true,
        },
      });

      const request = createMockRequest(`Bearer ${plaintext}`);
      await authenticateApiToken(request);

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(baseDb.apiToken.update).toHaveBeenCalledWith({
        where: { id: "token-id-123" },
        data: {
          lastUsedAt: expect.any(Date),
          lastUsedIp: "unknown",
        },
      });
    });

    it("continues authentication even if lastUsedAt update fails", async () => {
      const { plaintext, hash } = createValidToken();

      (baseDb.apiToken.findUnique as any).mockResolvedValue({
        id: "token-id",
        token: hash,
        isActive: true,
        expiresAt: null,
        userId: "user-123",
        scopes: [],
        user: {
          id: "user-123",
          access: "USER",
          isActive: true,
          isDeleted: false,
          isApi: true,
        },
      });

      // Make update fail
      (baseDb.apiToken.update as any).mockRejectedValue(new Error("DB error"));

      const request = createMockRequest(`Bearer ${plaintext}`);
      const result = await authenticateApiToken(request);

      // Auth should still succeed
      expect(result.authenticated).toBe(true);
    });
  });

  describe("isReadOnly / isMcpClient", () => {
    it("isReadOnly returns false for empty scopes", () => {
      expect(isReadOnly([])).toBe(false);
    });

    it("isReadOnly returns true when scopes include mode:read", () => {
      expect(isReadOnly(["mode:read"])).toBe(true);
    });

    it("isReadOnly returns false for undefined scopes", () => {
      expect(isReadOnly(undefined)).toBe(false);
    });

    it("isReadOnly returns false for unrelated scope (client:mcp)", () => {
      expect(isReadOnly(["client:mcp"])).toBe(false);
    });

    it("isMcpClient returns true when scopes include client:mcp", () => {
      expect(isMcpClient(["client:mcp"])).toBe(true);
    });

    it("isMcpClient returns false for empty scopes", () => {
      expect(isMcpClient([])).toBe(false);
    });

    it("isMcpClient returns false for undefined scopes", () => {
      expect(isMcpClient(undefined)).toBe(false);
    });
  });

  describe("authenticateApiTokenForMethod", () => {
    const createValidToken = () => {
      const { plaintext, hash } = generateApiToken();
      return { plaintext, hash };
    };

    function mockUserToken(scopes: string[]) {
      const { plaintext, hash } = createValidToken();
      (baseDb.apiToken.findUnique as any).mockResolvedValue({
        id: "token-id",
        token: hash,
        isActive: true,
        expiresAt: null,
        userId: "user-123",
        scopes,
        user: {
          id: "user-123",
          access: "USER",
          isActive: true,
          isDeleted: false,
          isApi: true,
        },
      });
      return plaintext;
    }

    it("allows GET when token has mode:read scope", async () => {
      const plaintext = mockUserToken(["mode:read"]);
      const request = createMockRequest(`Bearer ${plaintext}`, "GET");

      const result = await authenticateApiTokenForMethod(request);

      expect(result.authenticated).toBe(true);
      expect(result.userId).toBe("user-123");
      expect(result.scopes).toEqual(["mode:read"]);
      expect(result.errorCode).toBeUndefined();
    });

    it("blocks POST with READ_ONLY_TOKEN when token has mode:read scope", async () => {
      const plaintext = mockUserToken(["mode:read"]);
      const request = createMockRequest(`Bearer ${plaintext}`, "POST");

      const result = await authenticateApiTokenForMethod(request);

      expect(result.authenticated).toBe(false);
      expect(result.errorCode).toBe("READ_ONLY_TOKEN");
      expect(result.error).toMatch(/read[- ]only/i);
    });

    it("blocks PUT with READ_ONLY_TOKEN when token has mode:read scope", async () => {
      const plaintext = mockUserToken(["mode:read"]);
      const request = createMockRequest(`Bearer ${plaintext}`, "PUT");

      const result = await authenticateApiTokenForMethod(request);

      expect(result.authenticated).toBe(false);
      expect(result.errorCode).toBe("READ_ONLY_TOKEN");
    });

    it("blocks PATCH with READ_ONLY_TOKEN when token has mode:read scope", async () => {
      const plaintext = mockUserToken(["mode:read"]);
      const request = createMockRequest(`Bearer ${plaintext}`, "PATCH");

      const result = await authenticateApiTokenForMethod(request);

      expect(result.authenticated).toBe(false);
      expect(result.errorCode).toBe("READ_ONLY_TOKEN");
    });

    it("blocks DELETE with READ_ONLY_TOKEN when token has mode:read scope", async () => {
      const plaintext = mockUserToken(["mode:read"]);
      const request = createMockRequest(`Bearer ${plaintext}`, "DELETE");

      const result = await authenticateApiTokenForMethod(request);

      expect(result.authenticated).toBe(false);
      expect(result.errorCode).toBe("READ_ONLY_TOKEN");
    });

    it("allows POST with empty scopes (TOK-06 backward compat)", async () => {
      const plaintext = mockUserToken([]);
      const request = createMockRequest(`Bearer ${plaintext}`, "POST");

      const result = await authenticateApiTokenForMethod(request);

      expect(result.authenticated).toBe(true);
      expect(result.userId).toBe("user-123");
      expect(result.errorCode).toBeUndefined();
    });

    it("allows POST with client:mcp but no mode:read (agent-token, not read-only)", async () => {
      const plaintext = mockUserToken(["client:mcp"]);
      const request = createMockRequest(`Bearer ${plaintext}`, "POST");

      const result = await authenticateApiTokenForMethod(request);

      expect(result.authenticated).toBe(true);
      expect(result.userId).toBe("user-123");
      expect(result.scopes).toEqual(["client:mcp"]);
      expect(result.errorCode).toBeUndefined();
    });

    it("bubbles up INVALID_TOKEN without downgrading to READ_ONLY_TOKEN (T-05-01)", async () => {
      // Underlying token lookup fails — must not be masked as read-only.
      (baseDb.apiToken.findUnique as any).mockResolvedValue(null);

      const { plaintext } = createValidToken();
      const request = createMockRequest(`Bearer ${plaintext}`, "POST");

      const result = await authenticateApiTokenForMethod(request);

      expect(result.authenticated).toBe(false);
      expect(result.errorCode).toBe("INVALID_TOKEN");
      // Critical: failed auth must NOT mask as a different error code.
      expect(result.errorCode).not.toBe("READ_ONLY_TOKEN");
    });

    it("error message never echoes the raw token (T-05-06)", async () => {
      const plaintext = mockUserToken(["mode:read"]);
      const request = createMockRequest(`Bearer ${plaintext}`, "POST");

      const result = await authenticateApiTokenForMethod(request);

      expect(result.authenticated).toBe(false);
      expect(result.error).not.toMatch(/tpi_/);
    });
  });
  describe("authenticateRequest (session-or-token) read-only gate", () => {
    function mockUserToken(scopes: string[]) {
      const { plaintext, hash } = generateApiToken();
      (baseDb.apiToken.findUnique as any).mockResolvedValue({
        id: "token-id",
        token: hash,
        isActive: true,
        expiresAt: null,
        userId: "user-123",
        scopes,
        user: {
          id: "user-123",
          name: "Token User",
          email: "token@example.com",
          access: "USER",
          isActive: true,
          isDeleted: false,
          isApi: true,
        },
      });
      return plaintext;
    }

    it("lets a mode:read token through on GET", async () => {
      const plaintext = mockUserToken(["mode:read"]);
      const request = createMockRequest(`Bearer ${plaintext}`, "GET");

      const result = await authenticateRequest(request, null);

      expect(result.authenticated).toBe(true);
      if (result.authenticated) {
        expect(result.user.userId).toBe("user-123");
      }
    });

    it.each(["POST", "PUT", "PATCH", "DELETE"])(
      "rejects a mode:read token on %s with 403 READ_ONLY_TOKEN",
      async (method) => {
        const plaintext = mockUserToken(["mode:read"]);
        const request = createMockRequest(`Bearer ${plaintext}`, method);

        const result = await authenticateRequest(request, null);

        expect(result.authenticated).toBe(false);
        if (!result.authenticated) {
          expect(result.status).toBe(403);
          expect(result.errorCode).toBe("READ_ONLY_TOKEN");
          expect(result.error).not.toMatch(/tpi_/);
        }
      }
    );

    it("keeps 401 for an invalid token on a write method (never masked as READ_ONLY_TOKEN)", async () => {
      (baseDb.apiToken.findUnique as any).mockResolvedValue(null);
      const { plaintext } = generateApiToken();
      const request = createMockRequest(`Bearer ${plaintext}`, "POST");

      const result = await authenticateRequest(request, null);

      expect(result.authenticated).toBe(false);
      if (!result.authenticated) {
        expect(result.status).toBe(401);
        expect(result.errorCode).not.toBe("READ_ONLY_TOKEN");
      }
    });

    it("lets a full-scope token write", async () => {
      const plaintext = mockUserToken([]);
      const request = createMockRequest(`Bearer ${plaintext}`, "POST");

      const result = await authenticateRequest(request, null);

      expect(result.authenticated).toBe(true);
    });

    it("accepts a mode:read token on POST when the route declares a read operation", async () => {
      const plaintext = mockUserToken(["mode:read"]);
      const request = createMockRequest(`Bearer ${plaintext}`, "POST");

      const result = await authenticateRequest(request, null, {
        readOperation: true,
      });

      expect(result.authenticated).toBe(true);
    });

    it("still rejects an invalid token when the route declares a read operation", async () => {
      (baseDb.apiToken.findUnique as any).mockResolvedValue(null);
      const { plaintext } = generateApiToken();
      const request = createMockRequest(`Bearer ${plaintext}`, "POST");

      const result = await authenticateRequest(request, null, {
        readOperation: true,
      });

      expect(result.authenticated).toBe(false);
      if (!result.authenticated) expect(result.status).toBe(401);
    });

    it("prefers the session and never consults the token", async () => {
      const findUnique = baseDb.apiToken.findUnique as any;
      findUnique.mockClear();
      const request = createMockRequest("Bearer tpi_ignored", "POST");

      const result = await authenticateRequest(request, {
        user: { id: "session-user", access: "ADMIN" },
      });

      expect(result.authenticated).toBe(true);
      expect(findUnique).not.toHaveBeenCalled();
    });
  });
  describe("isLiveApiToken", () => {
    const liveRow = {
      isActive: true,
      expiresAt: null,
      user: { isActive: true, isDeleted: false, isApi: true },
    };

    it("is false for a made-up token without a database lookup", async () => {
      expect(await isLiveApiToken("tpi_madeup")).toBe(false);
      expect(baseDb.apiToken.findUnique).not.toHaveBeenCalled();
    });

    it("is true for an active token of an active API user", async () => {
      (baseDb.apiToken.findUnique as any).mockResolvedValue(liveRow);
      expect(await isLiveApiToken(generateApiToken().plaintext)).toBe(true);
    });

    it.each([
      ["unknown", null],
      ["revoked", { ...liveRow, isActive: false }],
      ["expired", { ...liveRow, expiresAt: new Date(Date.now() - 1000) }],
      [
        "of a deactivated user",
        { ...liveRow, user: { ...liveRow.user, isActive: false } },
      ],
      [
        "of a deleted user",
        { ...liveRow, user: { ...liveRow.user, isDeleted: true } },
      ],
      [
        "of a user without API access",
        { ...liveRow, user: { ...liveRow.user, isApi: false } },
      ],
    ])("is false for a token that is %s", async (_label, row) => {
      (baseDb.apiToken.findUnique as any).mockResolvedValue(row);
      expect(await isLiveApiToken(generateApiToken().plaintext)).toBe(false);
    });
  });
});
