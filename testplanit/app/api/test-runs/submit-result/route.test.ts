import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The run-case lookup reads tables these fake clients do not have; the
// snapshot's own flags are what these tests exercise.
vi.mock("~/lib/services/sensitiveColumns", async (original) => ({
  ...(await original<typeof import("~/lib/services/sensitiveColumns")>()),
  sensitiveNamesByRunCase: vi.fn(async () => new Map()),
}));

// Add/Edit on Issues, which is asked for before an issue is created or a
// link to one is written. `mayEdit` is what the user is taken to have.
// `otherProjects` are the ids of issues written in the app for another project.
const issueAccess = vi.hoisted(() => ({
  mayEdit: true,
  otherProjects: [] as number[],
}));
vi.mock("~/lib/services/issueAccess", () => ({
  userMayEditIssues: async () => issueAccess.mayEdit,
  userMayLinkIssues: async (
    _userId: string,
    _projectId: number,
    issueIds: readonly number[]
  ) => issueIds.length === 0 || issueAccess.mayEdit,
  issuesOfOtherProjects: async (
    _projectId: number,
    issueIds: readonly number[]
  ) => issueIds.filter((id) => issueAccess.otherProjects.includes(id)),
  resolveIssueProjects: async () => new Set<number>(),
}));
beforeEach(() => {
  issueAccess.mayEdit = true;
  issueAccess.otherProjects = [];
});
import { POST } from "./route";

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("~/server/auth", () => ({
  authOptions: {},
}));

vi.mock("~/lib/api-token-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("~/lib/db", () => ({
  baseDb: {
    user: {
      findUnique: vi.fn(),
    },
    testRunCases: {
      findFirst: vi.fn(),
      count: vi.fn(),
    },
    testRunResults: {
      findFirst: vi.fn(),
    },
    status: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      count: vi.fn(),
    },
    steps: { findMany: vi.fn() },
    sharedStepItem: { findMany: vi.fn() },
    templateResultAssignment: {
      findMany: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

// Restricted result fields: nothing is refused unless a test says so.
const restrictedMocks = vi.hoisted(() => ({
  findRefused: vi.fn(async (): Promise<string | null> => null),
}));
vi.mock("~/lib/restrictedFieldGuard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/restrictedFieldGuard")>()),
  findRefusedRestrictedResultField: restrictedMocks.findRefused,
}));

vi.mock("~/services/repositoryCaseSync", () => ({
  syncRepositoryCaseToElasticsearch: vi.fn().mockResolvedValue(true),
}));

// The run-progress prompt asks the shared readiness predicate, which counts
// open cases AND open iterations. Mocked so these tests stay about the route's
// branching; the predicate's own SQL is covered by runReadyCheck's unit and
// live-DB suites.
const { evaluateRunReadiness } = vi.hoisted(() => ({
  evaluateRunReadiness: vi.fn(),
}));
vi.mock("~/lib/services/runReadyCheck", () => ({ evaluateRunReadiness }));

const { mockUserCanMutateResults } = vi.hoisted(() => ({
  mockUserCanMutateResults: vi.fn(),
}));
vi.mock("~/lib/services/resultGuards", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/services/resultGuards")>()),
  userCanMutateResults: (...args: unknown[]) =>
    mockUserCanMutateResults(...args),
}));

// The automated flip snapshots the case so Automation Trends can see the
// manual→automated transition on the version timeline. The real service reads
// the case back with its full relation graph, which the tx mock does not model.
vi.mock("~/lib/services/testCaseVersionService", () => ({
  createTestCaseVersionInTransaction: vi.fn().mockResolvedValue({ id: 4242 }),
}));

