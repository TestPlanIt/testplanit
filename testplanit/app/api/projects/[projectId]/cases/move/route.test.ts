import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  userCanAddEditArea: vi.fn(),
  folderFindFirst: vi.fn(),
  queryRaw: vi.fn(),
  executeRaw: vi.fn(),
  emitCasesUpdated: vi.fn(),
  syncMoved: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: unknown) => handler,
}));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));
vi.mock("~/lib/services/projectPermissions", () => ({
  userCanAddEditArea: mocks.userCanAddEditArea,
}));
vi.mock("~/lib/db", () => ({
  baseDb: { repositoryFolders: { findFirst: mocks.folderFindFirst } },
}));
vi.mock("~/lib/multiTenantDb", () => ({
  getCurrentTenantId: () => "tenant-a",
}));
vi.mock("~/lib/audit/auditedTransaction", () => ({
  auditedTransaction: async (fn: (tx: unknown) => unknown) =>
    fn({ $queryRaw: mocks.queryRaw, $executeRaw: mocks.executeRaw }),
}));
vi.mock("~/lib/webhooks/event-emitters/caseEvents", () => ({
  emitCasesUpdated: mocks.emitCasesUpdated,
}));
vi.mock("~/services/repositoryCaseSync", () => ({
  syncMovedRepositoryCasesToElasticsearch: mocks.syncMoved,
}));

import { ApplicationArea } from "~/zenstack/models";
import { POST } from "./route";

const post = (body: unknown, projectId = "7") =>
  (POST as any)(
    new NextRequest(`http://localhost/api/projects/${projectId}/cases/move`, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    }),
    { params: Promise.resolve({ projectId }) }
  );

/** The SQL text and the bound values of a tagged-template call. */
const statement = (mock: ReturnType<typeof vi.fn>) => {
  const [strings, ...values] = mock.mock.calls[0];
  return { sql: (strings as string[]).join("?"), values };
};

const caseRow = (id: number, folderId: number) => ({
  id,
  projectId: 7,
  name: `Case ${id}`,
  folderId,
});

describe("POST /api/projects/[projectId]/cases/move", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerSession.mockResolvedValue({
      user: { id: "user-1", access: "USER" },
    });
    mocks.userCanAddEditArea.mockResolvedValue(true);
    mocks.folderFindFirst.mockResolvedValue({ id: 50 });
    mocks.queryRaw.mockResolvedValue([caseRow(1, 40), caseRow(2, 41)]);
    mocks.executeRaw.mockResolvedValue(2);
    mocks.emitCasesUpdated.mockResolvedValue(2);
    mocks.syncMoved.mockResolvedValue(true);
  });

  it("refuses a caller with no session", async () => {
    mocks.getServerSession.mockResolvedValue(null);

    expect((await post({ caseIds: [1], folderId: 50 })).status).toBe(401);
    expect(mocks.queryRaw).not.toHaveBeenCalled();
  });

  it("rejects a bad project id and a bad body", async () => {
    expect((await post({ caseIds: [1], folderId: 50 }, "abc")).status).toBe(
      400
    );
    expect((await post({ caseIds: [], folderId: 50 })).status).toBe(400);
    expect((await post({ caseIds: [0], folderId: 50 })).status).toBe(400);
    expect((await post({ caseIds: [1] })).status).toBe(400);
    expect(mocks.queryRaw).not.toHaveBeenCalled();
  });

  it("refuses a caller who may not edit the repository", async () => {
    mocks.userCanAddEditArea.mockResolvedValue(false);

    expect((await post({ caseIds: [1], folderId: 50 })).status).toBe(403);
    expect(mocks.userCanAddEditArea).toHaveBeenCalledWith(
      "user-1",
      7,
      ApplicationArea.TestCaseRepository,
      "USER"
    );
    expect(mocks.queryRaw).not.toHaveBeenCalled();
  });

  it("answers 404 for a folder that is not a live folder of the project", async () => {
    mocks.folderFindFirst.mockResolvedValue(null);

    expect((await post({ caseIds: [1], folderId: 50 })).status).toBe(404);
    expect(mocks.folderFindFirst).toHaveBeenCalledWith({
      where: { id: 50, projectId: 7, isDeleted: false },
      select: { id: true },
    });
    expect(mocks.queryRaw).not.toHaveBeenCalled();
  });

  it("moves the cases in one statement and reports each one that moved", async () => {
    const res = await post({ caseIds: [1, 2, 2, 3], folderId: 50 });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ moved: 2 });

    // Which rows move: in the project, live, and not already in the folder.
    const locked = statement(mocks.queryRaw);
    expect(locked.sql).toContain('"projectId" = ?');
    expect(locked.sql).toContain('"isDeleted" = false');
    expect(locked.sql).toContain('"folderId" <> ?');
    expect(locked.sql).toContain("FOR UPDATE");
    expect(locked.values).toEqual([[1, 2, 3], 7, 50]);

    expect(mocks.executeRaw).toHaveBeenCalledTimes(1);
    const update = statement(mocks.executeRaw);
    expect(update.sql).toContain('UPDATE "RepositoryCases"');
    expect(update.values).toEqual([50, [1, 2]]);

    const [rows] = mocks.emitCasesUpdated.mock.calls[0];
    expect(rows).toEqual([
      { before: caseRow(1, 40), after: caseRow(1, 50) },
      { before: caseRow(2, 41), after: caseRow(2, 50) },
    ]);
    expect(mocks.syncMoved).toHaveBeenCalledWith([1, 2], 50, "tenant-a");
  });

  it("moves any number of cases with the same single statement", async () => {
    const caseIds = Array.from({ length: 12000 }, (_, index) => index + 1);
    mocks.queryRaw.mockResolvedValue(caseIds.map((id) => caseRow(id, 40)));

    const res = await post({ caseIds, folderId: 50 });

    expect(await res.json()).toEqual({ moved: 12000 });
    expect(mocks.queryRaw).toHaveBeenCalledTimes(1);
    expect(mocks.executeRaw).toHaveBeenCalledTimes(1);
    expect(mocks.emitCasesUpdated).toHaveBeenCalledTimes(1);
  });

  it("writes nothing when no case needs to move", async () => {
    mocks.queryRaw.mockResolvedValue([]);

    const res = await post({ caseIds: [1, 2], folderId: 50 });

    expect(await res.json()).toEqual({ moved: 0 });
    expect(mocks.executeRaw).not.toHaveBeenCalled();
    expect(mocks.emitCasesUpdated).not.toHaveBeenCalled();
    expect(mocks.syncMoved).not.toHaveBeenCalled();
  });

  it("leaves the search index alone when the move fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.emitCasesUpdated.mockRejectedValue(new Error("outbox down"));

    expect((await post({ caseIds: [1, 2], folderId: 50 })).status).toBe(500);
    expect(mocks.syncMoved).not.toHaveBeenCalled();
  });

  it("still answers when the search index update fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.syncMoved.mockRejectedValue(new Error("search down"));

    const res = await post({ caseIds: [1, 2], folderId: 50 });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ moved: 2 });
  });
});
