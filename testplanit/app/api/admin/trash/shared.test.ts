import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockSession, mockTokenAuth, mockUserFind } = vi.hoisted(() => ({
  mockSession: vi.fn(),
  mockTokenAuth: vi.fn(),
  mockUserFind: vi.fn(),
}));

vi.mock("~/server/auth", () => ({ getServerAuthSession: mockSession }));
vi.mock("~/lib/api-token-auth", () => ({
  authenticateApiTokenForMethod: mockTokenAuth,
}));
vi.mock("@/lib/db", () => ({
  baseDb: { user: { findUnique: mockUserFind } },
}));
vi.mock("~/server/db", () => ({ db: {} }));
vi.mock("~/lib/auditContextWrappers", () => ({ enrichFromApiAuth: vi.fn() }));

import { checkAdminAuth } from "./shared";

const request = (method: string) =>
  new NextRequest("http://localhost/api/admin/trash/Projects/1", { method });

describe("checkAdminAuth", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSession.mockResolvedValue(null);
  });

  it("refuses a read-only token on a write with 403", async () => {
    mockTokenAuth.mockResolvedValue({
      authenticated: false,
      error: "This API token is read-only",
      errorCode: "READ_ONLY_TOKEN",
    });

    const result = await checkAdminAuth(request("DELETE"));

    expect(result.userId).toBeUndefined();
    expect(result.error?.status).toBe(403);
    expect(await result.error?.json()).toMatchObject({
      code: "READ_ONLY_TOKEN",
    });
  });

  it("answers 401 for a token that does not authenticate", async () => {
    mockTokenAuth.mockResolvedValue({
      authenticated: false,
      error: "Invalid API token",
      errorCode: "INVALID_TOKEN",
    });

    const result = await checkAdminAuth(request("GET"));

    expect(result.error?.status).toBe(401);
  });

  it("accepts an administrator's token", async () => {
    mockTokenAuth.mockResolvedValue({
      authenticated: true,
      userId: "admin-1",
      access: "ADMIN",
    });

    const result = await checkAdminAuth(request("PATCH"));

    expect(result).toEqual({ userId: "admin-1" });
  });
});
