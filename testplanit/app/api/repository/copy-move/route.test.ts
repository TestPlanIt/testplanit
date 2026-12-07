import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// ─── Stable mock refs via vi.hoisted() ───────────────────────────────────────

const {
  mockGetServerSession,
  mockEnhance,
  mockDbUserFindUnique,
  mockGetCopyMoveQueue,
  mockGetCurrentTenantId,
  mockFindProjectDefaultTemplateId,
  mockUserHasAreaPermission,
  mockFolderFindFirst,
  mockRepositoryFindFirst,
} = vi.hoisted(() => ({
  mockGetServerSession: vi.fn(),
  mockEnhance: vi.fn(),
  mockDbUserFindUnique: vi.fn(),
  mockGetCopyMoveQueue: vi.fn(),
  mockGetCurrentTenantId: vi.fn(),
  mockFindProjectDefaultTemplateId: vi.fn(),
  mockUserHasAreaPermission: vi.fn(),
  mockFolderFindFirst: vi.fn(),
  mockRepositoryFindFirst: vi.fn(),
}));

// ─── Mock next-auth ───────────────────────────────────────────────────────────

vi.mock("next-auth", () => ({
  getServerSession: (...args: any[]) => mockGetServerSession(...args),
}));

// ─── Mock audit context wrappers (withAuditContext is a pass-through HOF) ──────

vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: any) => handler,
}));

// ─── Mock audit-context enqueue (delegates to queue.add) ──────────────────────

vi.mock("~/lib/auditContextEnqueue", () => ({
  enqueueWithAuditContext: (queue: any, name: string, data: any, opts?: any) =>
    queue.add(name, data, opts),
}));

// ─── Mock enhanceWithAudit (returns the access-controlled enhanced client) ────

vi.mock("~/lib/audit/enhanceWithAudit", () => ({
  enhanceWithAudit: (...args: any[]) => mockEnhance(...args),
}));

// ─── Mock baseDb ──────────────────────────────────────────────────────────────

vi.mock("~/lib/db", () => ({
  baseDb: {
    user: {
      findUnique: (...args: any[]) => mockDbUserFindUnique(...args),
    },
    repositoryFolders: {
      findFirst: (...args: any[]) => mockFolderFindFirst(...args),
    },
    repositories: {
      findFirst: (...args: any[]) => mockRepositoryFindFirst(...args),
    },
  },
}));

vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: (...args: any[]) => mockUserHasAreaPermission(...args),
}));

// ─── Mock server/db and server/auth ──────────────────────────────────────────

vi.mock("~/server/db", () => ({ db: {} }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));

// ─── Mock queues ──────────────────────────────────────────────────────────────

vi.mock("~/lib/queues", () => ({
  getCopyMoveQueue: (...args: any[]) => mockGetCopyMoveQueue(...args),
}));

// ─── Mock multiTenantDb ───────────────────────────────────────────────────

vi.mock("@/lib/multiTenantDb", () => ({
  getCurrentTenantId: (...args: any[]) => mockGetCurrentTenantId(...args),
}));

vi.mock("~/lib/defaultTemplate", () => ({
  findProjectDefaultTemplateId: (...args: any[]) =>
    mockFindProjectDefaultTemplateId(...args),
}));

// ─── Mock queue add ───────────────────────────────────────────────────────────

const mockQueueAdd = vi.fn();
const mockQueue = { add: mockQueueAdd };

// ─── Mock enhanced DB ─────────────────────────────────────────────────────────

const mockEnhancedDb = {
  projects: { findFirst: vi.fn() },
  repositoryCases: { findFirst: vi.fn(), findMany: vi.fn() },
  templateProjectAssignment: { findMany: vi.fn(), create: vi.fn() },
  projectWorkflowAssignment: { findMany: vi.fn() },
  repositories: { findFirst: vi.fn() },
};

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const baseSession = { user: { id: "user-1" } };

const baseUser = {
  id: "user-1",
  access: "ADMIN",
  role: { rolePermissions: [] },
};

const validBody = {
  operation: "copy",
  caseIds: [1, 2],
  sourceProjectId: 10,
  targetProjectId: 20,
  targetFolderId: 5,
  conflictResolution: "skip",
  sharedStepGroupResolution: "reuse",
  autoAssignTemplates: false,
};

const baseTargetTemplateAssignments = [{ templateId: 10, projectId: 20 }];

const baseTargetWorkflowAssignments = [
  {
    workflowId: 100,
    workflow: { id: 100, name: "Not Started", isDefault: true },
  },
];

