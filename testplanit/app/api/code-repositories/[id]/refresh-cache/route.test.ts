import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockGetServerSession,
  mockUserHasAreaPermission,
  mockEnqueueRepoJob,
  db,
} = vi.hoisted(() => ({
  mockGetServerSession: vi.fn(),
  mockUserHasAreaPermission: vi.fn(),
  mockEnqueueRepoJob: vi.fn(),
  db: {
    user: { findUnique: vi.fn() },
    projectCodeRepositoryConfig: { findUnique: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("next-auth/next", () => ({
  getServerSession: (...args: any[]) => mockGetServerSession(...args),
}));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/multiTenantDb", () => ({
  getCurrentTenantId: () => undefined,
}));
vi.mock("@/lib/db", () => ({ baseDb: db }));
vi.mock("~/lib/queues", () => ({ getRepoCacheQueue: () => ({}) }));
vi.mock("~/lib/services/impact/repoJobs", () => ({
  enqueueRepoJob: (...args: any[]) => mockEnqueueRepoJob(...args),
}));
vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: (...args: any[]) => mockUserHasAreaPermission(...args),
}));

import { POST } from "./route";

const params = { params: Promise.resolve({ id: "1" }) };

function makeRequest(body: unknown) {
  return new NextRequest(
    "http://localhost/api/code-repositories/1/refresh-cache",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }
  );
}

describe("POST /api/code-repositories/[id]/refresh-cache", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetServerSession.mockResolvedValue({ user: { id: "user-1" } });
    db.user.findUnique.mockResolvedValue({
      id: "user-1",
      access: "PROJECTADMIN",
    });
    db.projectCodeRepositoryConfig.findUnique.mockResolvedValue({
      id: 4,
      cacheEnabled: true,
      projectId: 3,
    });
    mockUserHasAreaPermission.mockResolvedValue(true);
    mockEnqueueRepoJob.mockResolvedValue({ jobId: "job-1" });
  });

  it("queues a refresh with Settings add/edit on the config's project", async () => {
    const res = await POST(makeRequest({ projectConfigId: 4 }), params);
    expect(res.status).toBe(200);
    expect(mockUserHasAreaPermission).toHaveBeenCalledWith(
      "user-1",
      3,
      "Settings",
      "canAddEdit"
    );
    expect(mockEnqueueRepoJob).toHaveBeenCalled();
  });

  it("returns 403 for a project admin without Settings add/edit on that project", async () => {
    mockUserHasAreaPermission.mockResolvedValue(false);
    const res = await POST(makeRequest({ projectConfigId: 4 }), params);
    expect(res.status).toBe(403);
    expect(mockEnqueueRepoJob).not.toHaveBeenCalled();
  });

  it("returns 403 for a regular user before reading the config", async () => {
    db.user.findUnique.mockResolvedValue({ id: "user-1", access: "USER" });
    const res = await POST(makeRequest({ projectConfigId: 4 }), params);
    expect(res.status).toBe(403);
    expect(db.projectCodeRepositoryConfig.findUnique).not.toHaveBeenCalled();
    expect(mockEnqueueRepoJob).not.toHaveBeenCalled();
  });
});
