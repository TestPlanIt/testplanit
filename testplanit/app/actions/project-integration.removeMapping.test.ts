import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockGetServerAuthSession,
  mockFindUniqueMapping,
  mockFindProjectIntegration,
  mockFindIntegration,
  mockIsProjectAdminFor,
  mockTx,
  mockAuditedTransaction,
  mockQueueUnlinkedIssueReconnect,
} = vi.hoisted(() => {
  const mockTx = {
    integrationProject: {
      findFirst: vi.fn(),
      update: vi.fn().mockResolvedValue({}),
      count: vi.fn(),
    },
    projectIntegration: {
      update: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
      findFirst: vi.fn().mockResolvedValue(null),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      create: vi.fn().mockResolvedValue({}),
    },
    webhookConfig: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
  };
  return {
    mockGetServerAuthSession: vi.fn(),
    mockFindUniqueMapping: vi.fn(),
    mockFindProjectIntegration: vi.fn(),
    mockFindIntegration: vi.fn(),
    mockIsProjectAdminFor: vi.fn(),
    mockTx,
    mockAuditedTransaction: vi.fn(async (fn: (tx: typeof mockTx) => any) =>
      fn(mockTx)
    ),
    mockQueueUnlinkedIssueReconnect: vi
      .fn()
      .mockResolvedValue({ jobId: null, unlinkedIssueCount: 0 }),
  };
});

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

vi.mock("~/server/auth", () => ({
  getServerAuthSession: mockGetServerAuthSession,
}));
vi.mock("~/lib/auditContext", () => ({
  runWithAuditContext: (_ctx: unknown, fn: () => any) => fn(),
}));
vi.mock("~/lib/audit/auditedTransaction", () => ({
  auditedTransaction: mockAuditedTransaction,
}));
vi.mock("~/lib/db", () => ({
  baseDb: {
    integrationProject: { findFirst: mockFindUniqueMapping },
    projectIntegration: { findFirst: mockFindProjectIntegration },
    integration: { findFirst: mockFindIntegration },
  },
}));
vi.mock("~/lib/services/areaPermission", () => ({
  isProjectAdminFor: mockIsProjectAdminFor,
}));
vi.mock("~/lib/integrations/services/SyncService", () => ({
  syncService: { queueUnlinkedIssueReconnect: mockQueueUnlinkedIssueReconnect },
}));

import {
  removeIntegrationProjectMapping,
  removeProjectIntegration,
  switchProjectIntegration,
} from "./project-integration";

const mapping = (isDefault: boolean) => ({
  id: "ip-1",
  isDefault,
  isActive: true,
  projectIntegration: { id: 5, projectId: 9 },
});

describe("removeIntegrationProjectMapping — default hand-over", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetServerAuthSession.mockResolvedValue({
      user: { id: "admin", access: "ADMIN" },
    });
    mockTx.integrationProject.update.mockResolvedValue({});
    mockTx.integrationProject.count.mockResolvedValue(1);
  });

  it("promotes another active mapping before deactivating the default one", async () => {
    mockFindUniqueMapping.mockResolvedValue(mapping(true));
    mockTx.integrationProject.findFirst.mockResolvedValue({ id: "ip-2" });

    const result = await removeIntegrationProjectMapping("ip-1");

    expect(result.success).toBe(true);
    expect(mockTx.integrationProject.findFirst).toHaveBeenCalledWith({
      where: { projectIntegrationId: 5, isActive: true, id: { not: "ip-1" } },
      orderBy: { id: "asc" },
      select: { id: true },
    });
    const calls = mockTx.integrationProject.update.mock.calls;
    expect(calls[0][0]).toEqual({
      where: { id: "ip-2" },
      data: { isDefault: true },
    });
    expect(calls[1][0]).toEqual({
      where: { id: "ip-1" },
      data: { isActive: false, isDefault: false },
    });
  });

  it("deactivates the last default mapping without promoting anything", async () => {
    mockFindUniqueMapping.mockResolvedValue(mapping(true));
    mockTx.integrationProject.findFirst.mockResolvedValue(null);
    mockTx.integrationProject.count.mockResolvedValue(0);

    const result = await removeIntegrationProjectMapping("ip-1");

    expect(result.success).toBe(true);
    expect(result.cascadedToParent).toBe(true);
    expect(mockTx.integrationProject.update).toHaveBeenCalledTimes(1);
    expect(mockTx.integrationProject.update.mock.calls[0][0]).toEqual({
      where: { id: "ip-1" },
      data: { isActive: false, isDefault: false },
    });
  });

  it("does not look for a successor when the removed mapping is not the default", async () => {
    mockFindUniqueMapping.mockResolvedValue(mapping(false));

    const result = await removeIntegrationProjectMapping("ip-1");

    expect(result.success).toBe(true);
    expect(mockTx.integrationProject.findFirst).not.toHaveBeenCalled();
    expect(mockTx.integrationProject.update).toHaveBeenCalledTimes(1);
  });
});