const baseTargetRepository = { id: 200 };

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeRequest(body: Record<string, unknown>): NextRequest {
  return new NextRequest("http://localhost/api/repository/copy-move", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function setupDefaultMocks(opts?: { userAccess?: string }) {
  mockGetServerSession.mockResolvedValue(baseSession);
  mockDbUserFindUnique.mockResolvedValue({
    ...baseUser,
    access: opts?.userAccess ?? "ADMIN",
  });
  mockEnhance.mockReturnValue(mockEnhancedDb);
  mockGetCopyMoveQueue.mockReturnValue(mockQueue);
  mockGetCurrentTenantId.mockReturnValue("tenant-1");
  mockQueueAdd.mockResolvedValue({ id: "job-123" });

  // source and target project access
  mockEnhancedDb.projects.findFirst
    .mockResolvedValueOnce({ id: 10 }) // source
    .mockResolvedValueOnce({ id: 20 }); // target

  // move delete check (not called for copy)
  mockEnhancedDb.repositoryCases.findFirst.mockResolvedValue({ id: 1 });

  // repositoryCases.findMany for source case template IDs (auto-assign logic)
  mockEnhancedDb.repositoryCases.findMany.mockResolvedValue([
    { templateId: 10 },
  ]);

  // templateProjectAssignment
  mockEnhancedDb.templateProjectAssignment.findMany.mockResolvedValue(
    baseTargetTemplateAssignments
  );
  mockEnhancedDb.templateProjectAssignment.create.mockResolvedValue({});

  // workflow assignments
  mockEnhancedDb.projectWorkflowAssignment.findMany.mockResolvedValue(
    baseTargetWorkflowAssignments
  );

  // repository
  mockEnhancedDb.repositories.findFirst.mockResolvedValue(baseTargetRepository);
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("POST /api/repository/copy-move", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindProjectDefaultTemplateId.mockResolvedValue(null);
    mockUserHasAreaPermission.mockResolvedValue(true);
    mockFolderFindFirst.mockResolvedValue({ id: 5 });
    mockRepositoryFindFirst.mockResolvedValue({ id: 200 });
  });

  // Test 1
  it("returns 401 when no session", async () => {
    mockGetServerSession.mockResolvedValue(null);
    const { POST } = await import("./route");
    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(401);
    const data = await res.json();
    expect(data.error).toBeDefined();
  });

  // Test 2
  it("returns 400 when request body fails Zod validation (missing required fields)", async () => {
    mockGetServerSession.mockResolvedValue(baseSession);
    const { POST } = await import("./route");
    const res = await POST(makeRequest({ operation: "copy" })); // missing required fields
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toBeDefined();
  });

  // Test 3
  it("returns 400 when conflictResolution is 'overwrite' (not accepted by schema)", async () => {
    mockGetServerSession.mockResolvedValue(baseSession);
    const { POST } = await import("./route");
    const res = await POST(
      makeRequest({ ...validBody, conflictResolution: "overwrite" })
    );
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toBeDefined();
  });

  // Test 4
  it("returns 503 when queue is unavailable", async () => {
    mockGetServerSession.mockResolvedValue(baseSession);
    mockGetCopyMoveQueue.mockReturnValue(null);
    const { POST } = await import("./route");
    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(503);
    const data = await res.json();
    expect(data.error).toMatch(/queue/i);
  });

  // Test 5
  it("returns 403 when user cannot read source project", async () => {
    mockGetServerSession.mockResolvedValue(baseSession);
    mockDbUserFindUnique.mockResolvedValue(baseUser);
    mockEnhance.mockReturnValue(mockEnhancedDb);
    mockGetCopyMoveQueue.mockReturnValue(mockQueue);
    mockEnhancedDb.projects.findFirst.mockResolvedValue(null); // source not found
    const { POST } = await import("./route");
    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(403);
    const data = await res.json();
    expect(data.error).toMatch(/source/i);
  });

  // Test 6
  it("returns 403 when user cannot access target project", async () => {
    mockGetServerSession.mockResolvedValue(baseSession);
    mockDbUserFindUnique.mockResolvedValue(baseUser);
    mockEnhance.mockReturnValue(mockEnhancedDb);
    mockGetCopyMoveQueue.mockReturnValue(mockQueue);
    mockEnhancedDb.projects.findFirst
      .mockResolvedValueOnce({ id: 10 }) // source found
      .mockResolvedValueOnce(null); // target not found
    const { POST } = await import("./route");
    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(403);
    const data = await res.json();
    expect(data.error).toMatch(/target/i);
  });

  // Test 7
  it("returns 403 when a move to another project and the user may not delete in the source", async () => {
    setupDefaultMocks({ userAccess: "USER" });
    // The global role allows edits, but the source project does not.
    mockDbUserFindUnique.mockResolvedValue({
      ...baseUser,
      access: "USER",
      role: {
        rolePermissions: [
          {
            area: "TestCaseRepository",
            canAddEdit: true,
            canDelete: true,
            canClose: true,
          },
        ],
      },
    });
    mockUserHasAreaPermission.mockImplementation(
      async (_userId: string, projectId: number) => projectId !== 10
    );
    const { POST } = await import("./route");
    const res = await POST(makeRequest({ ...validBody, operation: "move" }));
    expect(res.status).toBe(403);
    const data = await res.json();
    expect(data.error).toMatch(/delete/i);
    expect(mockUserHasAreaPermission).toHaveBeenCalledWith(
      "user-1",
      10,
      "TestCaseRepository",
      "canDelete"
    );
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  it("refuses a move to another project to a role with Add/Edit and no Delete in the source", async () => {
    setupDefaultMocks({ userAccess: "USER" });
    mockUserHasAreaPermission.mockImplementation(
      async (
        _userId: string,
        _projectId: number,
        _area: string,
        permission: string
      ) => permission === "canAddEdit"
    );
    const { POST } = await import("./route");
    const res = await POST(makeRequest({ ...validBody, operation: "move" }));
    expect(res.status).toBe(403);
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  it("asks for Add/Edit, not Delete, for a move inside one project", async () => {
    setupDefaultMocks({ userAccess: "USER" });
    mockUserHasAreaPermission.mockImplementation(
      async (
        _userId: string,
        _projectId: number,
        _area: string,
        permission: string
      ) => permission === "canAddEdit"
    );
    const { POST } = await import("./route");
    const res = await POST(
      makeRequest({ ...validBody, operation: "move", targetProjectId: 10 })
    );
    expect(res.status).not.toBe(403);
    expect(mockUserHasAreaPermission).not.toHaveBeenCalledWith(
      "user-1",
      10,
      "TestCaseRepository",
      "canDelete"
    );
  });

  it("does not ask for Delete for a copy", async () => {
    setupDefaultMocks({ userAccess: "USER" });
    const { POST } = await import("./route");
    await POST(makeRequest(validBody));
    expect(mockUserHasAreaPermission).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "TestCaseRepository",
      "canDelete"
    );
  });

  it("returns 403 when the target project is readable but not writable", async () => {
    setupDefaultMocks({ userAccess: "USER" });
    mockUserHasAreaPermission.mockImplementation(
      async (_userId: string, projectId: number) => projectId !== 20
    );
    const { POST } = await import("./route");
    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(403);
    const data = await res.json();
    expect(data.error).toMatch(/target/i);
    expect(mockUserHasAreaPermission).toHaveBeenCalledWith(
      "user-1",
      20,
      "TestCaseRepository",
      "canAddEdit"
    );
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  it("returns 400 when the target folder is not in the target project", async () => {
    setupDefaultMocks();
    mockFolderFindFirst.mockResolvedValue(null);
    const { POST } = await import("./route");
    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(400);
    expect(mockFolderFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 5, projectId: 20, isDeleted: false },
      })
    );
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  it("returns 400 when the target repository is not in the target project", async () => {
    setupDefaultMocks();
    mockRepositoryFindFirst.mockResolvedValue(null);
    const { POST } = await import("./route");
    const res = await POST(
      makeRequest({ ...validBody, targetRepositoryId: 999 })
    );
    expect(res.status).toBe(400);
    expect(mockRepositoryFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 999, projectId: 20, isDeleted: false },
      })
    );
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  // Test 8
  it("creates TemplateProjectAssignment records when autoAssignTemplates=true and user.access === ADMIN", async () => {
    setupDefaultMocks({ userAccess: "ADMIN" });
    // Source cases use templateId 99, not in target
    mockEnhancedDb.repositoryCases.findMany.mockResolvedValue([
      { templateId: 99 },
    ]);
    // First findMany call returns [] (no existing assignments), second call (resolve targetTemplateId) also returns []
    // Provide targetTemplateId in body to bypass the resolve step
    mockEnhancedDb.templateProjectAssignment.findMany.mockResolvedValue([]);
    const { POST } = await import("./route");
    const res = await POST(
      makeRequest({
        ...validBody,
        autoAssignTemplates: true,
        targetTemplateId: 99,
        targetRepositoryId: 200,
        targetDefaultWorkflowStateId: 100,
      })
    );
    expect(res.status).toBe(200);
    expect(
      mockEnhancedDb.templateProjectAssignment.create
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          templateId: 99,
          projectId: 20,
        }),
      })
    );
    const data = await res.json();
    expect(data.jobId).toBe("job-123");
  });

  // Test 9
  it("creates TemplateProjectAssignment records when autoAssignTemplates=true and user.access === PROJECTADMIN", async () => {
    setupDefaultMocks({ userAccess: "PROJECTADMIN" });
    mockEnhancedDb.repositoryCases.findMany.mockResolvedValue([
      { templateId: 88 },
    ]);
    mockEnhancedDb.templateProjectAssignment.findMany.mockResolvedValue([]);
    const { POST } = await import("./route");
    const res = await POST(
      makeRequest({
        ...validBody,
        autoAssignTemplates: true,
        targetTemplateId: 88,
        targetRepositoryId: 200,
        targetDefaultWorkflowStateId: 100,
      })
    );
    expect(res.status).toBe(200);
    expect(
      mockEnhancedDb.templateProjectAssignment.create
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          templateId: 88,
          projectId: 20,
        }),
      })
    );
  });

  // Test 10
  it("does NOT create TemplateProjectAssignment when user has no admin role (regular user - silently skips)", async () => {
    setupDefaultMocks({ userAccess: "USER" });
    mockEnhancedDb.repositoryCases.findMany.mockResolvedValue([
      { templateId: 77 },
    ]);
    mockEnhancedDb.templateProjectAssignment.findMany.mockResolvedValue([]);
    const { POST } = await import("./route");
    const res = await POST(
      makeRequest({
        ...validBody,
        autoAssignTemplates: true,
        targetTemplateId: 77,
        targetRepositoryId: 200,
        targetDefaultWorkflowStateId: 100,
      })
    );
    expect(res.status).toBe(200);
    expect(
      mockEnhancedDb.templateProjectAssignment.create
    ).not.toHaveBeenCalled();
    const data = await res.json();
    expect(data.jobId).toBeDefined();
  });

  // Test 11
  it("resolves targetRepositoryId from target project's active repository when not provided", async () => {
    setupDefaultMocks();
    const { POST } = await import("./route");
    // body does NOT include targetRepositoryId
    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(200);
    expect(mockEnhancedDb.repositories.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          projectId: 20,
          isActive: true,
          isDeleted: false,
        }),
      })
    );
    expect(mockQueueAdd).toHaveBeenCalledWith(
      "copy-move",
      expect.objectContaining({ targetRepositoryId: 200 }),
      undefined
    );
  });

  // Test 12
  it("resolves targetDefaultWorkflowStateId from target project's default workflow when not provided", async () => {
    setupDefaultMocks();
    const { POST } = await import("./route");
    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(200);
    expect(mockQueueAdd).toHaveBeenCalledWith(
      "copy-move",
      expect.objectContaining({ targetDefaultWorkflowStateId: 100 }),
      undefined
    );
  });

  // Test 13
  it("resolves targetTemplateId from target project's first template assignment when not provided", async () => {
    setupDefaultMocks();
    const { POST } = await import("./route");
    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(200);
    expect(mockQueueAdd).toHaveBeenCalledWith(
      "copy-move",
      expect.objectContaining({ targetTemplateId: 10 }),
      undefined
    );
  });

  it("resolves targetTemplateId to the target project's default template when not provided", async () => {
    setupDefaultMocks();
    mockFindProjectDefaultTemplateId.mockResolvedValue(30);
    const { POST } = await import("./route");
    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(200);
    expect(mockFindProjectDefaultTemplateId).toHaveBeenCalledWith(
      mockEnhancedDb,
      validBody.targetProjectId
    );
    expect(mockQueueAdd).toHaveBeenCalledWith(
      "copy-move",
      expect.objectContaining({ targetTemplateId: 30 }),
      undefined
    );
  });

  // Test 14
  it("enqueues job with correct CopyMoveJobData shape including userId and tenantId", async () => {
    setupDefaultMocks();
    const { POST } = await import("./route");
    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(200);
    expect(mockQueueAdd).toHaveBeenCalledWith(
      "copy-move",
      expect.objectContaining({
        operation: "copy",
        caseIds: [1, 2],
        sourceProjectId: 10,
        targetProjectId: 20,
        targetFolderId: 5,
        conflictResolution: "skip",
        sharedStepGroupResolution: "reuse",
        userId: "user-1",
        tenantId: "tenant-1",
        targetRepositoryId: 200,
        targetDefaultWorkflowStateId: 100,
        targetTemplateId: 10,
      }),
      undefined
    );
  });

  // Test 15
  it("returns { jobId: '...' } on success", async () => {
    setupDefaultMocks();
    const { POST } = await import("./route");
    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.jobId).toBe("job-123");
  });
});
