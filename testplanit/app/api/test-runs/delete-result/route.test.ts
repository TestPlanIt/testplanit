import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "./route";

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/api-token-auth", () => ({ authenticateRequest: vi.fn() }));

const { mockUserCanDeleteResults } = vi.hoisted(() => ({
  mockUserCanDeleteResults: vi.fn(),
}));
vi.mock("~/lib/services/resultGuards", () => ({
  userCanDeleteResults: (...args: unknown[]) =>
    mockUserCanDeleteResults(...args),
}));

vi.mock("~/lib/db", () => ({
  baseDb: {
    user: { findUnique: vi.fn() },
    testRunResults: { findFirst: vi.fn(), findMany: vi.fn() },
    testRunCaseIteration: { findFirst: vi.fn() },
  },
}));

const { mockAssertResultEditWindowOpen } = vi.hoisted(() => ({
  mockAssertResultEditWindowOpen: vi.fn(),
}));
vi.mock("~/lib/services/editWindow", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/services/editWindow")>()),
  assertResultEditWindowOpen: (...args: unknown[]) =>
    mockAssertResultEditWindowOpen(...args),
}));

const { txMock } = vi.hoisted(() => ({
  txMock: {
    testRunResults: {
      update: vi.fn(),
      updateMany: vi.fn(),
      findFirst: vi.fn(),
    },
    jUnitTestResult: { findFirst: vi.fn() },
    testRunCases: { update: vi.fn(), findUnique: vi.fn() },
    testRunCaseIteration: { update: vi.fn(), findMany: vi.fn() },
    status: { findMany: vi.fn() },
  },
}));
vi.mock("~/lib/audit/auditedTransaction", () => ({
  auditedTransaction: vi.fn((fn: (tx: unknown) => Promise<unknown>) =>
    fn(txMock)
  ),
}));

import { getServerSession } from "next-auth";
import { authenticateRequest } from "~/lib/api-token-auth";
import { baseDb } from "~/lib/db";

/** Whether a stored row satisfies an equality-only `where`. */
const matches = (row: any, where: any): boolean =>
  Object.entries(where).every(([key, wanted]) =>
    wanted !== null && typeof wanted === "object"
      ? row[key] != null && matches(row[key], wanted)
      : row[key] === wanted
  );

/**
 * Deleting a result used to go straight through the model API, flipping
 * `isDeleted` and nothing else — so the run kept reporting the outcome of a
 * result that was no longer in the history.
 */
