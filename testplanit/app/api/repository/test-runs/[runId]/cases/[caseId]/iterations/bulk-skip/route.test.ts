import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  runCaseFindFirst: vi.fn(),
  statusFindFirst: vi.fn(),
  userCanMutateResults: vi.fn(),
  auditedTransaction: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: unknown) => handler,
}));
vi.mock("~/lib/auditContext", () => ({ updateAuditContext: vi.fn() }));
vi.mock("~/lib/auth/utils", () => ({
  getEnhancedDb: vi.fn(async () => ({
    testRunCases: { findFirst: mocks.runCaseFindFirst },
  })),
}));
vi.mock("~/lib/db", () => ({
  baseDb: { status: { findFirst: mocks.statusFindFirst } },
}));
vi.mock("~/lib/audit/auditedTransaction", () => ({
  auditedTransaction: mocks.auditedTransaction,
}));
vi.mock("~/lib/services/resultGuards", () => ({
  userCanMutateResults: mocks.userCanMutateResults,
}));

import { POST } from "./route";

const call = () =>
  (POST as any)(
    new NextRequest("http://localhost/x", {
      method: "POST",
      body: JSON.stringify({ iterationIds: [1, 2], statusId: 4 }),
    }),
    { params: Promise.resolve({ runId: "9", caseId: "30" }) }
  );

const runCase = {
  id: 30,
  repositoryCaseId: 5,
  assignedToId: "assignee",
  testRun: {
    projectId: 3,
    createdById: "run-owner",
    isCompleted: false,
    project: { enforceCaseDependencies: false },
  },
  repositoryCase: { currentVersion: 1 },
};

describe("POST bulk-skip permission", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerSession.mockResolvedValue({ user: { id: "viewer" } });
    mocks.runCaseFindFirst.mockResolvedValue(runCase);
    mocks.statusFindFirst.mockResolvedValue(null);
  });

  it("looks the run case up in a live run and project", async () => {
    mocks.runCaseFindFirst.mockResolvedValue(null);
    expect((await call()).status).toBe(404);
    expect(mocks.runCaseFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 30,
          testRunId: 9,
          isDeleted: false,
          testRun: { isDeleted: false, project: { isDeleted: false } },
        },
      })
    );
  });

  it("refuses a user who cannot record results, before anything is written", async () => {
    mocks.userCanMutateResults.mockResolvedValue(false);

    const response = await call();

    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("PERMISSION_DENIED");
    expect(mocks.userCanMutateResults).toHaveBeenCalledWith("viewer", 3, {
      testRunCreatedById: "run-owner",
      assignedToId: "assignee",
    });
    expect(mocks.statusFindFirst).not.toHaveBeenCalled();
    expect(mocks.auditedTransaction).not.toHaveBeenCalled();
  });

  it("lets a user who can record results through to the status check", async () => {
    mocks.userCanMutateResults.mockResolvedValue(true);

    const response = await call();

    expect(response.status).toBe(422);
    expect(mocks.statusFindFirst).toHaveBeenCalled();
  });
});
