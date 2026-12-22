import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  emitCasesUpdated: vi.fn(),
  cancelReviews: vi.fn(),
  announce: vi.fn(),
  auditContext: vi.fn(),
}));

vi.mock("~/lib/webhooks/event-emitters/caseEvents", () => ({
  emitCasesUpdated: mocks.emitCasesUpdated,
}));
vi.mock("~/lib/services/reviewCancellation", () => ({
  cancelReviewsForDeletedEntities: mocks.cancelReviews,
  announceDeletionCancelledReviews: mocks.announce,
}));
vi.mock("~/lib/auditContext", () => ({
  getAuditContext: mocks.auditContext,
}));

import { softDeleteCases } from "./bulkCaseDelete";

const caseRow = (id: number) => ({
  id,
  projectId: 7,
  name: `Case ${id}`,
  folderId: 40,
  isDeleted: false,
  deletedAt: null as Date | null,
  deletedById: null as string | null,
});

/** A transaction client holding `live`, the cases a delete can find. */
function makeTx(live: ReturnType<typeof caseRow>[]) {
  const statements: Array<{ sql: string; values: unknown[] }> = [];
  const tx = {
    $queryRaw: vi.fn(
      async (strings: readonly string[], ...values: unknown[]) => {
        const sql = strings.join("?").replace(/\s+/g, " ").trim();
        statements.push({ sql, values });
        if (sql.startsWith("SELECT")) return live;
        const ids = values[0] as number[];
        return live
          .filter((row) => ids.includes(row.id))
          .map((row) => ({
            ...row,
            isDeleted: true,
            deletedAt: new Date("2026-12-09T00:00:00Z"),
            deletedById: "user-1",
          }));
      }
    ),
  };
  return { tx, statements };
}

const run = (tx: unknown, target: Parameters<typeof softDeleteCases>[1]) =>
  softDeleteCases(tx as never, target);

describe("softDeleteCases", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.emitCasesUpdated.mockResolvedValue(0);
    mocks.cancelReviews.mockResolvedValue([]);
    mocks.announce.mockResolvedValue(undefined);
    mocks.auditContext.mockReturnValue({ userId: "user-1", userName: "Uma" });
  });

  it("deletes a selection with one read and one write, whatever its size", async () => {
    const cases = Array.from({ length: 5000 }, (_, i) => caseRow(i + 1));
    const { tx, statements } = makeTx(cases);

    const deleted = await run(tx, {
      projectId: 7,
      caseIds: cases.map((row) => row.id),
    });

    expect(statements).toHaveLength(2);
    expect(statements[1].sql).toBe(
      'UPDATE "RepositoryCases" SET "isDeleted" = true WHERE id = ANY(?::int[]) RETURNING *'
    );
    expect(statements[1].values[0]).toHaveLength(5000);
    expect(deleted.caseIds).toHaveLength(5000);
  });

  it("reads the listed cases of this project that are not deleted yet, and locks them", async () => {
    const { tx, statements } = makeTx([caseRow(1)]);

    await run(tx, { projectId: 7, caseIds: [1, 2] });

    const read = statements[0];
    expect(read.sql).toContain("id = ANY(?::int[])");
    expect(read.sql).toContain('"projectId" = ?');
    expect(read.sql).toContain('"isDeleted" = false');
    expect(read.sql).toContain("FOR UPDATE");
    expect(read.values).toEqual([[1, 2], 7]);
  });

  it("finds the cases of a folder list when asked for folders", async () => {
    const { tx, statements } = makeTx([caseRow(1), caseRow(2)]);

    const deleted = await run(tx, { projectId: 7, folderIds: [40, 41] });

    expect(statements[0].sql).toContain('"folderId" = ANY(?::int[])');
    expect(statements[0].values).toEqual([[40, 41], 7]);
    expect(statements[1].values).toEqual([[1, 2]]);
    expect(deleted.caseIds).toEqual([1, 2]);
  });

  it("writes nothing when no listed case is live in the project", async () => {
    const { tx, statements } = makeTx([]);

    const deleted = await run(tx, { projectId: 7, caseIds: [1, 2] });

    expect(deleted.caseIds).toEqual([]);
    expect(statements).toHaveLength(1);
    expect(mocks.emitCasesUpdated).not.toHaveBeenCalled();
    expect(mocks.cancelReviews).not.toHaveBeenCalled();
    deleted.announceCancelledReviews();
    expect(mocks.announce).not.toHaveBeenCalled();
  });

  it("reports each delete with the row before it and the row the database stamped", async () => {
    const { tx } = makeTx([caseRow(1), caseRow(2)]);

    await run(tx, { projectId: 7, caseIds: [1, 2] });

    expect(mocks.emitCasesUpdated).toHaveBeenCalledTimes(1);
    const [pairs, client] = mocks.emitCasesUpdated.mock.calls[0];
    expect(client).toBe(tx);
    expect(pairs).toHaveLength(2);
    expect(pairs[1].before).toMatchObject({
      id: 2,
      isDeleted: false,
      deletedById: null,
    });
    expect(pairs[1].after).toMatchObject({
      id: 2,
      isDeleted: true,
      deletedById: "user-1",
    });
  });

  it("cancels the reviews the cases had in flight, in the same transaction", async () => {
    const { tx } = makeTx([caseRow(1), caseRow(2)]);

    await run(tx, { projectId: 7, caseIds: [1, 2] });

    expect(mocks.cancelReviews).toHaveBeenCalledWith(tx, "CASE", [1, 2]);
  });

  it("announces the cancelled reviews only when asked, with the case names and the actor", async () => {
    const cancelled = [{ id: "rr-1", entityId: 2 }];
    mocks.cancelReviews.mockResolvedValue(cancelled);
    const { tx } = makeTx([caseRow(1), caseRow(2)]);

    const deleted = await run(tx, { projectId: 7, caseIds: [1, 2] });

    expect(mocks.announce).not.toHaveBeenCalled();
    deleted.announceCancelledReviews();
    expect(mocks.announce).toHaveBeenCalledTimes(1);
    const [rows, names, actor] = mocks.announce.mock.calls[0];
    expect(rows).toBe(cancelled);
    expect([...names]).toEqual([
      [1, "Case 1"],
      [2, "Case 2"],
    ]);
    expect(actor).toEqual({ userId: "user-1", userName: "Uma" });
  });

  it("does not let a failed announcement escape", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.cancelReviews.mockResolvedValue([{ id: "rr-1", entityId: 1 }]);
    mocks.announce.mockRejectedValue(new Error("mail is down"));
    const { tx } = makeTx([caseRow(1)]);

    const deleted = await run(tx, { projectId: 7, caseIds: [1] });

    expect(() => deleted.announceCancelledReviews()).not.toThrow();
    await Promise.resolve();
    await Promise.resolve();
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });
});
