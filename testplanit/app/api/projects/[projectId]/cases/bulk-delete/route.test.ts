import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  userHasAreaPermission: vi.fn(),
  auditedTransaction: vi.fn(),
  softDeleteCases: vi.fn(),
  announce: vi.fn(),
  syncCases: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: unknown) => handler,
}));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));
vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: mocks.userHasAreaPermission,
}));
vi.mock("~/lib/audit/auditedTransaction", () => ({
  auditedTransaction: mocks.auditedTransaction,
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

import { ApplicationArea } from "~/zenstack/models";
import { POST } from "./route";

const post = (body: unknown, projectId = "7") =>
  (POST as any)(
    new NextRequest(
      `http://localhost/api/projects/${projectId}/cases/bulk-delete`,
      {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
      }
    ),
    { params: Promise.resolve({ projectId }) }
  );

const TX = { name: "transaction client" };

describe("POST /api/projects/[projectId]/cases/bulk-delete", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerSession.mockResolvedValue({
      user: { id: "user-1", access: "USER" },
    });
    mocks.userHasAreaPermission.mockResolvedValue(true);
    mocks.auditedTransaction.mockImplementation(
      async (fn: (tx: unknown) => unknown) => fn(TX)
    );
    mocks.softDeleteCases.mockResolvedValue({
      caseIds: [1, 2],
      announceCancelledReviews: mocks.announce,
    });
    mocks.syncCases.mockResolvedValue(true);
  });

  it("refuses a caller with no session", async () => {
    mocks.getServerSession.mockResolvedValue(null);

    expect((await post({ caseIds: [1] })).status).toBe(401);
    expect(mocks.softDeleteCases).not.toHaveBeenCalled();
  });

  it("rejects a bad project id and a bad body", async () => {
    expect((await post({ caseIds: [1] }, "abc")).status).toBe(400);
    expect((await post({ caseIds: [] })).status).toBe(400);
    expect((await post({ caseIds: [0] })).status).toBe(400);
    expect((await post({ caseIds: [1.5] })).status).toBe(400);
    expect((await post({})).status).toBe(400);
    expect(mocks.softDeleteCases).not.toHaveBeenCalled();
  });

  it("rejects more than 50,000 cases", async () => {
    const caseIds = Array.from({ length: 50001 }, (_, i) => i + 1);

    expect((await post({ caseIds })).status).toBe(400);
    expect(mocks.softDeleteCases).not.toHaveBeenCalled();
  });

  it("refuses a caller without Delete on the repository", async () => {
    mocks.userHasAreaPermission.mockResolvedValue(false);

    expect((await post({ caseIds: [1] })).status).toBe(403);
    expect(mocks.userHasAreaPermission).toHaveBeenCalledWith(
      "user-1",
      7,
      ApplicationArea.TestCaseRepository,
      "canDelete"
    );
    expect(mocks.softDeleteCases).not.toHaveBeenCalled();
  });

  it("deletes the selection in one transaction and answers with the number deleted", async () => {
    const response = await post({ caseIds: [2, 1, 2, 3] });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deleted: 2 });
    expect(mocks.auditedTransaction).toHaveBeenCalledTimes(1);
    expect(mocks.softDeleteCases).toHaveBeenCalledWith(TX, {
      projectId: 7,
      caseIds: [2, 1, 3],
    });
  });

  it("announces cancelled reviews and updates the search index once the delete is in", async () => {
    await post({ caseIds: [1, 2] });

    expect(mocks.announce).toHaveBeenCalledTimes(1);
    expect(mocks.syncCases).toHaveBeenCalledWith([1, 2], "tenant-a");
  });

  it("leaves the search index alone when nothing was deleted", async () => {
    mocks.softDeleteCases.mockResolvedValue({
      caseIds: [],
      announceCancelledReviews: mocks.announce,
    });

    const response = await post({ caseIds: [1] });

    expect(await response.json()).toEqual({ deleted: 0 });
    expect(mocks.syncCases).not.toHaveBeenCalled();
  });

  it("answers 500 and announces nothing when the delete fails", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.softDeleteCases.mockRejectedValue(new Error("deadlock"));

    expect((await post({ caseIds: [1] })).status).toBe(500);
    expect(mocks.announce).not.toHaveBeenCalled();
    expect(mocks.syncCases).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  it("answers without waiting for the search index, and survives its failure", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.syncCases.mockRejectedValue(new Error("search is down"));

    expect((await post({ caseIds: [1, 2] })).status).toBe(200);
    await Promise.resolve();
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });
});