describe("project integration actions — who may manage them", () => {
  beforeEach(() => {
    mockGrantScope.mockResolvedValue({ granted: true, externalProjects: [] });
    vi.clearAllMocks();
    mockGetServerAuthSession.mockResolvedValue({
      user: { id: "member", access: "USER" },
    });
    mockIsProjectAdminFor.mockResolvedValue(false);
    mockFindUniqueMapping.mockResolvedValue(mapping(false));
    mockFindProjectIntegration.mockResolvedValue({ projectId: 9 });
    mockFindIntegration.mockResolvedValue({ id: 3, provider: "JIRA" });
    mockTx.integrationProject.count.mockResolvedValue(1);
  });

  it("refuses a caller who is not signed in", async () => {
    mockGetServerAuthSession.mockResolvedValue(null);

    expect((await removeIntegrationProjectMapping("ip-1")).error).toBe(
      "Unauthorized"
    );
    expect((await removeProjectIntegration("pi-1")).error).toBe("Unauthorized");
    expect(
      (await switchProjectIntegration({ projectId: 9, integrationId: 3 })).error
    ).toBe("Unauthorized");
    expect(mockAuditedTransaction).not.toHaveBeenCalled();
  });

  it("refuses a project member who does not administer the project", async () => {
    expect(await removeIntegrationProjectMapping("ip-1")).toMatchObject({
      success: false,
      error: "Forbidden",
    });
    expect(await removeProjectIntegration("pi-1")).toMatchObject({
      success: false,
      error: "Forbidden",
    });
    expect(
      await switchProjectIntegration({ projectId: 9, integrationId: 3 })
    ).toMatchObject({ success: false, error: "Forbidden" });

    expect(mockIsProjectAdminFor).toHaveBeenCalledWith("member", 9);
    expect(mockIsProjectAdminFor).toHaveBeenCalledTimes(3);
    expect(mockAuditedTransaction).not.toHaveBeenCalled();
  });

  it("lets a project admin manage the project's integration", async () => {
    mockIsProjectAdminFor.mockResolvedValue(true);

    expect((await removeIntegrationProjectMapping("ip-1")).success).toBe(true);
    expect((await removeProjectIntegration("pi-1")).success).toBe(true);
    expect(
      (await switchProjectIntegration({ projectId: 9, integrationId: 3 }))
        .success
    ).toBe(true);
    expect(mockAuditedTransaction).toHaveBeenCalledTimes(3);
  });

  it("lets a system admin through without walking the ladder", async () => {
    mockGetServerAuthSession.mockResolvedValue({
      user: { id: "admin", access: "ADMIN" },
    });

    expect(
      (await switchProjectIntegration({ projectId: 9, integrationId: 3 }))
        .success
    ).toBe(true);
    expect(mockIsProjectAdminFor).not.toHaveBeenCalled();
  });

  it("checks the project the integration row belongs to, not one the caller names", async () => {
    mockFindProjectIntegration.mockResolvedValue({ projectId: 12 });

    await removeProjectIntegration("pi-of-another-project");

    expect(mockIsProjectAdminFor).toHaveBeenCalledWith("member", 12);
    expect(mockTx.projectIntegration.delete).not.toHaveBeenCalled();
  });

  it("queues a check of the project's unlinked issues after assigning, and reports how many", async () => {
    mockGetServerAuthSession.mockResolvedValue({
      user: { id: "admin", access: "ADMIN" },
    });
    mockQueueUnlinkedIssueReconnect.mockResolvedValueOnce({
      jobId: "job-1",
      unlinkedIssueCount: 5,
    });

    const result = await switchProjectIntegration({
      projectId: 9,
      integrationId: 3,
    });

    expect(result).toMatchObject({ success: true, unlinkedIssueCount: 5 });
    expect(mockQueueUnlinkedIssueReconnect).toHaveBeenCalledWith(
      "admin",
      3,
      9,
      expect.objectContaining({ dbClient: expect.anything() })
    );
  });

  it("still assigns the integration when the check cannot be queued", async () => {
    mockGetServerAuthSession.mockResolvedValue({
      user: { id: "admin", access: "ADMIN" },
    });
    mockQueueUnlinkedIssueReconnect.mockRejectedValueOnce(
      new Error("no queue")
    );
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await switchProjectIntegration({
      projectId: 9,
      integrationId: 3,
    });

    expect(result).toMatchObject({ success: true, unlinkedIssueCount: 0 });
    logged.mockRestore();
  });

  it("refuses a project that is not on a limited integration's list, before anything changes", async () => {
    mockGetServerAuthSession.mockResolvedValue({
      user: { id: "user-1", access: "USER" },
    });
    mockIsProjectAdminFor.mockResolvedValue(true);
    mockFindIntegration.mockResolvedValue({ id: 8, provider: "GITLAB" });
    mockGrantScope.mockResolvedValue({ granted: false });

    const result = await switchProjectIntegration({
      projectId: 3,
      integrationId: 8,
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/issue integration is not available/);
    expect(mockGrantScope).toHaveBeenCalledWith(expect.anything(), 8, 3);
    expect(mockAuditedTransaction).not.toHaveBeenCalled();
    expect(mockEnsureGrant).not.toHaveBeenCalled();
    expect(mockQueueUnlinkedIssueReconnect).not.toHaveBeenCalled();
  });

  it("puts the project on the integration's list when a system admin links it", async () => {
    mockGetServerAuthSession.mockResolvedValue({
      user: { id: "admin-1", access: "ADMIN" },
    });
    mockFindIntegration.mockResolvedValue({ id: 8, provider: "GITLAB" });

    const result = await switchProjectIntegration({
      projectId: 3,
      integrationId: 8,
    });

    expect(result.success).toBe(true);
    expect(mockEnsureGrant).toHaveBeenCalledWith(mockTx, 8, 3);
    // A system admin is not asked whether the project is on the list.
    expect(mockGrantScope).not.toHaveBeenCalled();
  });

  it("queues nothing when the assignment is refused", async () => {
    await switchProjectIntegration({ projectId: 9, integrationId: 3 });

    expect(mockQueueUnlinkedIssueReconnect).not.toHaveBeenCalled();
  });

  it("refuses a project id that is not a number", async () => {
    mockGetServerAuthSession.mockResolvedValue({
      user: { id: "admin", access: "ADMIN" },
    });

    const result = await switchProjectIntegration({
      projectId: "9" as unknown as number,
      integrationId: 3,
    });

    expect(result).toMatchObject({ success: false, error: "Forbidden" });
    expect(mockAuditedTransaction).not.toHaveBeenCalled();
  });
});
