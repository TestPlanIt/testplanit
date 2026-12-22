import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Deleting a folder soft-deletes its whole subtree and the cases in it with
 * writes that bypass the access policies, so the route asks for Delete on the
 * Test Case Repository itself.
 */

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  userHasAreaPermission: vi.fn(),
  queryRaw: vi.fn(),
  softDeleteCases: vi.fn(),
  announce: vi.fn(),
  syncCases: vi.fn(),
  executeRaw: vi.fn(),
}));

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(async () => ({ user: { id: "user-1" } })),
}));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: unknown) => handler,
}));
vi.mock("@/lib/auth/utils", () => ({
  getEnhancedDb: vi.fn(async () => ({
    repositoryFolders: { findUnique: mocks.findUnique },
  })),
}));
vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: mocks.userHasAreaPermission,
}));
vi.mock("~/lib/db", () => ({
  baseDb: { $queryRaw: mocks.queryRaw },
}));
const TX = { $executeRaw: mocks.executeRaw };
vi.mock("~/lib/audit/auditedTransaction", () => ({
  auditedTransaction: (fn: (tx: unknown) => unknown) => fn(TX),
}));
vi.mock("~/lib/services/bulkCaseDelete", () => ({
  softDeleteCases: mocks.softDeleteCases,
}));
vi.mock("~/lib/multiTenantDb", () => ({
  getCurrentTenantId: () => "tenant-a",
}));
vi.mock("~/services/repositoryCaseSync", () => ({
  syncRepositoryCasesInChunks: mocks.syncCases,
}));

import { POST } from "./route";

const call = (folderId = 5) =>
  POST(
    new NextRequest("http://localhost/api/projects/42/folders/delete-subtree", {
      method: "POST",
      body: JSON.stringify({ folderId }),
    }),
    { params: Promise.resolve({ projectId: "42" }) }
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findUnique.mockResolvedValue({
    id: 5,
    projectId: 42,
    isDeleted: false,
  });
  mocks.queryRaw.mockResolvedValue([{ id: 5 }, { id: 6 }]);
  mocks.softDeleteCases.mockResolvedValue({
    caseIds: [11, 12, 13],
    announceCancelledReviews: mocks.announce,
  });
  mocks.syncCases.mockResolvedValue(true);
  mocks.executeRaw.mockResolvedValue(2);
});

describe("POST /api/projects/[projectId]/folders/delete-subtree", () => {
  it("deletes the subtree for a role with Delete on the repository", async () => {
    mocks.userHasAreaPermission.mockResolvedValue(true);

    const res = await call();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deletedCases: 3, deletedFolders: 2 });
    expect(mocks.userHasAreaPermission).toHaveBeenCalledWith(
      "user-1",
      42,
      "TestCaseRepository",
      "canDelete"
    );
    expect(mocks.softDeleteCases).toHaveBeenCalledWith(TX, {
      projectId: 42,
      folderIds: [5, 6],
    });
  });

  it("announces cancelled reviews and updates the search index once the delete is in", async () => {
    mocks.userHasAreaPermission.mockResolvedValue(true);

    await call();

    expect(mocks.announce).toHaveBeenCalledTimes(1);
    expect(mocks.syncCases).toHaveBeenCalledWith([11, 12, 13], "tenant-a");
  });

  it("leaves the search index alone for a subtree with no cases", async () => {
    mocks.userHasAreaPermission.mockResolvedValue(true);
    mocks.softDeleteCases.mockResolvedValue({
      caseIds: [],
      announceCancelledReviews: mocks.announce,
    });

    const res = await call();

    expect(await res.json()).toEqual({ deletedCases: 0, deletedFolders: 2 });
    expect(mocks.syncCases).not.toHaveBeenCalled();
  });

  it("refuses a role without Delete and writes nothing", async () => {
    mocks.userHasAreaPermission.mockResolvedValue(false);

    const res = await call();

    expect(res.status).toBe(403);
    expect(mocks.queryRaw).not.toHaveBeenCalled();
    expect(mocks.softDeleteCases).not.toHaveBeenCalled();
    expect(mocks.executeRaw).not.toHaveBeenCalled();
  });

  it("404s for a folder the caller cannot read or that is in another project", async () => {
    mocks.userHasAreaPermission.mockResolvedValue(true);
    mocks.findUnique.mockResolvedValue(null);
    expect((await call()).status).toBe(404);

    mocks.findUnique.mockResolvedValue({
      id: 5,
      projectId: 99,
      isDeleted: false,
    });
    expect((await call()).status).toBe(404);
    expect(mocks.softDeleteCases).not.toHaveBeenCalled();
  });
});
