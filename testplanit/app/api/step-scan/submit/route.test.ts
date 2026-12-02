import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockGetServerSession,
  mockGetAuthDb,
  mockUserFindUnique,
  mockUserHasAreaPermission,
  mockGetStepScanQueue,
  mockQueueAdd,
} = vi.hoisted(() => ({
  mockGetServerSession: vi.fn(),
  mockGetAuthDb: vi.fn(),
  mockUserFindUnique: vi.fn(),
  mockUserHasAreaPermission: vi.fn(),
  mockGetStepScanQueue: vi.fn(),
  mockQueueAdd: vi.fn(),
}));

vi.mock("next-auth", () => ({
  getServerSession: (...args: any[]) => mockGetServerSession(...args),
}));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/multiTenantDb", () => ({
  getCurrentTenantId: () => undefined,
}));
vi.mock("~/lib/zenstack", () => ({
  getAuthDb: (...args: any[]) => mockGetAuthDb(...args),
}));
vi.mock("~/lib/db", () => ({
  baseDb: {
    user: { findUnique: (...args: any[]) => mockUserFindUnique(...args) },
  },
}));
vi.mock("~/lib/queues", () => ({
  getStepScanQueue: (...args: any[]) => mockGetStepScanQueue(...args),
}));
vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: (...args: any[]) => mockUserHasAreaPermission(...args),
}));
vi.mock("~/workers/stepSequenceScanWorker", () => ({}));

import { POST } from "./route";

const enhancedDb = {
  projects: { findFirst: vi.fn() },
  repositoryFolders: { findFirst: vi.fn() },
};

function makeRequest(body: unknown) {
  return new Request("http://localhost/api/step-scan/submit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/step-scan/submit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetServerSession.mockResolvedValue({ user: { id: "user-1" } });
    mockUserFindUnique.mockResolvedValue({ id: "user-1", access: "USER" });
    mockGetAuthDb.mockResolvedValue(enhancedDb);
    mockGetStepScanQueue.mockReturnValue({ add: mockQueueAdd });
    mockQueueAdd.mockResolvedValue({ id: "job-1" });
    enhancedDb.projects.findFirst.mockResolvedValue({ id: 3 });
    enhancedDb.repositoryFolders.findFirst.mockResolvedValue({ id: 9 });
    mockUserHasAreaPermission.mockResolvedValue(true);
  });

  it("queues a scan when the user can edit shared steps in the project", async () => {
    const res = await POST(makeRequest({ projectId: 3 }));
    expect(res.status).toBe(202);
    expect(mockUserHasAreaPermission).toHaveBeenCalledWith(
      "user-1",
      3,
      "SharedSteps",
      "canAddEdit"
    );
    expect(mockQueueAdd).toHaveBeenCalled();
  });

  it("returns 403 and queues nothing without Shared Steps add/edit", async () => {
    mockUserHasAreaPermission.mockResolvedValue(false);
    const res = await POST(makeRequest({ projectId: 3 }));
    expect(res.status).toBe(403);
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  it("returns 403 when the project is not readable", async () => {
    enhancedDb.projects.findFirst.mockResolvedValue(null);
    const res = await POST(makeRequest({ projectId: 3 }));
    expect(res.status).toBe(403);
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });
});
