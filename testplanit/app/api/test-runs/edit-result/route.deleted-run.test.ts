import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findResult: vi.fn(),
  transaction: vi.fn(),
  canMutate: vi.fn(),
}));

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(async () => ({ user: { id: "user-1" } })),
}));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/api-token-auth", () => ({
  authenticateRequest: vi.fn(async () => ({
    authenticated: true,
    user: { userId: "user-1" },
  })),
}));
vi.mock("~/lib/db", () => ({
  baseDb: {
    user: { findUnique: vi.fn(async () => ({ id: "user-1", access: "USER" })) },
    testRunResults: { findFirst: mocks.findResult },
  },
}));
vi.mock("~/lib/services/resultGuards", () => ({
  userCanMutateResults: mocks.canMutate,
}));
vi.mock("~/lib/services/issueAccess", () => ({ userMayLinkIssues: vi.fn() }));
vi.mock("~/lib/services/dependencyGate", () => ({
  findUnblockedDependants: vi.fn(),
}));
vi.mock("~/lib/services/dependencyHandoff", () => ({
  notifyUnblockedDependants: vi.fn(),
}));
vi.mock("~/lib/audit/auditedTransaction", () => ({
  auditedTransaction: mocks.transaction,
}));

import { POST } from "./route";

/** Whether a stored row satisfies an equality-only `where`. */
const matches = (row: any, where: any): boolean =>
  Object.entries(where).every(([key, wanted]) =>
    wanted !== null && typeof wanted === "object"
      ? row[key] != null && matches(row[key], wanted)
      : row[key] === wanted
  );

const editResult = (run: {
  isDeleted: boolean;
  projectDeleted: boolean;
  caseRemoved?: boolean;
}) => {
  const testRun = {
    id: 1,
    isDeleted: run.isDeleted,
    createdById: "user-1",
    projectId: 2,
    isCompleted: false,
    project: { isDeleted: run.projectDeleted },
  };
  const row = {
    id: 9,
    isDeleted: false,
    testRun,
    testRunCase: {
      isDeleted: run.caseRemoved === true,
      assignedToId: null,
      testRun,
    },
  };
  mocks.findResult.mockImplementation(async ({ where }) =>
    matches(row, where) ? row : null
  );
  return POST(
    new NextRequest("http://localhost/api/test-runs/edit-result", {
      method: "POST",
      body: JSON.stringify({ resultId: 9, statusId: 2 }),
    })
  );
};

describe("editing a result of a run in the trash", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.canMutate.mockResolvedValue(false);
  });

  it.each([
    ["run", { isDeleted: true, projectDeleted: false }],
    ["project", { isDeleted: false, projectDeleted: true }],
    [
      "run case",
      { isDeleted: false, projectDeleted: false, caseRemoved: true },
    ],
  ])("answers 404 for a deleted %s without writing", async (_what, run) => {
    const res = await editResult(run);

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: "Test run result not found",
      code: "RESULT_NOT_FOUND",
    });
    expect(mocks.canMutate).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("finds the result of a live run and goes on to the permission check", async () => {
    const res = await editResult({ isDeleted: false, projectDeleted: false });

    expect(res.status).toBe(403);
    expect(mocks.canMutate).toHaveBeenCalled();
  });
});
