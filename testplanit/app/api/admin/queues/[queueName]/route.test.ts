import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/server/auth", () => ({ getServerAuthSession: vi.fn() }));
vi.mock("~/lib/api-token-auth", () => ({
  authenticateApiTokenForMethod: vi.fn(),
}));
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: unknown) => handler,
  enrichFromApiAuth: vi.fn(),
}));
vi.mock("~/lib/services/auditLog", () => ({
  auditSystemConfigChange: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  baseDb: { user: { findUnique: vi.fn() } },
}));

const queue = vi.hoisted(() => ({
  pause: vi.fn(),
  drain: vi.fn(),
}));
vi.mock("~/lib/services/queueAdmin", () => ({
  ActiveJobError: class extends Error {},
  getQueueByName: vi.fn(() => queue),
  removeJob: vi.fn(),
}));

import { baseDb } from "@/lib/db";
import { authenticateApiTokenForMethod } from "~/lib/api-token-auth";
import { getServerAuthSession } from "~/server/auth";
import { DELETE, POST } from "./route";

const request = (method: string, body: unknown = { action: "pause" }) =>
  ({
    method,
    headers: new Headers({ authorization: "Bearer tpi_x" }),
    json: async () => body,
    nextUrl: { searchParams: new URLSearchParams() },
  }) as unknown as NextRequest;

const params = { params: Promise.resolve({ queueName: "auto-tag" }) };

describe("admin queue route authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (getServerAuthSession as any).mockResolvedValue(null);
  });

  it.each([
    ["POST", () => POST(request("POST"), params as any)],
    ["DELETE", () => DELETE(request("DELETE"), params as any)],
  ])("refuses a read-only API token on %s", async (_method, call) => {
    (authenticateApiTokenForMethod as any).mockResolvedValue({
      authenticated: false,
      error: "Token is read-only; write operations are not permitted.",
      errorCode: "READ_ONLY_TOKEN",
    });

    const response = await call();

    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("READ_ONLY_TOKEN");
    expect(queue.pause).not.toHaveBeenCalled();
  });

  it("answers 401 to an invalid token", async () => {
    (authenticateApiTokenForMethod as any).mockResolvedValue({
      authenticated: false,
      error: "Invalid token",
      errorCode: "INVALID_TOKEN",
    });
    const response = await POST(request("POST"), params as any);
    expect(response.status).toBe(401);
  });

  it("refuses a token whose user is not a system admin", async () => {
    (authenticateApiTokenForMethod as any).mockResolvedValue({
      authenticated: true,
      userId: "u1",
      access: "PROJECTADMIN",
    });
    const response = await POST(request("POST"), params as any);
    expect(response.status).toBe(403);
    expect(queue.pause).not.toHaveBeenCalled();
  });

  it("refuses a signed-in user who is not a system admin", async () => {
    (getServerAuthSession as any).mockResolvedValue({ user: { id: "u2" } });
    (baseDb.user.findUnique as any).mockResolvedValue({ access: "USER" });
    const response = await POST(request("POST"), params as any);
    expect(response.status).toBe(403);
    expect(authenticateApiTokenForMethod).not.toHaveBeenCalled();
  });

  it("lets an admin's full token pause the queue", async () => {
    (authenticateApiTokenForMethod as any).mockResolvedValue({
      authenticated: true,
      userId: "admin",
      access: "ADMIN",
    });
    const response = await POST(request("POST"), params as any);
    expect(response.status).toBe(200);
    expect(queue.pause).toHaveBeenCalled();
  });
});
