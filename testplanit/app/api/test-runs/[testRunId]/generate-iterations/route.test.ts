import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateRequest: vi.fn(),
  userCanAddEditArea: vi.fn(),
  runFindFirst: vi.fn(),
  runCasesFindMany: vi.fn(),
  resolveInputs: vi.fn(),
  materializeIterations: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: vi.fn(async () => null) }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: unknown) => handler,
}));
vi.mock("~/lib/api-token-auth", () => ({
  authenticateRequest: mocks.authenticateRequest,
}));
vi.mock("~/lib/services/projectPermissions", () => ({
  userCanAddEditArea: mocks.userCanAddEditArea,
}));
vi.mock("~/lib/db", () => ({
  baseDb: { testRunCases: { findMany: mocks.runCasesFindMany } },
}));
vi.mock("~/lib/auth/utils", () => ({
  getEnhancedDb: vi.fn(async () => ({
    testRuns: { findFirst: mocks.runFindFirst },
  })),
}));
vi.mock("~/lib/audit/auditedTransaction", () => ({
  auditedTransaction: async (fn: (tx: unknown) => unknown) => fn({}),
}));
vi.mock("~/lib/services/iterationFanOut", () => ({
  materializeIterations: mocks.materializeIterations,
  WITHOUT_ITERATIONS: { iterations: { none: { isDeleted: false } } },
}));
vi.mock("~/lib/services/preflightCaseInputs", () => ({
  resolvePreflightCaseInputs: mocks.resolveInputs,
}));
vi.mock("~/lib/services/auditLog", () => ({
  captureAuditEvent: vi.fn(async () => undefined),
}));
vi.mock("~/lib/queues", () => ({ getIterationGenerationQueue: vi.fn() }));
vi.mock("@/lib/multiTenantDb", () => ({ getCurrentTenantId: vi.fn() }));

import { POST } from "./route";

const call = () =>
  (POST as any)(new Request("http://localhost/x", { method: "POST" }), {
    params: Promise.resolve({ testRunId: "42" }),
  });

describe("POST /api/test-runs/[testRunId]/generate-iterations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateRequest.mockResolvedValue({
      authenticated: true,
      user: { userId: "token-user", access: "USER" },
    });
    mocks.userCanAddEditArea.mockResolvedValue(true);
    mocks.runFindFirst.mockResolvedValue({
      id: 42,
      projectId: 7,
      configId: null,
    });
    mocks.runCasesFindMany.mockResolvedValue([{ repositoryCaseId: 1 }]);
    mocks.resolveInputs.mockResolvedValue([
      { caseId: 1, caseTitle: "Login", hasParameters: true, rowCount: 3 },
    ]);
    mocks.materializeIterations.mockResolvedValue({
      iterationCount: 3,
      parameterizedRunCaseCount: 1,
      perRunCase: [],
    });
  });

  it("accepts an API token and generates the iterations", async () => {
    const res = await call();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ async: false, iterationCount: 3 });
    expect(mocks.materializeIterations).toHaveBeenCalledWith(42, {});
  });

  it("answers 404 for a run in the trash, generating nothing", async () => {
    const run = { id: 42, projectId: 7, configId: null };
    mocks.runFindFirst.mockImplementation(async ({ where }) =>
      where.isDeleted === false ? null : run
    );
    const res = await call();

    expect(res.status).toBe(404);
    expect(mocks.materializeIterations).not.toHaveBeenCalled();
  });

  it("counts only the run cases that have no iterations yet", async () => {
    await call();
    expect(mocks.runCasesFindMany.mock.calls[0][0].where).toEqual({
      testRunId: 42,
      isDeleted: false,
      repositoryCase: { hasParameters: true, isDeleted: false },
      iterations: { none: { isDeleted: false } },
    });
  });

  it("refuses a run whose shared dataset rows go over the cap", async () => {
    mocks.resolveInputs.mockResolvedValue([
      {
        caseId: 1,
        caseTitle: "Login",
        hasParameters: true,
        rowCount: 0,
        assignedRowCount: 5001,
      },
    ]);
    const res = await call();
    expect(res.status).toBe(422);
    expect(mocks.resolveInputs).toHaveBeenCalledWith(expect.anything(), {
      caseIds: [1],
      projectId: 7,
    });
    expect(mocks.materializeIterations).not.toHaveBeenCalled();
  });

  it.each([
    ["a completed run", { isCompleted: true }, "RUN_COMPLETED"],
    [
      "a run whose cases are locked",
      { compositionLockedAt: new Date() },
      "RUN_LOCKED",
    ],
  ])("generates nothing for %s", async (_name, state, code) => {
    mocks.runFindFirst.mockResolvedValue({
      id: 42,
      projectId: 7,
      configId: null,
      ...state,
    });

    const res = await call();

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe(code);
    expect(mocks.materializeIterations).not.toHaveBeenCalled();
  });

  it("requires add/edit on test runs", async () => {
    mocks.userCanAddEditArea.mockResolvedValue(false);
    const res = await call();

    expect(res.status).toBe(403);
    expect(mocks.userCanAddEditArea).toHaveBeenCalledWith(
      "token-user",
      7,
      "TestRuns",
      "USER"
    );
    expect(mocks.materializeIterations).not.toHaveBeenCalled();
  });

  it("passes an authentication failure through", async () => {
    mocks.authenticateRequest.mockResolvedValue({
      authenticated: false,
      error: "Token is read-only",
      errorCode: "READ_ONLY_TOKEN",
      status: 403,
    });
    const res = await call();

    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("READ_ONLY_TOKEN");
  });
});
