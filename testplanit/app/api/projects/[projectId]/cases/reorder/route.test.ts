import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  userCanAddEditArea: vi.fn(),
  runFindFirst: vi.fn(),
  executeRaw: vi.fn(),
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
  baseDb: { testRuns: { findFirst: mocks.runFindFirst } },
}));
vi.mock("~/lib/audit/auditedTransaction", () => ({
  auditedTransaction: async (fn: (tx: unknown) => unknown) =>
    fn({ $executeRaw: mocks.executeRaw }),
}));

import { ApplicationArea } from "~/zenstack/models";
import { POST } from "./route";

const post = (body: unknown, projectId = "7") =>
  (POST as any)(
    new NextRequest(
      `http://localhost/api/projects/${projectId}/cases/reorder`,
      {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
      }
    ),
    { params: Promise.resolve({ projectId }) }
  );

/** The SQL text and the bound values of the one statement the route ran. */
const statement = () => {
  const [strings, ...values] = mocks.executeRaw.mock.calls[0];
  return { sql: (strings as string[]).join("?"), values };
};

describe("POST /api/projects/[projectId]/cases/reorder", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerSession.mockResolvedValue({
      user: { id: "user-1", access: "USER" },
    });
    mocks.userCanAddEditArea.mockResolvedValue(true);
    mocks.runFindFirst.mockResolvedValue({
      isCompleted: false,
      compositionLockedAt: null,
    });
    mocks.executeRaw.mockResolvedValue(2);
  });

  it("refuses a caller with no session", async () => {
    mocks.getServerSession.mockResolvedValue(null);

    expect((await post({ positions: [{ id: 1, order: 1 }] })).status).toBe(401);
    expect(mocks.executeRaw).not.toHaveBeenCalled();
  });

  it("rejects a bad project id and a bad body", async () => {
    expect(
      (await post({ positions: [{ id: 1, order: 1 }] }, "abc")).status
    ).toBe(400);
    expect((await post({ positions: [] })).status).toBe(400);
    expect((await post({ positions: [{ id: 1, order: -1 }] })).status).toBe(
      400
    );
    expect((await post({ positions: [{ id: 0, order: 1 }] })).status).toBe(400);
    expect(mocks.executeRaw).not.toHaveBeenCalled();
  });

  it("saves repository positions in one statement, scoped to the project", async () => {
    const res = await post({
      positions: [
        { id: 30, order: 1 },
        { id: 10, order: 2 },
      ],
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ updated: 2 });
    expect(mocks.userCanAddEditArea).toHaveBeenCalledWith(
      "user-1",
      7,
      ApplicationArea.TestCaseRepository,
      "USER"
    );
    expect(mocks.executeRaw).toHaveBeenCalledTimes(1);
    const { sql, values } = statement();
    expect(sql).toContain('UPDATE "RepositoryCases"');
    expect(sql).toContain('"projectId" = ?');
    expect(values).toEqual([[30, 10], [1, 2], 7]);
    expect(mocks.runFindFirst).not.toHaveBeenCalled();
  });

  it("saves any number of positions with the same single statement", async () => {
    const positions = Array.from({ length: 12000 }, (_, index) => ({
      id: index + 1,
      order: index + 1,
    }));

    expect((await post({ positions })).status).toBe(200);

    expect(mocks.executeRaw).toHaveBeenCalledTimes(1);
    expect(statement().values[0]).toHaveLength(12000);
  });

  it("keeps the last position named for a row", async () => {
    await post({
      positions: [
        { id: 5, order: 1 },
        { id: 5, order: 9 },
      ],
    });

    expect(statement().values.slice(0, 2)).toEqual([[5], [9]]);
  });

  it("answers 403 without Add/Edit on the repository", async () => {
    mocks.userCanAddEditArea.mockResolvedValue(false);

    expect((await post({ positions: [{ id: 1, order: 1 }] })).status).toBe(403);
    expect(mocks.executeRaw).not.toHaveBeenCalled();
  });

  it("saves a run's positions against its run cases, with Add/Edit on test runs", async () => {
    const res = await post({
      testRunId: 44,
      positions: [{ id: 900, order: 3 }],
    });

    expect(res.status).toBe(200);
    expect(mocks.userCanAddEditArea).toHaveBeenCalledWith(
      "user-1",
      7,
      ApplicationArea.TestRuns,
      "USER"
    );
    expect(mocks.runFindFirst.mock.calls[0][0].where).toEqual({
      id: 44,
      projectId: 7,
      isDeleted: false,
    });
    const { sql, values } = statement();
    expect(sql).toContain('UPDATE "TestRunCases"');
    expect(sql).toContain('"testRunId" = ?');
    expect(values).toEqual([[900], [3], 44]);
  });

  it("answers 404 for a run that is not in the project", async () => {
    mocks.runFindFirst.mockResolvedValue(null);

    const res = await post({
      testRunId: 44,
      positions: [{ id: 900, order: 3 }],
    });

    expect(res.status).toBe(404);
    expect(mocks.executeRaw).not.toHaveBeenCalled();
  });

  it("answers 409 for a completed run and for a composition-locked run", async () => {
    mocks.runFindFirst.mockResolvedValue({
      isCompleted: true,
      compositionLockedAt: null,
    });
    expect(
      (await post({ testRunId: 44, positions: [{ id: 900, order: 3 }] })).status
    ).toBe(409);

    mocks.runFindFirst.mockResolvedValue({
      isCompleted: false,
      compositionLockedAt: new Date(),
    });
    expect(
      (await post({ testRunId: 44, positions: [{ id: 900, order: 3 }] })).status
    ).toBe(409);
    expect(mocks.executeRaw).not.toHaveBeenCalled();
  });

  it("answers 500 when the write fails", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    mocks.executeRaw.mockRejectedValue(new Error("connection lost"));

    expect((await post({ positions: [{ id: 1, order: 1 }] })).status).toBe(500);
    consoleError.mockRestore();
  });
});
