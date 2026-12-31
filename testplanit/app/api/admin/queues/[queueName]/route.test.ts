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
  resume: vi.fn(),
  clean: vi.fn(),
  drain: vi.fn(),
  obliterate: vi.fn(),
  getJob: vi.fn(),
}));
vi.mock("~/lib/services/queueAdmin", () => ({
  ActiveJobError: class extends Error {},
  getQueueByName: vi.fn(() => queue),
  removeJob: vi.fn(),
}));
vi.mock("@/lib/multiTenantDb", () => ({
  getCurrentTenantId: vi.fn(),
  isMultiTenantMode: vi.fn(),
}));

import { baseDb } from "@/lib/db";
import { getCurrentTenantId, isMultiTenantMode } from "@/lib/multiTenantDb";
import { authenticateApiTokenForMethod } from "~/lib/api-token-auth";
import { removeJob } from "~/lib/services/queueAdmin";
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
    (isMultiTenantMode as any).mockReturnValue(false);
    (getCurrentTenantId as any).mockReturnValue(undefined);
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

describe("admin queue route on an instance that shares its queues", () => {
  const removal = (jobId: string) =>
    ({
      method: "DELETE",
      headers: new Headers(),
      url: `http://localhost/api/admin/queues/auto-tag?jobId=${jobId}&force=true`,
    }) as unknown as NextRequest;

  beforeEach(() => {
    vi.clearAllMocks();
    (getServerAuthSession as any).mockResolvedValue({ user: { id: "admin" } });
    (baseDb.user.findUnique as any).mockResolvedValue({ access: "ADMIN" });
    (isMultiTenantMode as any).mockReturnValue(true);
    (getCurrentTenantId as any).mockReturnValue("tenant-a");
    queue.clean.mockResolvedValue([]);
  });

  it.each(["pause", "resume", "clean", "drain", "obliterate"])(
    "refuses %s for its administrator",
    async (action) => {
      const response = await POST(request("POST", { action }), params as any);

      expect(response.status).toBe(403);
      for (const act of [
        queue.pause,
        queue.resume,
        queue.clean,
        queue.drain,
        queue.obliterate,
      ]) {
        expect(act).not.toHaveBeenCalled();
      }
    }
  );

  it("refuses them too on a web instance that only names its tenant", async () => {
    (isMultiTenantMode as any).mockReturnValue(false);

    const response = await POST(
      request("POST", { action: "obliterate" }),
      params as any
    );

    expect(response.status).toBe(403);
    expect(queue.obliterate).not.toHaveBeenCalled();

    queue.getJob.mockResolvedValue({ id: "7", data: { tenantId: "tenant-b" } });
    expect((await DELETE(removal("7"), params as any)).status).toBe(404);
    expect(removeJob).not.toHaveBeenCalled();
  });

  it("keeps the actions for the administrator of an instance with queues of its own", async () => {
    (getCurrentTenantId as any).mockReturnValue(undefined);
    (isMultiTenantMode as any).mockReturnValue(false);

    const response = await POST(
      request("POST", { action: "drain" }),
      params as any
    );

    expect(response.status).toBe(200);
    expect(queue.drain).toHaveBeenCalled();
  });

  it("does not remove another tenant's job, or one that names no tenant", async () => {
    for (const data of [{ tenantId: "tenant-b" }, {}, undefined]) {
      queue.getJob.mockResolvedValue({ id: "7", data });

      const response = await DELETE(removal("7"), params as any);

      expect(response.status).toBe(404);
    }
    expect(removeJob).not.toHaveBeenCalled();
  });

  it("removes its own job", async () => {
    const job = { id: "7", data: { tenantId: "tenant-a" } };
    queue.getJob.mockResolvedValue(job);

    const response = await DELETE(removal("7"), params as any);

    expect(response.status).toBe(200);
    expect(removeJob).toHaveBeenCalledWith(queue, "auto-tag", job, true);
  });

  it("removes any job on an instance with queues of its own", async () => {
    (isMultiTenantMode as any).mockReturnValue(false);
    (getCurrentTenantId as any).mockReturnValue(undefined);
    const job = { id: "7", data: { tenantId: "tenant-b" } };
    queue.getJob.mockResolvedValue(job);

    const response = await DELETE(removal("7"), params as any);

    expect(response.status).toBe(200);
    expect(removeJob).toHaveBeenCalledWith(queue, "auto-tag", job, true);
  });
});