describe("Delete Result API Route", () => {
  const createRequest = (body: unknown) =>
    new NextRequest("http://localhost/api/test-runs/delete-result", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  const baseExisting = {
    id: 468927,
    testRunCaseId: 850743,
    iterationId: null as number | null,
    testRunCase: {
      assignedToId: "user-1",
      testRun: {
        name: "ABT-38594",
        createdById: "user-1",
        projectId: 2,
        isCompleted: false,
      },
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: "user-1" },
    } as never);
    vi.mocked(authenticateRequest).mockResolvedValue({
      authenticated: true,
      user: { userId: "user-1" },
    } as never);
    vi.mocked(baseDb.user.findUnique).mockResolvedValue({
      id: "user-1",
      access: "USER",
    } as never);
    mockUserCanDeleteResults.mockResolvedValue(true);
    mockAssertResultEditWindowOpen.mockResolvedValue(undefined);
    vi.mocked(baseDb.testRunResults.findMany).mockResolvedValue([] as never);
    txMock.testRunResults.update.mockResolvedValue({ id: 468927 });
    txMock.testRunCases.findUnique.mockResolvedValue({
      testRunId: 1,
      repositoryCaseId: 55,
      testRun: { testRunType: "REGULAR" },
    });
    txMock.jUnitTestResult.findFirst.mockResolvedValue(null);
  });

  it("looks the result up only in a live run, project and run case", async () => {
    vi.mocked(baseDb.testRunResults.findFirst).mockResolvedValue(
      baseExisting as never
    );

    await POST(createRequest({ resultId: 468927 }));

    expect(baseDb.testRunResults.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 468927,
          isDeleted: false,
          testRun: { isDeleted: false, project: { isDeleted: false } },
          testRunCase: { isDeleted: false },
        },
      })
    );
  });

  it("soft-deletes the result and falls the case back to the surviving result", async () => {
    vi.mocked(baseDb.testRunResults.findFirst).mockResolvedValue(
      baseExisting as never
    );
    txMock.testRunResults.findFirst.mockResolvedValue({
      id: 468926,
      statusId: 3,
      status: { systemName: "failed" },
      executedAt: new Date("2026-11-30T10:00:00Z"),
    });

    const res = await POST(createRequest({ resultId: 468927 }));

    expect(res.status).toBe(200);
    expect(txMock.testRunResults.update).toHaveBeenCalledWith({
      where: { id: 468927 },
      data: { isDeleted: true },
    });
    expect(txMock.testRunCases.update).toHaveBeenCalledWith({
      where: { id: 850743 },
      data: { statusId: 3 },
    });
  });

  it("clears the case to untested when the last result is removed", async () => {
    vi.mocked(baseDb.testRunResults.findFirst).mockResolvedValue(
      baseExisting as never
    );
    txMock.testRunResults.findFirst.mockResolvedValue(null);

    const res = await POST(createRequest({ resultId: 468927 }));

    expect(res.status).toBe(200);
    expect(txMock.testRunCases.update).toHaveBeenCalledWith({
      where: { id: 850743 },
      data: { statusId: null },
    });
  });

  it("rejects a delete on a completed run without writing", async () => {
    vi.mocked(baseDb.testRunResults.findFirst).mockResolvedValue({
      ...baseExisting,
      testRunCase: {
        ...baseExisting.testRunCase,
        testRun: { ...baseExisting.testRunCase.testRun, isCompleted: true },
      },
    } as never);

    const res = await POST(createRequest({ resultId: 468927 }));

    expect(res.status).toBe(409);
    expect(txMock.testRunResults.update).not.toHaveBeenCalled();
  });

  it("rejects a delete after the result's edit window without writing", async () => {
    vi.mocked(baseDb.testRunResults.findFirst).mockResolvedValue(
      baseExisting as never
    );
    const { EditWindowExpiredError } =
      await import("~/lib/services/editWindow");
    mockAssertResultEditWindowOpen.mockRejectedValue(
      new EditWindowExpiredError()
    );

    const res = await POST(createRequest({ resultId: 468927 }));

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "EDIT_WINDOW_EXPIRED" });
    expect(mockAssertResultEditWindowOpen).toHaveBeenCalledWith(
      baseDb,
      468927,
      expect.anything()
    );
    expect(txMock.testRunResults.update).not.toHaveBeenCalled();
  });

  it("rejects a caller who may not delete results", async () => {
    vi.mocked(baseDb.user.findUnique).mockResolvedValue({
      id: "user-2",
      access: "USER",
    } as never);
    vi.mocked(baseDb.testRunResults.findFirst).mockResolvedValue(
      baseExisting as never
    );
    mockUserCanDeleteResults.mockResolvedValue(false);

    const res = await POST(createRequest({ resultId: 468927 }));

    expect(res.status).toBe(403);
    expect(mockUserCanDeleteResults).toHaveBeenCalledWith("user-2", 2, {
      testRunCreatedById: "user-1",
      assignedToId: "user-1",
    });
    expect(txMock.testRunResults.update).not.toHaveBeenCalled();
  });

  it("404s for an already-deleted or missing result", async () => {
    vi.mocked(baseDb.testRunResults.findFirst).mockResolvedValue(null as never);

    const res = await POST(createRequest({ resultId: 468927 }));

    expect(res.status).toBe(404);
    expect(txMock.testRunResults.update).not.toHaveBeenCalled();
  });

  describe("in a run or project that is in the trash", () => {
    const { testRun } = baseExisting.testRunCase;

    describe.each([
      ["run", { ...testRun, isDeleted: true, project: { isDeleted: false } }],
      [
        "project",
        { ...testRun, isDeleted: false, project: { isDeleted: true } },
      ],
    ])("deleted %s", (_what, run) => {
      const testRunCase = {
        ...baseExisting.testRunCase,
        isDeleted: false,
        testRun: run,
      };

      it("404s for a result without writing", async () => {
        const row = {
          ...baseExisting,
          isDeleted: false,
          testRun: run,
          testRunCase,
        };
        vi.mocked(baseDb.testRunResults.findFirst).mockImplementation((async ({
          where,
        }: any) => (matches(row, where) ? row : null)) as never);

        const res = await POST(createRequest({ resultId: 468927 }));

        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({
          error: "Test run result not found",
          code: "RESULT_NOT_FOUND",
        });
        expect(txMock.testRunResults.update).not.toHaveBeenCalled();
        expect(txMock.testRunCases.update).not.toHaveBeenCalled();
      });

      it("404s for an iteration without writing", async () => {
        const row = {
          id: 500,
          testRunCaseId: 850743,
          isDeleted: false,
          testRunCase,
        };
        vi.mocked(baseDb.testRunCaseIteration.findFirst).mockImplementation(
          (async ({ where }: any) =>
            matches(row, where) ? row : null) as never
        );

        const res = await POST(createRequest({ iterationId: 500 }));

        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({
          error: "Iteration not found",
          code: "ITERATION_NOT_FOUND",
        });
        expect(txMock.testRunResults.updateMany).not.toHaveBeenCalled();
        expect(txMock.testRunCaseIteration.update).not.toHaveBeenCalled();
      });
    });
  });

  describe("resetting an iteration", () => {
    const iteration = {
      id: 500,
      testRunCaseId: 850743,
      testRunCase: baseExisting.testRunCase,
    };

    it("removes every live result on the iteration and returns it to Pending", async () => {
      vi.mocked(baseDb.testRunCaseIteration.findFirst).mockResolvedValue(
        iteration as never
      );
      txMock.testRunResults.findFirst.mockResolvedValue(null);
      txMock.testRunCaseIteration.findMany.mockResolvedValue([
        { statusId: null, status: null },
      ]);
      txMock.status.findMany.mockResolvedValue([]);

      const res = await POST(createRequest({ iterationId: 500 }));

      expect(res.status).toBe(200);
      expect(baseDb.testRunCaseIteration.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 500,
            isDeleted: false,
            testRunCase: {
              isDeleted: false,
              testRun: { isDeleted: false, project: { isDeleted: false } },
            },
          },
        })
      );
      expect(txMock.testRunResults.updateMany).toHaveBeenCalledWith({
        where: { iterationId: 500, isDeleted: false },
        data: { isDeleted: true },
      });
      expect(txMock.testRunResults.update).not.toHaveBeenCalled();
      expect(txMock.testRunCaseIteration.update).toHaveBeenCalledWith({
        where: { id: 500 },
        data: { statusId: null, isCompleted: false, completedAt: null },
      });
    });

    it("refuses when any live result on the iteration is past its edit window, without writing", async () => {
      vi.mocked(baseDb.testRunCaseIteration.findFirst).mockResolvedValue(
        iteration as never
      );
      vi.mocked(baseDb.testRunResults.findMany).mockResolvedValue([
        { id: 71 },
        { id: 72 },
      ] as never);
      const { EditWindowExpiredError } =
        await import("~/lib/services/editWindow");
      mockAssertResultEditWindowOpen.mockImplementation(
        async (_client: unknown, resultId: number) => {
          if (resultId === 72) throw new EditWindowExpiredError();
        }
      );

      const res = await POST(createRequest({ iterationId: 500 }));

      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: "EDIT_WINDOW_EXPIRED" });
      expect(baseDb.testRunResults.findMany).toHaveBeenCalledWith({
        where: { iterationId: 500, isDeleted: false },
        select: { id: true },
      });
      expect(
        mockAssertResultEditWindowOpen.mock.calls.map((call) => call[1])
      ).toEqual([71, 72]);
      expect(txMock.testRunResults.updateMany).not.toHaveBeenCalled();
    });

    it("refuses on a completed run without writing", async () => {
      vi.mocked(baseDb.testRunCaseIteration.findFirst).mockResolvedValue({
        ...iteration,
        testRunCase: {
          ...iteration.testRunCase,
          testRun: { ...iteration.testRunCase.testRun, isCompleted: true },
        },
      } as never);

      const res = await POST(createRequest({ iterationId: 500 }));

      expect(res.status).toBe(409);
      expect(txMock.testRunResults.updateMany).not.toHaveBeenCalled();
    });

    it("refuses a caller without result permissions", async () => {
      vi.mocked(baseDb.testRunCaseIteration.findFirst).mockResolvedValue(
        iteration as never
      );
      mockUserCanDeleteResults.mockResolvedValue(false);

      const res = await POST(createRequest({ iterationId: 500 }));

      expect(res.status).toBe(403);
      expect(txMock.testRunResults.updateMany).not.toHaveBeenCalled();
    });

    it("404s for a missing or removed iteration", async () => {
      vi.mocked(baseDb.testRunCaseIteration.findFirst).mockResolvedValue(null);

      const res = await POST(createRequest({ iterationId: 500 }));

      expect(res.status).toBe(404);
      expect((await res.json()).code).toBe("ITERATION_NOT_FOUND");
    });
  });

  it("rejects a malformed body", async () => {
    const res = await POST(createRequest({ resultId: "nope" }));

    expect(res.status).toBe(400);
    expect(txMock.testRunResults.update).not.toHaveBeenCalled();
  });
});
