import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockGetServerSession,
  mockUserHasAreaPermission,
  mockQueueUnlinkedIssueReconnect,
  db,
} = vi.hoisted(() => ({
  mockGetServerSession: vi.fn(),
  mockUserHasAreaPermission: vi.fn(),
  mockQueueUnlinkedIssueReconnect: vi.fn(),
  db: {
    projects: { findUnique: vi.fn(), findFirst: vi.fn() },
    integration: { findFirst: vi.fn() },
    projectIntegration: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
    webhookConfig: { deleteMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));

const { mockGrantScope, mockEnsureGrant } = vi.hoisted(() => ({
  mockGrantScope: vi.fn(),
  mockEnsureGrant: vi.fn(),
}));
// The rules are the real ones; only the two that read the database are stubbed.
vi.mock("~/lib/services/connectionGrants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/services/connectionGrants")>()),
  integrationGrantScope: mockGrantScope,
  ensureIntegrationGrant: mockEnsureGrant,
}));

vi.mock("next-auth", () => ({
  getServerSession: (...args: any[]) => mockGetServerSession(...args),
}));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: any) => handler,
}));
vi.mock("~/lib/db", () => ({ baseDb: db }));
vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: (...args: any[]) => mockUserHasAreaPermission(...args),
}));
vi.mock("~/lib/integrations/services/SyncService", () => ({
  syncService: {
    queueUnlinkedIssueReconnect: (...args: any[]) =>
      mockQueueUnlinkedIssueReconnect(...args),
  },
}));

import { POST } from "./route";

const params = { params: Promise.resolve({ projectId: "3" }) };
const TX = { tx: true };

function makeRequest(body: unknown) {
  return new NextRequest("http://localhost/api/projects/3/integrations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/projects/[projectId]/integrations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetServerSession.mockResolvedValue({
      user: { id: "user-1", access: "USER" },
    });
    mockUserHasAreaPermission.mockResolvedValue(true);
    db.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
      fn(TX)
    );
    db.projects.findUnique.mockResolvedValue({ id: 3 });
    db.integration.findFirst.mockResolvedValue({ id: 8, provider: "JIRA" });
    db.projectIntegration.findFirst.mockResolvedValue(null);
    db.projectIntegration.updateMany.mockResolvedValue({ count: 0 });
    db.projectIntegration.create.mockResolvedValue({ id: "pi-1" });
    db.webhookConfig.deleteMany.mockResolvedValue({ count: 0 });
    mockGrantScope.mockResolvedValue({ granted: true, externalProjects: [] });
    mockQueueUnlinkedIssueReconnect.mockResolvedValue({
      jobId: null,
      unlinkedIssueCount: 0,
    });
  });

  it("returns 401 without a session", async () => {
    mockGetServerSession.mockResolvedValue(null);
    const res = await POST(makeRequest({ integrationId: 8 }), params);
    expect(res.status).toBe(401);
  });

  it("assigns the tracker with Settings add/edit on the project", async () => {
    const res = await POST(makeRequest({ integrationId: 8 }), params);
    expect(res.status).toBe(200);
    expect(mockUserHasAreaPermission).toHaveBeenCalledWith(
      "user-1",
      3,
      "Settings",
      "canAddEdit"
    );
    expect(db.projectIntegration.create).toHaveBeenCalled();
  });

  it("returns 403 and changes nothing for a project that is not on a limited integration's list", async () => {
    mockGrantScope.mockResolvedValue({ granted: false });

    const res = await POST(makeRequest({ integrationId: 8 }), params);

    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(
      /issue integration is not available/
    );
    expect(mockGrantScope).toHaveBeenCalledWith(db, 8, 3);
    expect(db.projectIntegration.updateMany).not.toHaveBeenCalled();
    expect(db.projectIntegration.create).not.toHaveBeenCalled();
    expect(db.webhookConfig.deleteMany).not.toHaveBeenCalled();
  });

  it("puts the project on the integration's list when a system admin links it", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "admin-1", access: "ADMIN" },
    });

    const res = await POST(makeRequest({ integrationId: 8 }), params);

    expect(res.status).toBe(200);
    expect(mockEnsureGrant).toHaveBeenCalledWith(TX, 8, 3);
    expect(mockGrantScope).not.toHaveBeenCalled();
    expect(db.projectIntegration.create).toHaveBeenCalled();
  });

  it("returns 403 and changes nothing for a user who can only read the project", async () => {
    mockUserHasAreaPermission.mockResolvedValue(false);
    const res = await POST(makeRequest({ integrationId: 8 }), params);
    expect(res.status).toBe(403);
    expect(db.projectIntegration.updateMany).not.toHaveBeenCalled();
    expect(db.projectIntegration.create).not.toHaveBeenCalled();
    expect(db.webhookConfig.deleteMany).not.toHaveBeenCalled();
  });

  it("returns 403 for a deleted or missing project", async () => {
    db.projects.findUnique.mockResolvedValue(null);
    const res = await POST(makeRequest({ integrationId: 8 }), params);
    expect(res.status).toBe(403);
    expect(db.projectIntegration.create).not.toHaveBeenCalled();
  });
  it("queues a check of the project's unlinked issues and reports how many", async () => {
    mockQueueUnlinkedIssueReconnect.mockResolvedValue({
      jobId: "job-1",
      unlinkedIssueCount: 12,
    });

    const res = await POST(makeRequest({ integrationId: 8 }), params);

    expect(res.status).toBe(200);
    expect((await res.json()).unlinkedIssueCount).toBe(12);
    expect(mockQueueUnlinkedIssueReconnect).toHaveBeenCalledWith(
      "user-1",
      8,
      3,
      { dbClient: db }
    );
  });

  it("still assigns the tracker when the check cannot be queued", async () => {
    mockQueueUnlinkedIssueReconnect.mockRejectedValue(new Error("no queue"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(makeRequest({ integrationId: 8 }), params);

    expect(res.status).toBe(200);
    expect((await res.json()).unlinkedIssueCount).toBe(0);
    logged.mockRestore();
  });
});