// Dependency gate + handoff. The gate's own query logic is covered by
// lib/services/dependencyGate.test.ts; here the route's contract is under
// test: when it consults the gate, where it rejects, and whom it notifies.
const dependencyMocks = vi.hoisted(() => ({
  assertDependencyGateOpen: vi.fn().mockResolvedValue(undefined),
  findUnblockedDependants: vi.fn().mockResolvedValue([]),
  notifyUnblockedDependants: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("~/lib/services/dependencyGate", () => ({
  assertDependencyGateOpen: dependencyMocks.assertDependencyGateOpen,
  findUnblockedDependants: dependencyMocks.findUnblockedDependants,
}));
vi.mock("~/lib/services/dependencyHandoff", () => ({
  notifyUnblockedDependants: dependencyMocks.notifyUnblockedDependants,
}));

// Spy on updateAuditContext while keeping the rest of the module real so the
// withAuditContext wrapper (runWithAuditContext / extractAuditContextFromHeaders)
// still works. Lets us assert the acting user is stamped onto the audit-context
// frame so the request's audit rows are attributed (and not "System").
const { updateAuditContext } = vi.hoisted(() => ({
  updateAuditContext: vi.fn(),
}));
vi.mock("~/lib/auditContext", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/auditContext")>();
  return { ...actual, updateAuditContext };
});

import { getServerSession } from "next-auth";
import { authenticateRequest } from "~/lib/api-token-auth";
import { baseDb } from "~/lib/db";
import { syncRepositoryCaseToElasticsearch } from "~/services/repositoryCaseSync";
import { createTestCaseVersionInTransaction } from "~/lib/services/testCaseVersionService";
import { DependencyGateError } from "~/lib/utils/errors";

describe("Submit Result API Route", () => {
  /** The submitted status, as the iteration rollup reads it. */
  const rollupPassed = {
    id: 2,
    systemName: "passed",
    isSuccess: true,
    isFailure: false,
    isCompleted: true,
  };

  const validBody = {
    testRunId: 1,
    testRunCaseId: 10,
    statusId: 2,
    attempt: 1,
    testRunCaseVersion: 1,
    inProgressStateId: 3,
  };

  const createRequest = (body: unknown) =>
    new NextRequest("http://localhost/api/test-runs/submit-result", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  const baseUser = {
    id: "user-1",
    access: "USER",
  };

  const baseRunCase = {
    id: 10,
    assignedToId: null,
    repositoryCaseId: 55,
    repositoryCase: { automated: false, templateId: 7 },
    testRun: {
      id: 1,
      projectId: 3,
      createdById: "run-owner",
      testRunType: "REGULAR",
      project: {
        requireResultFlipJustification: true,
      },
    },
  };

  let txMocks: {
    $executeRaw: ReturnType<typeof vi.fn>;
    $queryRaw: ReturnType<typeof vi.fn>;
    testRunResults: {
      create: ReturnType<typeof vi.fn>;
      findFirst: ReturnType<typeof vi.fn>;
    };
    resultFieldValues: {
      createMany: ReturnType<typeof vi.fn>;
    };
    testRunStepResults: {
      create: ReturnType<typeof vi.fn>;
    };
    testRunCases: {
      update: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
    repositoryCases: {
      update: ReturnType<typeof vi.fn>;
    };
    testRunCaseIteration: {
      findFirst: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    testRunCaseDataSetSnapshot: {
      findUnique: ReturnType<typeof vi.fn>;
    };
    status: {
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
    testRuns: {
      update: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
    workflows: {
      findUnique: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
    };
    reviewRequest: {
      findFirst: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
    appConfig: {
      findUnique: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (getServerSession as any).mockResolvedValue({ user: { id: "user-1" } });
    (authenticateRequest as any).mockResolvedValue({
      authenticated: true,
      user: { userId: "user-1", access: "USER" },
    });
    (baseDb.user.findUnique as any).mockResolvedValue(baseUser);
    mockUserCanMutateResults.mockResolvedValue(true);
    (baseDb.testRunCases.findFirst as any).mockResolvedValue(baseRunCase);
    // Run-progress default: work is still outstanding, so the
    // all-cases-completed prompt stays off for every pre-existing test path.
    evaluateRunReadiness.mockReset();
    evaluateRunReadiness.mockResolvedValue({
      liveCases: 1,
      openCases: 1,
      openIterations: 0,
      isReady: false,
    });
    // Justification-on-override defaults: no prior attempt → check is a no-op,
    // so every pre-existing test path is unaffected.
    (baseDb.testRunResults.findFirst as any).mockResolvedValue(null);
    (baseDb.status.findMany as any).mockResolvedValue([]);
    // Required-result-fields default: no required fields → check is a no-op,
    // so every pre-existing test path is unaffected.
    (baseDb.templateResultAssignment.findMany as any).mockResolvedValue([]);

    txMocks = {
      // auditedTransaction sets the app.audit_context GUC as the first
      // statement inside the transaction via tx.$executeRaw; the tx client
      // handed to the route callback must expose these raw helpers.
      $executeRaw: vi.fn().mockResolvedValue([]),
      $queryRaw: vi.fn().mockResolvedValue([]),
      testRunResults: {
        create: vi.fn().mockResolvedValue({ id: 999 }),
        findFirst: vi.fn().mockResolvedValue(null),
      },
      resultFieldValues: {
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      testRunStepResults: {
        create: vi.fn().mockResolvedValue({ id: 1 }),
      },
      testRunCases: {
        update: vi.fn().mockResolvedValue({ id: 10 }),
        // Post-write pass state read by the dependency handoff.
        findUnique: vi.fn().mockResolvedValue({ status: { isSuccess: true } }),
      },
      repositoryCases: {
        update: vi.fn().mockResolvedValue({ id: 55 }),
      },
      // Parameterized-case branch. Defaults describe one passed iteration of
      // three, which is the shape that made the run-progress prompt fire
      // early: the rollup ignores the two statusId=null rows and marks the
      // run-case Passed.
      testRunCaseIteration: {
        findFirst: vi
          .fn()
          .mockResolvedValue({ id: 7, rowIndex: 0, valuesJson: {} }),
        findMany: vi.fn().mockResolvedValue([
          { statusId: 2, status: rollupPassed },
          { statusId: null, status: null },
          { statusId: null, status: null },
        ]),
        update: vi.fn().mockResolvedValue({ id: 7 }),
      },
      testRunCaseDataSetSnapshot: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
      status: {
        findMany: vi.fn().mockResolvedValue([{ ...rollupPassed, order: 2 }]),
        // Read by the iteration-result webhook emitter.
        findUnique: vi.fn().mockResolvedValue({ ...rollupPassed, order: 2 }),
      },
      testRuns: {
        update: vi.fn().mockResolvedValue({ id: 1 }),
        // Review & Approval per-project flag lookup — default returns the
        // project with reviewWorkflowEnabled=true AND a stub current state
        // (order: 1) so the strict transitive gate can evaluate any
        // downstream gates without short-circuiting on backward-transition.
        findUnique: vi.fn().mockResolvedValue({
          project: { reviewWorkflowEnabled: true },
          state: { order: 1 },
        }),
      },
      // Review & Approval gate dependencies — default to "no gated states
      // in scope" so every pre-existing test path passes the preflight as a
      // no-op. Tests asserting the gate fires override `findMany` to return
      // a gate row with `order ≥ target.order`.
      workflows: {
        findUnique: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
      },
      reviewRequest: {
        findFirst: vi.fn().mockResolvedValue(null),
        // Consumption stamp on the gate's returned approvals — defaults to
        // a successful stamp matching one approval. Tests asserting the
        // race-loss path override to `{ count: 0 }`.
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      // System-level review-feature flag (AppConfig). Default to enabled so
      // the gate doesn't short-circuit; tests that need the flag OFF can
      // override `txMocks.appConfig.findUnique` after construction.
      appConfig: {
        findUnique: vi.fn().mockResolvedValue({ value: true }),
      },
    };

    (baseDb.$transaction as any).mockImplementation(async (callback: any) =>
      callback(txMocks)
    );
  });

  it("returns 401 when user is not authenticated", async () => {
    (getServerSession as any).mockResolvedValue(null);
    (authenticateRequest as any).mockResolvedValue({
      authenticated: false,
      error: "Unauthorized",
      status: 401,
    });

    const response = await POST(createRequest(validBody));
    const data = await response.json();

    expect(response.status).toBe(401);
    expect(data.error).toBe("Unauthorized");
  });

  it("stamps the authenticated user onto the audit context so result audit rows are attributed", async () => {
    await POST(createRequest(validBody));

    expect(updateAuditContext).toHaveBeenCalledWith({ userId: "user-1" });
  });

  it("does not stamp an actor when authentication fails", async () => {
    (getServerSession as any).mockResolvedValue(null);
    (authenticateRequest as any).mockResolvedValue({
      authenticated: false,
      error: "Unauthorized",
      status: 401,
    });

    await POST(createRequest(validBody));

    expect(updateAuditContext).not.toHaveBeenCalled();
  });

  it("returns 400 for invalid payload", async () => {
    const response = await POST(createRequest({ testRunId: 1 }));
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(data.error).toBe("Invalid input");
  });

  it("returns 404 when test run case is not found", async () => {
    (baseDb.testRunCases.findFirst as any).mockResolvedValue(null);

    const response = await POST(createRequest(validBody));
    const data = await response.json();

    expect(response.status).toBe(404);
    expect(data.code).toBe("TEST_RUN_CASE_NOT_FOUND");
  });

  it("returns 403 when user has no permission", async () => {
    (baseDb.testRunCases.findFirst as any).mockResolvedValue({
      ...baseRunCase,
      assignedToId: "tester-2",
    });
    mockUserCanMutateResults.mockResolvedValue(false);

    const response = await POST(createRequest(validBody));
    const data = await response.json();

    expect(response.status).toBe(403);
    expect(data.code).toBe("PERMISSION_DENIED");
    expect(mockUserCanMutateResults).toHaveBeenCalledWith("user-1", 3, {
      testRunCreatedById: "run-owner",
      assignedToId: "tester-2",
    });
    expect(baseDb.$transaction).not.toHaveBeenCalled();
  });

  it("returns 409 RUN_COMPLETED when the test run is completed", async () => {
    (baseDb.testRunCases.findFirst as any).mockResolvedValue({
      ...baseRunCase,
      testRun: { ...baseRunCase.testRun, isCompleted: true },
    });

    const response = await POST(createRequest(validBody));
    const data = await response.json();

    expect(response.status).toBe(409);
    expect(data.code).toBe("RUN_COMPLETED");
    expect(baseDb.$transaction).not.toHaveBeenCalled();
  });

  it("submits result and updates test run case atomically when permission is valid", async () => {
    const response = await POST(createRequest(validBody));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.result.id).toBe(999);
    expect(baseDb.$transaction).toHaveBeenCalledTimes(1);
    expect(txMocks.testRunResults.create).toHaveBeenCalledTimes(1);
    expect(txMocks.testRunCases.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data: { statusId: 2 },
    });
    expect(txMocks.testRuns.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { stateId: 3 },
    });
    expect(data.runProgress).toEqual({ allCasesJustCompleted: false });
  });

  describe("run progress (all-cases-completed prompt)", () => {
    const ready = {
      liveCases: 1,
      openCases: 0,
      openIterations: 0,
      isReady: true,
    };

    it("reports allCasesJustCompleted when nothing in the run is left outstanding", async () => {
      evaluateRunReadiness.mockResolvedValue(ready);

      const response = await POST(createRequest(validBody));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.runProgress).toEqual({ allCasesJustCompleted: true });
      expect(evaluateRunReadiness).toHaveBeenCalledWith(expect.anything(), 1);
    });

    it("does not report completion while other cases still lack a completed status", async () => {
      evaluateRunReadiness.mockResolvedValue({
        liveCases: 3,
        openCases: 2,
        openIterations: 0,
        isReady: false,
      });

      const data = await (await POST(createRequest(validBody))).json();

      expect(data.runProgress).toEqual({ allCasesJustCompleted: false });
    });

    it("holds the prompt while a parameterized case still has untested iterations", async () => {
      // The rollup marks the run-case Passed once any iteration passes, so a
      // case-level-only count called the run finished after iteration 1 of N
      // and popped the Complete Test Run dialog over the execution sheet.
      evaluateRunReadiness.mockResolvedValue({
        liveCases: 1,
        openCases: 0,
        openIterations: 2,
        isReady: false,
      });
      (baseDb.testRunCases.findFirst as any).mockResolvedValue({
        ...baseRunCase,
        status: { isSuccess: true, isCompleted: true },
      });

      const data = await (
        await POST(createRequest({ ...validBody, iterationId: 7 }))
      ).json();

      expect(data.runProgress).toEqual({ allCasesJustCompleted: false });
      expect(evaluateRunReadiness).toHaveBeenCalled();
    });

    it("prompts on the iteration that closes out a parameterized case", async () => {
      // The run-case is already "completed" from the rollup, so the
      // prior-status guard must not short-circuit an iteration submission —
      // otherwise the prompt could never fire at the right moment.
      evaluateRunReadiness.mockResolvedValue(ready);
      (baseDb.testRunCases.findFirst as any).mockResolvedValue({
        ...baseRunCase,
        status: { isSuccess: true, isCompleted: true },
      });

      const data = await (
        await POST(createRequest({ ...validBody, iterationId: 7 }))
      ).json();

      expect(data.runProgress).toEqual({ allCasesJustCompleted: true });
    });

    it("skips the check when the case already had a completed status, so re-recording never prompts", async () => {
      (baseDb.testRunCases.findFirst as any).mockResolvedValue({
        ...baseRunCase,
        status: { isSuccess: true, isCompleted: true },
      });
      evaluateRunReadiness.mockResolvedValue(ready);

      const data = await (await POST(createRequest(validBody))).json();

      expect(data.runProgress).toEqual({ allCasesJustCompleted: false });
      expect(evaluateRunReadiness).not.toHaveBeenCalled();
    });

    it("still returns the written result when the progress check fails", async () => {
      evaluateRunReadiness.mockRejectedValue(new Error("db hiccup"));
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});

      const response = await POST(createRequest(validBody));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.result.id).toBe(999);
      expect(data.runProgress).toEqual({ allCasesJustCompleted: false });
      consoleError.mockRestore();
    });
  });

  it("stamps completion on a HYBRID run case so a manual result agrees with the automated projection", async () => {
    (baseDb.testRunCases.findFirst as any).mockResolvedValue({
      ...baseRunCase,
      testRun: { ...baseRunCase.testRun, testRunType: "HYBRID" },
    });

    const response = await POST(createRequest(validBody));

    expect(response.status).toBe(200);
    expect(txMocks.testRunCases.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data: {
        statusId: 2,
        isCompleted: true,
        completedAt: expect.any(Date),
      },
    });
    // HYBRID counts as manual here: the case must not flip to automated.
    expect(txMocks.repositoryCases.update).not.toHaveBeenCalled();
  });

  it("leaves a HYBRID run case not completed when the result is recorded as Untested", async () => {
    (baseDb.testRunCases.findFirst as any).mockResolvedValue({
      ...baseRunCase,
      testRun: { ...baseRunCase.testRun, testRunType: "HYBRID" },
    });
    txMocks.status.findUnique.mockResolvedValue({ systemName: "untested" });

    const response = await POST(createRequest(validBody));

    expect(response.status).toBe(200);
    expect(txMocks.status.findUnique).toHaveBeenCalledWith({
      where: { id: 2 },
      select: { systemName: true },
    });
    expect(txMocks.testRunCases.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data: { statusId: 2, isCompleted: false, completedAt: null },
    });
  });

  it("completes an iteration when a result is recorded on it", async () => {
    const response = await POST(
      createRequest({ ...validBody, iterationId: 7 })
    );

    expect(response.status).toBe(200);
    expect(txMocks.testRunCaseIteration.update).toHaveBeenCalledWith({
      where: { id: 7 },
      data: { statusId: 2, isCompleted: true, completedAt: expect.any(Date) },
    });
  });

  it("leaves an iteration not completed when the result is recorded as Untested", async () => {
    // What "Reset iteration result" sends: a result with the Untested status.
    txMocks.status.findMany.mockResolvedValue([
      { ...rollupPassed, systemName: "untested", isSuccess: false, order: 0 },
    ]);

    const response = await POST(
      createRequest({ ...validBody, iterationId: 7 })
    );

    expect(response.status).toBe(200);
    expect(txMocks.testRunCaseIteration.update).toHaveBeenCalledWith({
      where: { id: 7 },
      data: { statusId: 2, isCompleted: false, completedAt: null },
    });
  });

  it("stores plain-string notes as a Tiptap document, one paragraph per line", async () => {
    const response = await POST(
      createRequest({ ...validBody, notes: "Badge shown.\nRetried once." })
    );

    expect(response.status).toBe(200);
    const createArgs = txMocks.testRunResults.create.mock.calls[0][0];
    expect(createArgs.data.notes).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Badge shown." }],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "Retried once." }],
        },
      ],
    });
  });

  it("stores document-shaped notes unchanged", async () => {
    const doc = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "ok" }] }],
    };
    const response = await POST(createRequest({ ...validBody, notes: doc }));

    expect(response.status).toBe(200);
    expect(txMocks.testRunResults.create.mock.calls[0][0].data.notes).toEqual(
      doc
    );
  });

  it("returns 500 if transaction fails", async () => {
    txMocks.testRunCases.update.mockRejectedValue(new Error("update failed"));

    const response = await POST(createRequest(validBody));
    const data = await response.json();

    expect(response.status).toBe(500);
    expect(data.code).toBe("SUBMIT_RESULT_FAILED");
  });

  describe("automated flag promotion", () => {
    const automatedRunCase = {
      ...baseRunCase,
      repositoryCaseId: 55,
      repositoryCase: { automated: false },
      testRun: {
        ...baseRunCase.testRun,
        testRunType: "JUNIT",
      },
    };

    it("flips repositoryCase.automated to true when an automated run submits a result for a manual case", async () => {
      (baseDb.testRunCases.findFirst as any).mockResolvedValue(
        automatedRunCase
      );

      const response = await POST(createRequest(validBody));

      expect(response.status).toBe(200);
      expect(txMocks.repositoryCases.update).toHaveBeenCalledWith({
        where: { id: 55 },
        data: { automated: true, currentVersion: { increment: 1 } },
      });
    });

    // Regression: the flip used to update the flag only. Automation Trends
    // reconstructs automated state from the version timeline, so a flag-only
    // update left the case reading as manual in the report forever.
    it("snapshots a new version so the flip is visible to Automation Trends", async () => {
      (baseDb.testRunCases.findFirst as any).mockResolvedValue(
        automatedRunCase
      );

      const response = await POST(createRequest(validBody));

      expect(response.status).toBe(200);
      expect(createTestCaseVersionInTransaction).toHaveBeenCalledWith(
        expect.anything(),
        55,
        // Credited to the user who submitted the result.
        { creatorId: "user-1", copyFieldValues: true }
      );
    });

    it("does not snapshot a version when no flip occurs", async () => {
      (baseDb.testRunCases.findFirst as any).mockResolvedValue({
        ...automatedRunCase,
        repositoryCase: { automated: true, templateId: 3 },
      });

      const response = await POST(createRequest(validBody));

      expect(response.status).toBe(200);
      expect(createTestCaseVersionInTransaction).not.toHaveBeenCalled();
    });

    it("triggers ES re-sync after flipping the automated flag", async () => {
      (baseDb.testRunCases.findFirst as any).mockResolvedValue(
        automatedRunCase
      );

      process.env.INSTANCE_TENANT_ID = "acme";
      try {
        await POST(createRequest(validBody));
      } finally {
        delete process.env.INSTANCE_TENANT_ID;
      }

      // Allow the fire-and-forget void promise to settle
      await Promise.resolve();

      expect(syncRepositoryCaseToElasticsearch).toHaveBeenCalledWith(
        55,
        "acme"
      );
    });

    it("does not flip automated flag when run type is REGULAR", async () => {
      // baseRunCase already has testRunType: "REGULAR"
      await POST(createRequest(validBody));

      expect(txMocks.repositoryCases.update).not.toHaveBeenCalled();
      expect(syncRepositoryCaseToElasticsearch).not.toHaveBeenCalled();
    });

    it("does not flip automated flag when case is already marked automated", async () => {
      (baseDb.testRunCases.findFirst as any).mockResolvedValue({
        ...automatedRunCase,
        repositoryCase: { automated: true },
      });

      await POST(createRequest(validBody));

      expect(txMocks.repositoryCases.update).not.toHaveBeenCalled();
      expect(syncRepositoryCaseToElasticsearch).not.toHaveBeenCalled();
    });

    it.each([
      "JUNIT",
      "TESTNG",
      "XUNIT",
      "NUNIT",
      "MSTEST",
      "MOCHA",
      "CUCUMBER",
    ])("flips the flag for automated run type %s", async (testRunType) => {
      (baseDb.testRunCases.findFirst as any).mockResolvedValue({
        ...automatedRunCase,
        testRun: { ...automatedRunCase.testRun, testRunType },
      });

      await POST(createRequest(validBody));

      expect(txMocks.repositoryCases.update).toHaveBeenCalledWith({
        where: { id: 55 },
        data: { automated: true, currentVersion: { increment: 1 } },
      });
      expect(createTestCaseVersionInTransaction).toHaveBeenCalledWith(
        expect.anything(),
        55,
        // Credited to the user who submitted the result.
        { creatorId: "user-1", copyFieldValues: true }
      );
    });
  });

  describe("dependency gate", () => {
    beforeEach(() => {
      // clearAllMocks keeps implementations; restore the open-gate defaults
      // so one test's rejection cannot leak into the next.
      dependencyMocks.assertDependencyGateOpen.mockReset();
      dependencyMocks.assertDependencyGateOpen.mockResolvedValue(undefined);
      dependencyMocks.findUnblockedDependants.mockReset();
      dependencyMocks.findUnblockedDependants.mockResolvedValue([]);
      dependencyMocks.notifyUnblockedDependants.mockReset();
      dependencyMocks.notifyUnblockedDependants.mockResolvedValue(undefined);
    });

    const enforcingRunCase = () => ({
      ...baseRunCase,
      status: { isSuccess: false },
      repositoryCase: { ...baseRunCase.repositoryCase, name: "Create order" },
      testRun: {
        ...baseRunCase.testRun,
        name: "Order to billing",
        projectId: 3,
        project: {
          ...baseRunCase.testRun.project,
          name: "Telco",
          enforceCaseDependencies: true,
        },
      },
    });

    it("never consults the gate when the project does not enforce dependencies", async () => {
      const response = await POST(createRequest(validBody));

      expect(response.status).toBe(200);
      expect(dependencyMocks.assertDependencyGateOpen).not.toHaveBeenCalled();
      expect(dependencyMocks.findUnblockedDependants).not.toHaveBeenCalled();
      expect(dependencyMocks.notifyUnblockedDependants).not.toHaveBeenCalled();
    });

    it("checks the gate inside the transaction, before the result is written", async () => {
      (baseDb.testRunCases.findFirst as any).mockResolvedValue(
        enforcingRunCase()
      );
      const order: string[] = [];
      dependencyMocks.assertDependencyGateOpen.mockImplementation(async () => {
        order.push("gate");
      });
      txMocks.testRunResults.create.mockImplementation(async () => {
        order.push("create");
        return { id: 999 };
      });

      const response = await POST(createRequest(validBody));

      expect(response.status).toBe(200);
      expect(dependencyMocks.assertDependencyGateOpen).toHaveBeenCalledWith(
        txMocks,
        { testRunId: validBody.testRunId, repositoryCaseId: 55 }
      );
      expect(order).toEqual(["gate", "create"]);
    });

    it("returns 409 DEPENDENCIES_NOT_PASSED with the blockers and writes nothing when blocked", async () => {
      (baseDb.testRunCases.findFirst as any).mockResolvedValue(
        enforcingRunCase()
      );
      dependencyMocks.assertDependencyGateOpen.mockRejectedValue(
        new DependencyGateError(1, 55, [
          { testRunCaseId: 9, repositoryCaseId: 54, name: "Provisioning" },
        ])
      );

      const response = await POST(createRequest(validBody));
      const data = await response.json();

      expect(response.status).toBe(409);
      expect(data.code).toBe("DEPENDENCIES_NOT_PASSED");
      expect(data.blockedBy).toEqual([
        { testRunCaseId: 9, repositoryCaseId: 54, name: "Provisioning" },
      ]);
      expect(txMocks.testRunResults.create).not.toHaveBeenCalled();
      expect(txMocks.testRunCases.update).not.toHaveBeenCalled();
    });

    it("hands off to the dependants' assignees when the case moves from not-passed to passed", async () => {
      (baseDb.testRunCases.findFirst as any).mockResolvedValue(
        enforcingRunCase()
      );
      const dependants = [
        {
          testRunCaseId: 20,
          repositoryCaseId: 56,
          name: "Verify provisioning",
          assignedToId: "prov",
        },
      ];
      dependencyMocks.findUnblockedDependants.mockResolvedValue(dependants);

      const response = await POST(createRequest(validBody));

      expect(response.status).toBe(200);
      expect(dependencyMocks.findUnblockedDependants).toHaveBeenCalledWith(
        txMocks,
        { testRunId: validBody.testRunId, repositoryCaseId: 55 }
      );
      expect(dependencyMocks.notifyUnblockedDependants).toHaveBeenCalledWith({
        dependants,
        actorUserId: "user-1",
        testRunId: validBody.testRunId,
        testRunName: "Order to billing",
        projectId: 3,
        projectName: "Telco",
        prerequisiteCaseName: "Create order",
      });
    });

    it("does not hand off again when the case was already passed", async () => {
      (baseDb.testRunCases.findFirst as any).mockResolvedValue({
        ...enforcingRunCase(),
        status: { isSuccess: true },
      });

      const response = await POST(createRequest(validBody));

      expect(response.status).toBe(200);
      expect(dependencyMocks.findUnblockedDependants).not.toHaveBeenCalled();
      expect(dependencyMocks.notifyUnblockedDependants).not.toHaveBeenCalled();
    });

    it("does not hand off when the new status is not a pass", async () => {
      (baseDb.testRunCases.findFirst as any).mockResolvedValue(
        enforcingRunCase()
      );
      txMocks.testRunCases.findUnique.mockResolvedValue({
        status: { isSuccess: false },
      });

      const response = await POST(createRequest(validBody));

      expect(response.status).toBe(200);
      expect(dependencyMocks.findUnblockedDependants).not.toHaveBeenCalled();
      expect(dependencyMocks.notifyUnblockedDependants).not.toHaveBeenCalled();
    });

    it("skips the notification when no dependant opened", async () => {
      (baseDb.testRunCases.findFirst as any).mockResolvedValue(
        enforcingRunCase()
      );
      dependencyMocks.findUnblockedDependants.mockResolvedValue([]);

      const response = await POST(createRequest(validBody));

      expect(response.status).toBe(200);
      expect(dependencyMocks.notifyUnblockedDependants).not.toHaveBeenCalled();
    });
  });

  describe("review gate", () => {
    it("returns 403 with structured payload when the in-progress target state is gated and has no approval", async () => {
      // Strict transitive gate setup: target state has order 4; the gated
      // states list contains a single gate AT the target (id matches the
      // inProgressStateId, order=4); the run is at state order 1 by default
      // — the gate at order 4 fires.
      txMocks.workflows.findUnique.mockResolvedValue({ order: 4 });
      txMocks.workflows.findMany.mockResolvedValue([
        { id: validBody.inProgressStateId, order: 4 },
      ]);
      // No approved+unconsumed ReviewRequest for the gate → helper throws.
      txMocks.reviewRequest.findFirst.mockResolvedValue(null);

      const response = await POST(createRequest(validBody));
      const data = await response.json();

      expect(response.status).toBe(403);
      expect(data.error).toMatchObject({
        code: "REVIEW_REQUIRED",
        entityType: "RUN",
        entityId: validBody.testRunId,
        toStateId: validBody.inProgressStateId,
      });
      // Auto-flip must NOT have fired when the gate blocked.
      expect(txMocks.testRuns.update).not.toHaveBeenCalled();
    });

    it("allows the auto-flip when the gated target state has an approved + unconsumed ReviewRequest", async () => {
      txMocks.workflows.findUnique.mockResolvedValue({ order: 4 });
      txMocks.workflows.findMany.mockResolvedValue([
        { id: validBody.inProgressStateId, order: 4 },
      ]);
      txMocks.reviewRequest.findFirst.mockResolvedValue({ id: "approved-1" });

      const response = await POST(createRequest(validBody));

      expect(response.status).toBe(200);
      expect(txMocks.testRuns.update).toHaveBeenCalledWith({
        where: { id: validBody.testRunId },
        data: { stateId: validBody.inProgressStateId },
      });
      // Consumption stamp fires on every approval id the gate returned so
      // the same approval can't be re-used on a subsequent transition.
      expect(txMocks.reviewRequest.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ["approved-1"] }, consumedAt: null },
        data: { consumedAt: expect.any(Date) },
      });
    });

    it("returns 403 REVIEW_REQUIRED when the consumption stamp loses the race (count < expected)", async () => {
      txMocks.workflows.findUnique.mockResolvedValue({ order: 4 });
      txMocks.workflows.findMany.mockResolvedValue([
        { id: validBody.inProgressStateId, order: 4 },
      ]);
      txMocks.reviewRequest.findFirst.mockResolvedValue({ id: "approved-1" });
      // Another caller consumed the approval first — count comes back at 0.
      txMocks.reviewRequest.updateMany.mockResolvedValue({ count: 0 });

      const response = await POST(createRequest(validBody));
      const data = await response.json();

      expect(response.status).toBe(403);
      expect(data.error).toMatchObject({
        code: "REVIEW_REQUIRED",
        entityType: "RUN",
      });
    });

    it("skips the preflight entirely when there is a previous result (no auto-flip)", async () => {
      // Existing previous result → the auto-flip block (and the preflight) is
      // bypassed.
      txMocks.testRunResults.findFirst.mockResolvedValue({ id: 1 });

      const response = await POST(createRequest(validBody));

      expect(response.status).toBe(200);
      expect(txMocks.workflows.findUnique).not.toHaveBeenCalled();
      expect(txMocks.testRuns.update).not.toHaveBeenCalled();
    });
  });

  describe("mandatory justification on override", () => {
    // validBody submits statusId 2 (a failure-class outcome).
    const failedStatus = {
      id: 2,
      isSuccess: false,
      isFailure: true,
      isCompleted: true,
    };
    const passedStatus = {
      id: 7,
      isSuccess: true,
      isFailure: false,
      isCompleted: true,
    };
    // A not-completed status (untested/blocked): clearing to it, or recording
    // the first result from it, is not an override.
    const untestedStatus = {
      id: 2,
      isSuccess: false,
      isFailure: false,
      isCompleted: false,
    };
    const notesWithText = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Overrode after re-run on a fixed env" },
          ],
        },
      ],
    };

    it("does not enforce justification when the project setting is disabled", async () => {
      (baseDb.testRunCases.findFirst as any).mockResolvedValue({
        ...baseRunCase,
        testRun: {
          ...baseRunCase.testRun,
          project: {
            ...baseRunCase.testRun.project,
            requireResultFlipJustification: false,
          },
        },
      });
      // A different-outcome override with empty notes would normally be
      // rejected, but the setting is off so it is accepted.
      (baseDb.testRunResults.findFirst as any).mockResolvedValue({
        statusId: 7,
      });
      (baseDb.status.findMany as any).mockResolvedValue([
        passedStatus,
        failedStatus,
      ]);

      const response = await POST(createRequest(validBody));

      expect(response.status).toBe(200);
      // The prior-attempt lookup is skipped entirely when the setting is off.
      expect(baseDb.testRunResults.findFirst).not.toHaveBeenCalled();
      expect(baseDb.$transaction).toHaveBeenCalledTimes(1);
    });

    it("accepts a first-ever submission with empty notes", async () => {
      // No prior attempt (default mock) → the override check is a no-op.
      const response = await POST(createRequest(validBody));

      expect(response.status).toBe(200);
      expect(baseDb.status.findMany).not.toHaveBeenCalled();
      expect(baseDb.$transaction).toHaveBeenCalledTimes(1);
    });

    it("accepts a same-outcome re-submission with empty notes", async () => {
      (baseDb.testRunResults.findFirst as any).mockResolvedValue({
        statusId: 2,
      });
      (baseDb.status.findMany as any).mockResolvedValue([failedStatus]);

      const response = await POST(createRequest(validBody));

      expect(response.status).toBe(200);
      expect(baseDb.$transaction).toHaveBeenCalledTimes(1);
    });

    it("rejects a different-outcome override with empty notes", async () => {
      (baseDb.testRunResults.findFirst as any).mockResolvedValue({
        statusId: 7,
      });
      (baseDb.status.findMany as any).mockResolvedValue([
        passedStatus,
        failedStatus,
      ]);

      const response = await POST(createRequest(validBody));
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.code).toBe("JUSTIFICATION_REQUIRED");
      // Rejection is pre-transaction — no result row is ever created.
      expect(baseDb.$transaction).not.toHaveBeenCalled();
    });

    it("accepts a different-outcome override when notes are provided", async () => {
      (baseDb.testRunResults.findFirst as any).mockResolvedValue({
        statusId: 7,
      });
      (baseDb.status.findMany as any).mockResolvedValue([
        passedStatus,
        failedStatus,
      ]);

      const response = await POST(
        createRequest({ ...validBody, notes: notesWithText })
      );

      expect(response.status).toBe(200);
      expect(baseDb.$transaction).toHaveBeenCalledTimes(1);
    });

    it("accepts clearing a completed result to a non-completed status without notes", async () => {
      // Prior is completed (passed); submission clears to untested (statusId 2).
      (baseDb.testRunResults.findFirst as any).mockResolvedValue({
        statusId: 7,
      });
      (baseDb.status.findMany as any).mockResolvedValue([
        passedStatus,
        untestedStatus,
      ]);

      const response = await POST(createRequest(validBody));

      expect(response.status).toBe(200);
      expect(baseDb.$transaction).toHaveBeenCalledTimes(1);
    });

    it("accepts the first completed result after a non-completed attempt without notes", async () => {
      // Prior is not completed → recording the first real result is not an
      // override and needs no justification.
      (baseDb.testRunResults.findFirst as any).mockResolvedValue({
        statusId: 9,
      });
      (baseDb.status.findMany as any).mockResolvedValue([
        { id: 9, isSuccess: false, isFailure: false, isCompleted: false },
        failedStatus,
      ]);

      const response = await POST(createRequest(validBody));

      expect(response.status).toBe(200);
      expect(baseDb.$transaction).toHaveBeenCalledTimes(1);
    });

    it("scopes the prior-attempt lookup to the submitted iteration", async () => {
      // Different-outcome override with empty notes → rejected pre-transaction,
      // so this also confirms the lookup is scoped to iteration 42.
      (baseDb.testRunResults.findFirst as any).mockResolvedValue({
        statusId: 7,
      });
      (baseDb.status.findMany as any).mockResolvedValue([
        passedStatus,
        failedStatus,
      ]);

      const response = await POST(
        createRequest({ ...validBody, iterationId: 42 })
      );

      expect(response.status).toBe(400);
      expect(baseDb.testRunResults.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            testRunCaseId: validBody.testRunCaseId,
            iterationId: 42,
            isDeleted: false,
          }),
          orderBy: { executedAt: "desc" },
        })
      );
      expect(baseDb.$transaction).not.toHaveBeenCalled();
    });
  });

  describe("mandatory result fields", () => {
    const requireField = (fieldId: number) =>
      (baseDb.templateResultAssignment.findMany as any).mockResolvedValue([
        { resultFieldId: fieldId },
      ]);

    it("rejects a submission missing a required result field", async () => {
      requireField(100);

      const response = await POST(createRequest(validBody));
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.code).toBe("REQUIRED_FIELDS_MISSING");
      expect(baseDb.$transaction).not.toHaveBeenCalled();
    });

    it("rejects when a required field value is empty", async () => {
      requireField(100);

      const response = await POST(
        createRequest({
          ...validBody,
          fieldValues: [{ fieldId: 100, value: "" }],
        })
      );

      expect(response.status).toBe(400);
      expect((await response.json()).code).toBe("REQUIRED_FIELDS_MISSING");
    });

    it("accepts when the required field is provided and persists the values", async () => {
      requireField(100);

      const response = await POST(
        createRequest({
          ...validBody,
          fieldValues: [{ fieldId: 100, value: "High" }],
        })
      );

      expect(response.status).toBe(200);
      expect(txMocks.resultFieldValues.createMany).toHaveBeenCalledWith({
        data: [{ fieldId: 100, value: "High", testRunResultsId: 999 }],
      });
    });

    it("refuses a restricted field the user may not set, before anything is written", async () => {
      restrictedMocks.findRefused.mockResolvedValueOnce("Severity");

      const response = await POST(
        createRequest({
          ...validBody,
          fieldValues: [{ fieldId: 100, value: "High" }],
        })
      );

      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        error:
          "Result field 'Severity' is restricted; you do not have permission to change it.",
        code: "RESTRICTED_FIELD",
      });
      expect(restrictedMocks.findRefused).toHaveBeenCalledWith(
        expect.objectContaining({
          actor: { id: "user-1", access: "USER" },
          area: "TestRunResultRestrictedFields",
          submitted: [{ fieldId: 100, value: "High" }],
        })
      );
      expect(txMocks.resultFieldValues.createMany).not.toHaveBeenCalled();
    });

    it("does not enforce when the template has no required fields", async () => {
      const response = await POST(
        createRequest({
          ...validBody,
          fieldValues: [{ fieldId: 100, value: "x" }],
        })
      );

      expect(response.status).toBe(200);
      expect(txMocks.resultFieldValues.createMany).toHaveBeenCalled();
    });

    it("writes no field values when none are submitted", async () => {
      const response = await POST(createRequest(validBody));

      expect(response.status).toBe(200);
      expect(txMocks.resultFieldValues.createMany).not.toHaveBeenCalled();
    });
  });

  describe("step results", () => {
    beforeEach(() => {
      (baseDb.steps.findMany as any).mockResolvedValue([
        { id: 501, sharedStepGroupId: null },
        { id: 502, sharedStepGroupId: 40 },
      ]);
      (baseDb.sharedStepItem.findMany as any).mockResolvedValue([
        { id: 61, sharedStepGroupId: 40 },
        { id: 62, sharedStepGroupId: 41 },
      ]);
      (baseDb.status.count as any).mockImplementation(
        async ({ where }: any) => where.id.in.length
      );
    });

    describe("without Add/Edit on Issues", () => {
      beforeEach(() => {
        issueAccess.mayEdit = false;
      });

      it.each([
        ["the result", { issueIds: [8] }],
        [
          "a step result",
          { stepResults: [{ stepId: 501, statusId: 2, issueIds: [8] }] },
        ],
      ])(
        "refuses a result that links an issue to %s",
        async (_label, links) => {
          const response = await POST(
            createRequest({ ...validBody, ...links })
          );

          expect(response.status).toBe(403);
          expect(await response.json()).toEqual({
            error:
              "You do not have permission to add or edit issues in this project.",
            code: "ISSUES_NOT_PERMITTED",
          });
          expect(txMocks.testRunStepResults.create).not.toHaveBeenCalled();
        }
      );

      it("records a result that links no issue", async () => {
        const response = await POST(
          createRequest({
            ...validBody,
            stepResults: [{ stepId: 501, statusId: 2 }],
          })
        );

        expect(response.status).toBe(200);
      });
    });

    describe("an issue written in the app for another project", () => {
      beforeEach(() => {
        issueAccess.otherProjects = [8];
      });

      it.each([
        ["the result", { issueIds: [8] }],
        [
          "a step result",
          { stepResults: [{ stepId: 501, statusId: 2, issueIds: [7, 8] }] },
        ],
      ])("is not linked to %s", async (_label, links) => {
        const response = await POST(createRequest({ ...validBody, ...links }));

        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({
          error: "An issue of another project cannot be linked here.",
          code: "ISSUE_OF_ANOTHER_PROJECT",
        });
        expect(txMocks.testRunResults.create).not.toHaveBeenCalled();
        expect(txMocks.testRunStepResults.create).not.toHaveBeenCalled();
      });

      it("does not stop a result that links other issues", async () => {
        const response = await POST(
          createRequest({ ...validBody, issueIds: [7] })
        );

        expect(response.status).toBe(200);
      });

      it("is left to a system administrator", async () => {
        (baseDb.user.findUnique as any).mockResolvedValue({
          ...baseUser,
          access: "ADMIN",
        });

        const response = await POST(
          createRequest({ ...validBody, issueIds: [8] })
        );

        expect(response.status).toBe(200);
      });
    });

    it("writes them in the result's transaction, under the new result", async () => {
      const response = await POST(
        createRequest({
          ...validBody,
          stepResults: [
            { stepId: 501, statusId: 2, elapsed: 30, issueIds: [8] },
            {
              stepId: 502,
              sharedStepItemId: 61,
              statusId: 3,
              notes: { type: "doc" },
            },
          ],
        })
      );

      expect(response.status).toBe(200);
      expect(baseDb.steps.findMany).toHaveBeenCalledWith({
        where: { id: { in: [501, 502] }, testCaseId: 55 },
        select: { id: true, sharedStepGroupId: true },
      });
      const created = txMocks.testRunStepResults.create.mock.calls.map(
        ([args]) => args.data
      );
      expect(created).toEqual([
        expect.objectContaining({
          testRunResultId: 999,
          stepId: 501,
          sharedStepItemId: null,
          statusId: 2,
          elapsed: 30,
          evidence: {},
          issues: { connect: [{ id: 8 }] },
        }),
        expect.objectContaining({
          testRunResultId: 999,
          stepId: 502,
          sharedStepItemId: 61,
          statusId: 3,
          notes: { type: "doc" },
          elapsed: null,
        }),
      ]);
      expect(created[1]).not.toHaveProperty("issues");
    });

    it.each([
      ["a step of another case", [{ stepId: 999, statusId: 2 }]],
      [
        "a shared step item of another group",
        [{ stepId: 502, sharedStepItemId: 62, statusId: 2 }],
      ],
      [
        "a shared step item on a plain step",
        [{ stepId: 501, sharedStepItemId: 61, statusId: 2 }],
      ],
      [
        "the same step twice",
        [
          { stepId: 501, statusId: 2 },
          { stepId: 501, statusId: 3 },
        ],
      ],
    ])("refuses %s and records nothing", async (_label, stepResults) => {
      const response = await POST(createRequest({ ...validBody, stepResults }));

      expect(response.status).toBe(400);
      expect((await response.json()).code).toBe("INVALID_STEP_RESULTS");
      expect(txMocks.testRunResults.create).not.toHaveBeenCalled();
      expect(txMocks.testRunStepResults.create).not.toHaveBeenCalled();
    });

    it("refuses a status that does not exist", async () => {
      (baseDb.status.count as any).mockResolvedValue(0);
      const response = await POST(
        createRequest({
          ...validBody,
          stepResults: [{ stepId: 501, statusId: 77 }],
        })
      );

      expect(response.status).toBe(400);
      expect(txMocks.testRunResults.create).not.toHaveBeenCalled();
    });

    it("counts the step results' issues for an issue required on failure", async () => {
      (baseDb.testRunCases.findFirst as any).mockResolvedValue({
        ...baseRunCase,
        testRun: {
          ...baseRunCase.testRun,
          project: {
            requireIssueOnFailure: true,
            projectIntegrations: [{ id: 1 }],
          },
        },
      });
      (baseDb.status.findUnique as any).mockResolvedValue({ isFailure: true });

      const refused = await POST(
        createRequest({
          ...validBody,
          stepIssueCount: 3,
          stepResults: [{ stepId: 501, statusId: 2 }],
        })
      );
      expect(refused.status).toBe(400);
      expect((await refused.json()).code).toBe("ISSUE_REQUIRED_ON_FAILURE");

      const accepted = await POST(
        createRequest({
          ...validBody,
          stepResults: [{ stepId: 501, statusId: 2, issueIds: [8] }],
        })
      );
      expect(accepted.status).toBe(200);
    });
  });
});
