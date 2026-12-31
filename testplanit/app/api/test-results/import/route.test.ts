import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

vi.mock("~/server/auth", () => ({
  authOptions: {},
  getServerAuthSession: vi.fn(),
}));

vi.mock("~/lib/api-token-auth", () => ({
  authenticateApiTokenForMethod: vi.fn(),
}));

vi.mock("@/lib/db", () => {
  // CR-01: import/route.ts wraps `routeToIteration` in
  // `baseDb.$transaction(async (tx) => …)`. The mock executes the
  // callback synchronously with the same `baseDb` mock as the tx
  // client, which is enough for the smoke tests since
  // `routeToIteration` itself is mocked out below.
  const dbMock: any = {
    // auditedTransaction (wrapping routeToIteration) issues a
    // `SET LOCAL app.audit_context` via tx.$executeRaw as the first statement
    // inside the $transaction callback. Since the tx client is this same mock,
    // it must expose the raw helpers.
    $executeRaw: vi.fn().mockResolvedValue([]),
    $queryRaw: vi.fn().mockResolvedValue([]),
    workflows: {
      findFirst: vi.fn(),
      // `resolveCreateStateRemap` enumerates gated states via findMany to
      // walk the strict-transitive chain. Returning an empty array keeps
      // the smoke flow on the no-gates-in-scope branch.
      findMany: vi.fn().mockResolvedValue([]),
    },
    templates: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
    },
    testRuns: {
      create: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    milestones: {
      findFirst: vi.fn(),
    },
    repositories: {
      findFirst: vi.fn(),
      create: vi.fn(),
    },
    repositoryFolders: {
      findFirst: vi.fn(),
      create: vi.fn(),
      upsert: vi.fn(),
    },
    repositoryCases: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    testRunCases: {
      upsert: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    testRunCaseIteration: {
      findFirst: vi.fn(),
      upsert: vi.fn(),
      findMany: vi.fn(),
    },
    jUnitTestSuite: {
      create: vi.fn(),
    },
    jUnitTestResult: {
      create: vi.fn(),
      update: vi.fn().mockResolvedValue({}),
    },
    jUnitTestStep: {
      create: vi.fn(),
    },
    steps: {
      count: vi.fn().mockResolvedValue(0),
      createMany: vi.fn().mockResolvedValue({ count: 3 }),
      updateMany: vi.fn().mockResolvedValue({ count: 3 }),
    },
    status: {
      findMany: vi.fn(),
    },
    projects: {
      findUnique: vi.fn(),
    },
    // `resolveCreateStateRemap` (wired into the import route by the v0.30.0
    // strict-transitive create-gate fix) calls `isReviewFeatureSystemEnabled`
    // which reads AppConfig. A `findUnique` that resolves to `null` keeps the
    // helper on the default-on path and lets the import flow proceed without
    // exercising any review-gate semantics in these smokes.
    appConfig: {
      findUnique: vi.fn().mockResolvedValue(null),
    },
  };
  dbMock.$transaction = vi.fn(async (cb: (tx: any) => Promise<any>) =>
    cb(dbMock)
  );
  return { baseDb: dbMock };
});

vi.mock("~/lib/services/auditLog", () => ({
  auditBulkCreate: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: vi.fn(),
}));

// INT-02: mock the router so smokes can assert it was called (without
// touching the DB) and inject the cap-exceeded error path.
vi.mock("~/lib/services/junitIterationRouter", async () => {
  const actual = await vi.importActual<
    typeof import("~/lib/services/junitIterationRouter")
  >("~/lib/services/junitIterationRouter");
  return {
    ...actual,
    routeToIteration: vi.fn().mockResolvedValue({
      iterationId: 555,
      autoCreated: false,
    }),
  };
});

vi.mock("~/lib/services/testResultsParser", () => ({
  detectFormat: vi.fn(),
  isValidFormat: vi.fn(),
  parseTestResults: vi.fn(),
  normalizeStatus: vi.fn(),
  extractClassName: vi.fn(),
  parseExtendedTestCaseData: vi.fn(),
  getExtendedDataKey: vi.fn(),
  countTotalTestCases: vi.fn(),
  FORMAT_TO_RUN_TYPE: {
    junit: "JUNIT",
    testng: "JUNIT",
    xunit: "JUNIT",
    nunit: "JUNIT",
    mocha: "JUNIT",
    cucumber: "JUNIT",
  },
  FORMAT_TO_SOURCE: {
    junit: "JUNIT",
    testng: "TESTNG",
    xunit: "XUNIT",
    nunit: "NUNIT",
    mocha: "MOCHA",
    cucumber: "CUCUMBER",
  },
  TEST_RESULT_FORMATS: {
    junit: { label: "JUnit XML" },
  },
}));

import { authenticateApiTokenForMethod } from "~/lib/api-token-auth";
import { baseDb } from "@/lib/db";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { routeToIteration } from "~/lib/services/junitIterationRouter";
import { getServerAuthSession } from "~/server/auth";
import {
  detectFormat,
  parseTestResults,
  normalizeStatus,
  extractClassName,
  parseExtendedTestCaseData,
  getExtendedDataKey,
  countTotalTestCases,
  isValidFormat,
} from "~/lib/services/testResultsParser";

// Helper to read all SSE data events from a Response
async function readSseResponse(response: Response): Promise<any[]> {
  const text = await response.text();
  const events: any[] = [];
  for (const line of text.split("\n")) {
    if (line.startsWith("data: ")) {
      try {
        events.push(JSON.parse(line.slice(6)));
      } catch {
        // skip
      }
    }
  }
  return events;
}

describe("Test Results Import API Route", () => {
  const mockSession = {
    user: {
      id: "user-123",
      name: "Test User",
      email: "test@example.com",
    },
  };

  const mockWorkflow = { id: 1, workflowType: "DONE", scope: "CASES" };
  const mockRunWorkflow = { id: 2, workflowType: "DONE", scope: "RUNS" };
  const mockTemplate = { id: 1, isDefault: true };
  const mockTestRun = {
    id: 42,
    testRunType: "JUNIT",
    projectId: 1,
    isDeleted: false,
  };
  const mockRepository = { id: 1, projectId: 1 };
  const mockFolder = { id: 10, projectId: 1 };
  const mockRepositoryCase = { id: 100, name: "test case" };
  const mockTestRunCase = { id: 200, testRunId: 42, repositoryCaseId: 100 };
  const mockSuite = { id: 300, testRunId: 42 };
  const mockStatus = {
    id: 1,
    name: "Passed",
    systemName: "passed",
    aliases: null,
    isSuccess: true,
    isFailure: false,
    isCompleted: true,
  };
  // The route reads statuses twice: every status for the iteration rollup
  // map, and the project's Automation statuses to record results under.
  const mockImportStatuses = (statuses: unknown[]) =>
    (baseDb.status.findMany as any).mockImplementation(async (args: any) =>
      args?.where?.projects ? statuses : []
    );

  const createMockFile = (
    name: string,
    content: string = "<testsuite></testsuite>"
  ): File => {
    const blob = new Blob([content], { type: "text/xml" });
    return new File([blob], name, { type: "text/xml" });
  };

  const createFormDataRequest = (formData: FormData): NextRequest => {
    return {
      formData: async () => formData,
      headers: new Headers(),
    } as unknown as NextRequest;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (getServerAuthSession as any).mockResolvedValue(mockSession);
    (userHasAreaPermission as any).mockResolvedValue(true);
    (baseDb.workflows.findFirst as any)
      .mockResolvedValueOnce(mockWorkflow)
      .mockResolvedValueOnce(mockRunWorkflow);
    (baseDb.templates.findFirst as any).mockResolvedValue(mockTemplate);
    (baseDb.testRuns.create as any).mockResolvedValue(mockTestRun);
    (baseDb.testRuns.findUnique as any).mockResolvedValue(mockTestRun);
    (baseDb.repositories.findFirst as any).mockResolvedValue(mockRepository);
    (baseDb.repositoryFolders.findFirst as any).mockResolvedValue(mockFolder);
    (baseDb.repositoryFolders.upsert as any).mockResolvedValue(mockFolder);
    (baseDb.repositoryCases.findFirst as any).mockResolvedValue(null);
    (baseDb.repositoryCases.create as any).mockResolvedValue(
      mockRepositoryCase
    );
    (baseDb.repositoryCases.update as any).mockResolvedValue(
      mockRepositoryCase
    );
    (baseDb.steps.count as any).mockResolvedValue(0);
    (baseDb.steps.createMany as any).mockResolvedValue({ count: 3 });
    (baseDb.steps.updateMany as any).mockResolvedValue({ count: 3 });
    (baseDb.testRunCases.upsert as any).mockResolvedValue(mockTestRunCase);
    (baseDb.testRunCases.findFirst as any).mockResolvedValue(mockTestRunCase);
    (baseDb.testRunCases.update as any).mockResolvedValue(mockTestRunCase);
    (baseDb.jUnitTestSuite.create as any).mockResolvedValue(mockSuite);
    (baseDb.jUnitTestResult.create as any).mockResolvedValue({ id: 400 });
    // INT-02: project iteration-property config + status map are loaded
    // ONCE per import (before the per-case loop). Default mocks reflect
    // the legacy (non-parameterized) path so existing tests keep passing.
    (baseDb.projects.findUnique as any).mockResolvedValue({
      junitIterationPropertyNames: [],
    });
    mockImportStatuses([mockStatus]);
    (baseDb.testRunCaseIteration.findFirst as any).mockResolvedValue(null);
    (baseDb.testRunCaseIteration.upsert as any).mockResolvedValue({ id: 999 });
    (baseDb.testRunCaseIteration.findMany as any).mockResolvedValue([]);

    (detectFormat as any).mockReturnValue("junit");
    (isValidFormat as any).mockReturnValue(true);
    (normalizeStatus as any).mockReturnValue("passed");
    (extractClassName as any).mockReturnValue("com.example.TestClass");
    (parseExtendedTestCaseData as any).mockReturnValue(new Map());
    (getExtendedDataKey as any).mockReturnValue("key");
    (countTotalTestCases as any).mockReturnValue(1);
    (parseTestResults as any).mockResolvedValue({
      result: {
        total: 1,
        passed: 1,
        failed: 0,
        errors: 0,
        skipped: 0,
        duration: 1.5,
        suites: [
          {
            name: "com.example.TestSuite",
            total: 1,
            passed: 1,
            failed: 0,
            errors: 0,
            skipped: 0,
            duration: 1.5,
            cases: [
              {
                name: "test_login",
                status: "passed",
                duration: 1.5,
                failure: null,
                stack_trace: null,
                attachments: [],
              },
            ],
          },
        ],
      },
      errors: [],
    });
  });

  describe("Step Derivation (Phase 2)", () => {
    const cucumberStep = (name: string) => ({
      name,
      status: "passed",
      duration: 0,
      failure: null,
      stack_trace: null,
    });

    const parseWithCaseSteps = (steps: unknown[]) => {
      (parseTestResults as any).mockResolvedValue({
        result: {
          total: 1,
          passed: 1,
          failed: 0,
          errors: 0,
          skipped: 0,
          duration: 1.5,
          suites: [
            {
              name: "com.example.TestSuite",
              total: 1,
              passed: 1,
              failed: 0,
              errors: 0,
              skipped: 0,
              duration: 1.5,
              cases: [
                {
                  name: "test_login",
                  status: "passed",
                  duration: 1.5,
                  failure: null,
                  stack_trace: null,
                  attachments: [],
                  steps,
                },
              ],
            },
          ],
        },
        errors: [],
      });
    };

    const postImport = async (opts: { overwriteSteps?: boolean } = {}) => {
      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");
      if (opts.overwriteSteps) {
        formData.append("overwriteSteps", "true");
      }
      return POST(createFormDataRequest(formData));
    };

    const gherkin = [
      cucumberStep("Given I am on the login page"),
      cucumberStep("When I sign in"),
      cucumberStep("Then I see the dashboard"),
    ];

    it("writes derived steps via createMany on a fresh Cucumber create", async () => {
      parseWithCaseSteps(gherkin);
      (baseDb.steps.count as any).mockResolvedValue(0);

      const response = await postImport();
      await readSseResponse(response);

      expect(baseDb.steps.createMany).toHaveBeenCalledTimes(1);
      const arg = (baseDb.steps.createMany as any).mock.calls[0][0];
      // Given→Step 0 + When→step; the Then folds into the preceding When's
      // expectedResult (D-07 pairing) → 2 rows from 3 Gherkin steps.
      expect(arg.data).toHaveLength(2);
      expect(arg.data.every((r: any) => r.testCaseId === 100)).toBe(true);
      // step is a tiptap JSON string (wrapped via tipTapDoc), not raw text.
      expect(typeof arg.data[0].step).toBe("string");
      expect(arg.data[0].step).toContain("paragraph");
      // The When-step carries the Then text as its expected result.
      expect(arg.data[1].expectedResult).toContain("dashboard");
    });

    it("is idempotent on re-import: createMany is not called when the case already has steps", async () => {
      parseWithCaseSteps(gherkin);
      (baseDb.steps.count as any).mockResolvedValue(3);

      const response = await postImport();
      await readSseResponse(response);

      expect(baseDb.steps.createMany).not.toHaveBeenCalled();
    });

    it("backfills steps on a matched stepless case (name+className match path)", async () => {
      (baseDb.repositoryCases.findFirst as any).mockResolvedValue(
        mockRepositoryCase
      );
      parseWithCaseSteps(gherkin);
      (baseDb.steps.count as any).mockResolvedValue(0);

      const response = await postImport();
      await readSseResponse(response);

      expect(baseDb.steps.createMany).toHaveBeenCalledTimes(1);
    });

    it("records a stepDerivationWarning and still completes when the write fails", async () => {
      parseWithCaseSteps(gherkin);
      (baseDb.steps.count as any).mockResolvedValue(0);
      (baseDb.steps.createMany as any).mockRejectedValue(
        new Error("DB constraint")
      );

      const response = await postImport();
      const events = await readSseResponse(response);

      const complete = events.find((e) => e.complete === true);
      expect(complete).toBeDefined();
      expect(complete.stepDerivationWarnings?.length ?? 0).toBeGreaterThan(0);
    });

    it("is a graceful no-op for a stepless (empty steps) case", async () => {
      parseWithCaseSteps([]);
      (baseDb.steps.count as any).mockResolvedValue(0);

      const response = await postImport();
      await readSseResponse(response);

      expect(baseDb.steps.createMany).not.toHaveBeenCalled();
    });

    it("overwriteSteps=true soft-deletes existing steps and rewrites them (Phase 2.1)", async () => {
      parseWithCaseSteps(gherkin);
      (baseDb.steps.count as any).mockResolvedValue(3);

      const response = await postImport({ overwriteSteps: true });
      await readSseResponse(response);

      // Existing steps are soft-deleted (isDeleted:true) then re-derived.
      expect(baseDb.steps.updateMany).toHaveBeenCalledTimes(1);
      const del = (baseDb.steps.updateMany as any).mock.calls[0][0];
      expect(del.where).toMatchObject({ testCaseId: 100, isDeleted: false });
      expect(del.data).toMatchObject({ isDeleted: true });
      expect(baseDb.steps.createMany).toHaveBeenCalledTimes(1);
    });

    it("overwriteSteps=true on a fresh case writes without soft-deleting (nothing to clear)", async () => {
      parseWithCaseSteps(gherkin);
      (baseDb.steps.count as any).mockResolvedValue(0);

      const response = await postImport({ overwriteSteps: true });
      await readSseResponse(response);

      expect(baseDb.steps.updateMany).not.toHaveBeenCalled();
      expect(baseDb.steps.createMany).toHaveBeenCalledTimes(1);
    });

    it("overwriteSteps=true never clears existing steps for a stepless import (safeguard)", async () => {
      parseWithCaseSteps([]);
      (baseDb.steps.count as any).mockResolvedValue(3);

      const response = await postImport({ overwriteSteps: true });
      await readSseResponse(response);

      expect(baseDb.steps.updateMany).not.toHaveBeenCalled();
      expect(baseDb.steps.createMany).not.toHaveBeenCalled();
    });
  });

  describe("status of imported results", () => {
    const customStatuses = [
      { ...mockStatus, id: 14, name: "On Hold", systemName: "on_hold", isSuccess: false, isCompleted: false },
      { ...mockStatus, id: 11, name: "Green", systemName: "green" },
      { ...mockStatus, id: 12, name: "Red", systemName: "red", isSuccess: false, isFailure: true },
      { ...mockStatus, id: 13, name: "Not Applicable", systemName: "not_applicable", isSuccess: false },
    ];

    const importOneCase = async (
      status: string,
      steps: { name: string; status: string }[] = []
    ) => {
      (normalizeStatus as any).mockImplementation((value: string) => value);
      (parseTestResults as any).mockResolvedValueOnce({
        result: {
          total: 1,
          passed: 0,
          failed: 0,
          errors: 0,
          skipped: 0,
          duration: 1.5,
          suites: [
            {
              name: "com.example.TestSuite",
              total: 1,
              passed: 0,
              failed: 0,
              errors: 0,
              skipped: 0,
              duration: 1.5,
              cases: [
                {
                  name: "test_login",
                  status,
                  duration: 1.5,
                  failure: null,
                  stack_trace: null,
                  attachments: [],
                  steps,
                },
              ],
            },
          ],
        },
        errors: [],
      });

      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");
      await readSseResponse(await POST(createFormDataRequest(formData)));

      return (baseDb.jUnitTestResult.create as any).mock.calls[0][0].data;
    };

    it("loads the project's enabled Automation statuses in the admin's order", async () => {
      await importOneCase("passed");

      const scoped = (baseDb.status.findMany as any).mock.calls
        .map(([args]: any[]) => args)
        .find((args: any) => args?.where?.projects);
      expect(scoped.where).toEqual({
        isEnabled: true,
        isDeleted: false,
        projects: { some: { projectId: 1 } },
        scope: { some: { scope: { name: "Automation" } } },
      });
      expect(scoped.orderBy).toEqual([{ order: "asc" }, { id: "asc" }]);
    });

    it.each([
      ["passed", "PASSED", 11],
      ["failed", "FAILURE", 12],
      ["error", "ERROR", 12],
      ["skipped", "SKIPPED", 13],
    ])(
      "records a %s result under the status with matching flags when none is named for it",
      async (status, type, statusId) => {
        mockImportStatuses(customStatuses);

        const data = await importOneCase(status);

        expect(data.type).toBe(type);
        expect(data.status).toEqual({ connect: { id: statusId } });
        expect(baseDb.testRunCases.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ statusId }),
          })
        );
      }
    );

    it("stores a result without a status, and leaves the run case alone, when no status fits", async () => {
      mockImportStatuses([customStatuses[0]]);

      const data = await importOneCase("failed");

      expect(data.type).toBe("FAILURE");
      expect(data.status).toBeUndefined();
      expect(baseDb.testRunCases.update).not.toHaveBeenCalled();
    });

    it("resolves step statuses by the same rules and leaves passed steps without one", async () => {
      mockImportStatuses(customStatuses);

      await importOneCase("failed", [
        { name: "Given a user", status: "passed" },
        { name: "When they log in", status: "failed" },
        { name: "Then they see the dashboard", status: "skipped" },
      ]);

      const steps = (baseDb.jUnitTestStep.create as any).mock.calls.map(
        ([args]: any[]) => [args.data.name, args.data.statusId]
      );
      expect(steps).toEqual([
        ["Given a user", undefined],
        ["When they log in", 12],
        ["Then they see the dashboard", 13],
      ]);
    });
  });

  describe("Authentication", () => {
    it("returns 401 in stream when no session and no API token", async () => {
      (getServerAuthSession as any).mockResolvedValue(null);
      (authenticateApiTokenForMethod as any).mockResolvedValue({
        authenticated: false,
        error: "No token",
        errorCode: "NO_TOKEN",
      });

      const formData = new FormData();
      const request = createFormDataRequest(formData);

      const response = await POST(request);
      expect(response.status).toBe(401);
    });

    it("returns 403 for a read-only API token", async () => {
      (getServerAuthSession as any).mockResolvedValue(null);
      (authenticateApiTokenForMethod as any).mockResolvedValue({
        authenticated: false,
        error: "Token is read-only; write operations are not permitted.",
        errorCode: "READ_ONLY_TOKEN",
      });

      const response = await POST(createFormDataRequest(new FormData()));
      expect(response.status).toBe(403);
      expect((await response.json()).code).toBe("READ_ONLY_TOKEN");
    });

    it("allows access with valid API token when no session", async () => {
      (getServerAuthSession as any).mockResolvedValue(null);
      (authenticateApiTokenForMethod as any).mockResolvedValue({
        authenticated: true,
        userId: "api-user-456",
      });

      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");

      const request = createFormDataRequest(formData);
      const response = await POST(request);

      // SSE stream is returned — not a 401
      expect(response.headers.get("Content-Type")).toBe("text/event-stream");
    });
  });

  describe("Project permission", () => {
    const importInto = (extra: Record<string, string> = {}) => {
      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");
      for (const [key, value] of Object.entries(extra)) {
        formData.append(key, value);
      }
      return POST(createFormDataRequest(formData));
    };

    it("checks Test Runs add/edit on the target project", async () => {
      await readSseResponse(await importInto());

      expect(userHasAreaPermission).toHaveBeenCalledWith(
        "user-123",
        1,
        "TestRuns",
        "canAddEdit"
      );
    });

    it("returns 403 and writes nothing without Test Runs add/edit", async () => {
      (userHasAreaPermission as any).mockResolvedValue(false);

      const response = await importInto();

      expect(response.status).toBe(403);
      expect(baseDb.testRuns.create).not.toHaveBeenCalled();
      expect(baseDb.repositoryCases.create).not.toHaveBeenCalled();
      expect(baseDb.jUnitTestResult.create).not.toHaveBeenCalled();
    });

    it("returns 403 for an API token user without Test Runs add/edit", async () => {
      (getServerAuthSession as any).mockResolvedValue(null);
      (authenticateApiTokenForMethod as any).mockResolvedValue({
        authenticated: true,
        userId: "api-user-456",
      });
      (userHasAreaPermission as any).mockResolvedValue(false);

      const response = await importInto();

      expect(response.status).toBe(403);
      expect(userHasAreaPermission).toHaveBeenCalledWith(
        "api-user-456",
        1,
        "TestRuns",
        "canAddEdit"
      );
    });

    it("returns 403 for a deleted or missing project", async () => {
      (baseDb.projects.findUnique as any).mockResolvedValueOnce(null);

      const response = await importInto();

      expect(response.status).toBe(403);
      expect(userHasAreaPermission).not.toHaveBeenCalled();
    });

    it("refuses to append to a run in another project", async () => {
      (baseDb.testRuns.findUnique as any).mockResolvedValue({
        ...mockTestRun,
        projectId: 2,
      });

      const events = await readSseResponse(
        await importInto({ testRunId: "42" })
      );

      expect(events.find((e) => "error" in e)?.error).toBe(
        "Test run not found"
      );
      expect(baseDb.jUnitTestResult.create).not.toHaveBeenCalled();
      expect(baseDb.testRuns.updateMany).not.toHaveBeenCalled();
    });

    it("refuses to append to a deleted run", async () => {
      (baseDb.testRuns.findUnique as any).mockResolvedValue({
        ...mockTestRun,
        isDeleted: true,
      });

      const events = await readSseResponse(
        await importInto({ testRunId: "42" })
      );

      expect(events.find((e) => "error" in e)?.error).toBe(
        "Test run not found"
      );
      expect(baseDb.jUnitTestResult.create).not.toHaveBeenCalled();
    });

    // The route writes through the unrestricted client, so the completed-run
    // lock in the access rules does not reach it.
    it("refuses to append to a completed run", async () => {
      (baseDb.testRuns.findUnique as any).mockResolvedValue({
        ...mockTestRun,
        isCompleted: true,
      });

      const events = await readSseResponse(
        await importInto({ testRunId: "42" })
      );

      const refusal = events.find((e) => "error" in e) as
        | { error: string; code?: string }
        | undefined;
      expect(refusal?.code).toBe("RUN_COMPLETED");
      expect(refusal?.error).toBe(
        "This test run is completed and can no longer be modified"
      );
      expect(baseDb.jUnitTestSuite.create).not.toHaveBeenCalled();
      expect(baseDb.jUnitTestResult.create).not.toHaveBeenCalled();
      expect(baseDb.testRunCases.upsert).not.toHaveBeenCalled();
    });
  });

  describe("SSE Stream Response", () => {
    it("returns text/event-stream content type", async () => {
      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");

      const request = createFormDataRequest(formData);
      const response = await POST(request);

      expect(response.headers.get("Content-Type")).toBe("text/event-stream");
    });

    it("streams progress events and final complete event", async () => {
      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");

      const request = createFormDataRequest(formData);
      const response = await POST(request);

      const events = await readSseResponse(response);

      // Should have progress events with numeric progress
      const progressEvents = events.filter((e) => "progress" in e);
      expect(progressEvents.length).toBeGreaterThan(0);

      // Should have a completion event
      const completeEvent = events.find((e) => e.complete === true);
      expect(completeEvent).toBeDefined();
      expect(completeEvent).toHaveProperty("testRunId");
    });

    it("refuses a milestone that is not the project's own before creating anything", async () => {
      (baseDb.milestones.findFirst as any).mockResolvedValueOnce(null);
      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");
      formData.append("milestoneId", "55");

      const events = await readSseResponse(
        await POST(createFormDataRequest(formData))
      );

      expect(events).toEqual([{ error: "Milestone not found" }]);
      expect(baseDb.milestones.findFirst).toHaveBeenCalledWith({
        where: { id: 55, projectId: 1, isDeleted: false },
        select: { id: true },
      });
      expect(baseDb.testRuns.create).not.toHaveBeenCalled();
    });

    it("refuses a parent folder that is not the project's own before creating anything", async () => {
      (baseDb.repositoryFolders.findFirst as any).mockResolvedValueOnce(null);
      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");
      formData.append("parentFolderId", "77");

      const events = await readSseResponse(
        await POST(createFormDataRequest(formData))
      );

      expect(events).toEqual([{ error: "Folder not found" }]);
      expect(baseDb.repositoryFolders.findFirst).toHaveBeenCalledWith({
        where: { id: 77, projectId: 1, isDeleted: false },
        select: { id: true },
      });
      expect(baseDb.testRuns.create).not.toHaveBeenCalled();
    });

    it("goes on with a milestone of the project", async () => {
      (baseDb.milestones.findFirst as any).mockResolvedValueOnce({ id: 55 });
      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");
      formData.append("milestoneId", "55");

      const events = await readSseResponse(
        await POST(createFormDataRequest(formData))
      );

      expect(events.find((e) => e.complete === true)).toBeDefined();
      expect(baseDb.testRuns.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ milestoneId: 55 }),
        })
      );
    });

    it("emits error event when required fields are missing", async () => {
      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      // Missing name and projectId — workflows will be missing

      (baseDb.workflows.findFirst as any).mockResolvedValue(null);

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      const events = await readSseResponse(response);

      const errorEvent = events.find((e) => "error" in e);
      expect(errorEvent).toBeDefined();
    });

    it("emits error when format cannot be detected", async () => {
      (detectFormat as any).mockReturnValue(null);

      const formData = new FormData();
      formData.append("files", createMockFile("results.xml", "not xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      const events = await readSseResponse(response);

      const errorEvent = events.find((e) => "error" in e);
      expect(errorEvent).toBeDefined();
      expect(errorEvent.error).toContain("Unable to auto-detect format");
    });

    it("creates test run when testRunId not provided", async () => {
      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "New Run");
      formData.append("projectId", "1");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      await readSseResponse(response);

      expect(baseDb.testRuns.create).toHaveBeenCalled();
    });

    it("reuses existing test run when testRunId is provided and type matches", async () => {
      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("testRunId", "42");
      formData.append("projectId", "1");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      const events = await readSseResponse(response);

      // Should not create a new test run
      expect(baseDb.testRuns.create).not.toHaveBeenCalled();
      // Should complete successfully
      const completeEvent = events.find((e) => e.complete === true);
      expect(completeEvent?.testRunId).toBe(42);
    });

    it("emits error when an automated test run's type does not match the format", async () => {
      (baseDb.testRuns.findUnique as any).mockResolvedValue({
        id: 42,
        projectId: 1,
        isDeleted: false,
        testRunType: "TESTNG", // does not match JUNIT
      });

      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("testRunId", "42");
      formData.append("projectId", "1");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      const events = await readSseResponse(response);

      const errorEvent = events.find((e) => "error" in e);
      expect(errorEvent).toBeDefined();
      expect(errorEvent.error).toContain("not of type");
    });

    // A manual run accepts any automated format: the results attach to its
    // cases and the run becomes HYBRID.
    it("accepts a REGULAR run for any format and promotes it to HYBRID", async () => {
      (baseDb.testRuns.findUnique as any).mockResolvedValue({
        id: 42,
        projectId: 1,
        isDeleted: false,
        testRunType: "REGULAR",
        compositionLockedAt: null,
      });

      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("testRunId", "42");
      formData.append("projectId", "1");

      const events = await readSseResponse(
        await POST(createFormDataRequest(formData))
      );

      expect(events.find((e) => "error" in e)).toBeUndefined();
      expect(events.find((e) => e.complete === true)?.testRunId).toBe(42);
      expect(baseDb.testRuns.updateMany).toHaveBeenCalledWith({
        where: { id: 42, testRunType: "REGULAR", isDeleted: false },
        data: { testRunType: "HYBRID" },
      });
      expect(baseDb.testRunCases.upsert).toHaveBeenCalled();
      expect(baseDb.testRunCases.update).toHaveBeenCalled();
    });

    it("accepts a HYBRID run without re-promoting it", async () => {
      (baseDb.testRuns.findUnique as any).mockResolvedValue({
        id: 42,
        projectId: 1,
        isDeleted: false,
        testRunType: "HYBRID",
        compositionLockedAt: null,
      });

      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("testRunId", "42");
      formData.append("projectId", "1");

      const events = await readSseResponse(
        await POST(createFormDataRequest(formData))
      );

      expect(events.find((e) => "error" in e)).toBeUndefined();
      expect(baseDb.testRuns.updateMany).not.toHaveBeenCalled();
    });

    // The composition-lock trigger refuses new TestRunCases rows. Instead of
    // letting that abort the suite, the result is kept and the case reported.
    it("records results but does not add cases to a composition-locked run", async () => {
      (baseDb.testRuns.findUnique as any).mockResolvedValue({
        id: 42,
        projectId: 1,
        isDeleted: false,
        testRunType: "HYBRID",
        compositionLockedAt: new Date("2026-09-01T00:00:00Z"),
      });
      (baseDb.testRunCases.findFirst as any).mockResolvedValue(null);

      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("testRunId", "42");
      formData.append("projectId", "1");

      const events = await readSseResponse(
        await POST(createFormDataRequest(formData))
      );

      expect(events.find((e) => "error" in e)).toBeUndefined();
      expect(baseDb.testRunCases.upsert).not.toHaveBeenCalled();
      expect(baseDb.jUnitTestResult.create).toHaveBeenCalled();
      const complete = events.find((e) => e.complete === true);
      expect(complete?.notInRun).toEqual([
        expect.objectContaining({ repositoryCaseId: expect.any(Number) }),
      ]);
    });

    it("creates cases with the project's default template when none is given", async () => {
      (baseDb.projects.findUnique as any).mockResolvedValue({
        junitIterationPropertyNames: [],
        defaultTemplateId: 7,
      });
      (baseDb.templates.findFirst as any).mockImplementation(
        async ({ where }: any) =>
          where.id === 7 ? { id: 7, isDefault: false } : mockTemplate
      );

      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");

      await readSseResponse(await POST(createFormDataRequest(formData)));

      expect(baseDb.templates.findFirst).toHaveBeenCalledWith({
        where: {
          id: 7,
          isDeleted: false,
          isEnabled: true,
          projects: { some: { projectId: 1 } },
        },
      });
      expect(baseDb.repositoryCases.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ templateId: 7 }),
        })
      );
    });

    it("falls back to the system default when the project default is unusable", async () => {
      (baseDb.projects.findUnique as any).mockResolvedValue({
        junitIterationPropertyNames: [],
        defaultTemplateId: 7,
      });
      (baseDb.templates.findFirst as any).mockImplementation(
        async ({ where }: any) => (where.id === 7 ? null : mockTemplate)
      );

      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");

      await readSseResponse(await POST(createFormDataRequest(formData)));

      expect(baseDb.repositoryCases.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ templateId: mockTemplate.id }),
        })
      );
    });

    it("emits error when no template is available", async () => {
      (baseDb.templates.findFirst as any).mockResolvedValue(null);

      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      const events = await readSseResponse(response);

      const errorEvent = events.find((e) => "error" in e);
      expect(errorEvent).toBeDefined();
      expect(errorEvent.error).toContain("No template found");
    });
  });

  describe("INT-02 iteration routing branch", () => {
    it("calls routeToIteration when metadata.iteration is present", async () => {
      // Project has the default property name list (empty array → fallback
      // to ['iteration'] inside the helper).
      (baseDb.projects.findUnique as any).mockResolvedValue({
        junitIterationPropertyNames: [],
      });
      // Parsed test case carries an iteration property.
      (parseTestResults as any).mockResolvedValueOnce({
        result: {
          total: 1,
          passed: 1,
          failed: 0,
          errors: 0,
          skipped: 0,
          duration: 1.5,
          suites: [
            {
              name: "com.example.TestSuite",
              total: 1,
              passed: 1,
              failed: 0,
              errors: 0,
              skipped: 0,
              duration: 1.5,
              cases: [
                {
                  name: "test_login",
                  status: "passed",
                  duration: 1.5,
                  failure: null,
                  stack_trace: null,
                  attachments: [],
                  metadata: { iteration: "2" },
                },
              ],
            },
          ],
        },
        errors: [],
      });

      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      await readSseResponse(response);

      // The router was called with iterationIndex === 2.
      expect(routeToIteration).toHaveBeenCalled();
      const callArgs = (routeToIteration as any).mock.calls[0][1];
      expect(callArgs.iterationIndex).toBe(2);
      // The CI result is linked to the iteration it was routed to.
      expect(baseDb.jUnitTestResult.update).toHaveBeenCalledWith({
        where: { id: 400 },
        data: { iterationId: 555 },
      });
      // PARAM-07: the legacy TestRunCases.update path was NOT taken — the
      // router owns the rollup on the iteration path.
      expect(baseDb.testRunCases.update).not.toHaveBeenCalled();
    });

    it("does NOT call routeToIteration when metadata.iteration is absent (legacy path)", async () => {
      // No metadata on the parsed case (default fixture). Router must
      // not be invoked; legacy TestRunCases.update runs.
      (baseDb.projects.findUnique as any).mockResolvedValue({
        junitIterationPropertyNames: [],
      });

      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      await readSseResponse(response);

      expect(routeToIteration).not.toHaveBeenCalled();
      // Legacy path writes case-level status directly.
      expect(baseDb.testRunCases.update).toHaveBeenCalled();
    });

    it("refuses with a 422 pre-flight event when a single case exceeds the cap (WR-07)", async () => {
      (baseDb.projects.findUnique as any).mockResolvedValue({
        junitIterationPropertyNames: [],
      });
      (parseTestResults as any).mockResolvedValueOnce({
        result: {
          total: 1,
          passed: 1,
          failed: 0,
          errors: 0,
          skipped: 0,
          duration: 1.5,
          suites: [
            {
              name: "com.example.TestSuite",
              total: 1,
              passed: 1,
              failed: 0,
              errors: 0,
              skipped: 0,
              duration: 1.5,
              cases: [
                {
                  name: "test_overflow",
                  status: "passed",
                  duration: 1.5,
                  failure: null,
                  stack_trace: null,
                  attachments: [],
                  metadata: { iteration: "5001" },
                },
              ],
            },
          ],
        },
        errors: [],
      });

      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      const events = await readSseResponse(response);

      const errorEvent = events.find(
        (e) => e.code === "ITERATION_CAP_EXCEEDED"
      );
      expect(errorEvent).toBeDefined();
      expect(errorEvent.status).toBe(422);
      expect(errorEvent.cap).toBe(5000);
      expect(errorEvent.violatorCount).toBe(1);
      expect(errorEvent.violators).toHaveLength(1);
      expect(errorEvent.violators[0]).toMatchObject({
        suiteName: "com.example.TestSuite",
        caseName: "test_overflow",
        requestedIndex: 5001,
        cap: 5000,
      });
      expect(errorEvent.i18nKey).toBe(
        "api.testResults.import.iterationCapExceeded"
      );
      // routeToIteration must NEVER be called: pre-flight refused before
      // the per-suite loop began. No partial DB state can exist.
      expect(routeToIteration).not.toHaveBeenCalled();
      // The completion event must NOT be present — we bailed before it.
      const completeEvent = events.find((e) => e.complete === true);
      expect(completeEvent).toBeUndefined();
    });

    it("refuses with a multi-violator 422 listing every offender in one pass (WR-07)", async () => {
      (baseDb.projects.findUnique as any).mockResolvedValue({
        junitIterationPropertyNames: [],
      });
      (parseTestResults as any).mockResolvedValueOnce({
        result: {
          total: 3,
          passed: 3,
          failed: 0,
          errors: 0,
          skipped: 0,
          duration: 3,
          suites: [
            {
              name: "Alpha",
              total: 2,
              passed: 2,
              failed: 0,
              errors: 0,
              skipped: 0,
              duration: 2,
              cases: [
                {
                  name: "case-A",
                  status: "passed",
                  duration: 1,
                  failure: null,
                  stack_trace: null,
                  attachments: [],
                  metadata: { iteration: "9999" },
                },
                {
                  name: "case-OK",
                  status: "passed",
                  duration: 1,
                  failure: null,
                  stack_trace: null,
                  attachments: [],
                  metadata: { iteration: "3" },
                },
              ],
            },
            {
              name: "Beta",
              total: 1,
              passed: 1,
              failed: 0,
              errors: 0,
              skipped: 0,
              duration: 1,
              cases: [
                {
                  name: "case-B",
                  status: "passed",
                  duration: 1,
                  failure: null,
                  stack_trace: null,
                  attachments: [],
                  metadata: { iteration: "12345" },
                },
              ],
            },
          ],
        },
        errors: [],
      });

      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      const events = await readSseResponse(response);

      const errorEvent = events.find(
        (e) => e.code === "ITERATION_CAP_EXCEEDED"
      );
      expect(errorEvent).toBeDefined();
      expect(errorEvent.violatorCount).toBe(2);
      expect(errorEvent.violators.map((v: { caseName: string }) => v.caseName)).toEqual(
        ["case-A", "case-B"]
      );
      expect(errorEvent.i18nKey).toBe(
        "api.testResults.import.iterationCapExceededMulti"
      );
      expect(routeToIteration).not.toHaveBeenCalled();
    });
  });

  describe("case-ID linking", () => {
    const setSingleCase = (
      testName: string,
      metadata?: Record<string, string>
    ) => {
      (parseTestResults as any).mockResolvedValueOnce({
        result: {
          total: 1,
          passed: 1,
          failed: 0,
          errors: 0,
          skipped: 0,
          duration: 1,
          suites: [
            {
              name: "com.example.TestSuite",
              total: 1,
              passed: 1,
              failed: 0,
              errors: 0,
              skipped: 0,
              duration: 1,
              cases: [
                {
                  name: testName,
                  status: "passed",
                  duration: 1,
                  failure: null,
                  stack_trace: null,
                  attachments: [],
                  ...(metadata ? { metadata } : {}),
                },
              ],
            },
          ],
        },
        errors: [],
      });
    };

    it("links to an existing case by an ID in the name without creating a case", async () => {
      (baseDb.repositoryCases.findFirst as any).mockImplementation(
        async (args: any) =>
          args?.where?.id === 123
            ? { id: 123, name: "Curated name", className: null }
            : null
      );
      (baseDb.repositoryCases.update as any).mockResolvedValue({
        id: 123,
        name: "Curated name",
        className: null,
      });

      setSingleCase("[123] login works");

      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");
      formData.append("caseMatcher", "name");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      const events = await readSseResponse(response);

      expect(baseDb.repositoryCases.findFirst).toHaveBeenCalledWith({
        where: { id: 123, projectId: 1 },
      });
      expect(baseDb.repositoryCases.create).not.toHaveBeenCalled();
      expect(baseDb.testRunCases.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            testRunId_repositoryCaseId: {
              testRunId: 42,
              repositoryCaseId: 123,
            },
          },
        })
      );
      expect(events.find((e) => e.complete === true)).toBeDefined();
    });

    it("prefers the test_id property over the name in auto mode", async () => {
      (baseDb.repositoryCases.findFirst as any).mockImplementation(
        async (args: any) =>
          args?.where?.id === 456
            ? { id: 456, name: "Curated", className: null }
            : null
      );
      (baseDb.repositoryCases.update as any).mockResolvedValue({
        id: 456,
        name: "Curated",
        className: null,
      });

      setSingleCase("[123] login works", { test_id: "456" });

      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");
      formData.append("caseMatcher", "auto");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      await readSseResponse(response);

      expect(baseDb.repositoryCases.findFirst).toHaveBeenCalledWith({
        where: { id: 456, projectId: 1 },
      });
      expect(baseDb.repositoryCases.create).not.toHaveBeenCalled();
    });

    it("warns and skips when the referenced case ID is not in the project", async () => {
      (baseDb.repositoryCases.findFirst as any).mockResolvedValue(null);

      setSingleCase("[999] login works");

      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");
      formData.append("caseMatcher", "name");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      const events = await readSseResponse(response);

      expect(baseDb.repositoryCases.create).not.toHaveBeenCalled();
      expect(baseDb.testRunCases.upsert).not.toHaveBeenCalled();
      const complete = events.find((e) => e.complete === true);
      expect(complete?.caseIdWarnings).toEqual([
        {
          testName: "[999] login works",
          className: "com.example.TestClass",
          requestedCaseId: 999,
        },
      ]);
    });

    it("falls back to name+className matching when matching is off (default)", async () => {
      (baseDb.repositoryCases.findFirst as any).mockResolvedValue(null);

      setSingleCase("[123] login works");

      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");
      // no caseMatcher → off

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      await readSseResponse(response);

      expect(baseDb.repositoryCases.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            name: "[123] login works",
            className: "com.example.TestClass",
          }),
        })
      );
      expect(baseDb.repositoryCases.create).toHaveBeenCalled();
    });

    it("links one result to every case when multiple IDs are present", async () => {
      (baseDb.repositoryCases.findFirst as any).mockImplementation(
        async (args: any) => {
          const id = args?.where?.id;
          return id === 123 || id === 456
            ? { id, name: `Case ${id}`, className: null }
            : null;
        }
      );
      (baseDb.repositoryCases.update as any).mockImplementation(
        async (args: any) => ({
          id: args.where.id,
          name: `Case ${args.where.id}`,
          className: null,
        })
      );

      setSingleCase("[123, 456] login works");

      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");
      formData.append("caseMatcher", "name");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      const events = await readSseResponse(response);

      expect(baseDb.repositoryCases.findFirst).toHaveBeenCalledWith({
        where: { id: 123, projectId: 1 },
      });
      expect(baseDb.repositoryCases.findFirst).toHaveBeenCalledWith({
        where: { id: 456, projectId: 1 },
      });
      expect(baseDb.repositoryCases.create).not.toHaveBeenCalled();
      const linkedIds = (baseDb.testRunCases.upsert as any).mock.calls.map(
        (c: any[]) => c[0].where.testRunId_repositoryCaseId.repositoryCaseId
      );
      expect(linkedIds).toEqual(expect.arrayContaining([123, 456]));
      // One result row created per matched case.
      expect((baseDb.jUnitTestResult.create as any).mock.calls.length).toBe(2);
      expect(events.find((e) => e.complete === true)).toBeDefined();
    });

    it("links the found IDs and warns on the missing ones", async () => {
      (baseDb.repositoryCases.findFirst as any).mockImplementation(
        async (args: any) =>
          args?.where?.id === 123
            ? { id: 123, name: "Found", className: null }
            : null
      );
      (baseDb.repositoryCases.update as any).mockResolvedValue({
        id: 123,
        name: "Found",
        className: null,
      });

      setSingleCase("[123, 999] login works");

      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");
      formData.append("caseMatcher", "name");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      const events = await readSseResponse(response);

      expect(baseDb.repositoryCases.create).not.toHaveBeenCalled();
      expect(baseDb.testRunCases.upsert).toHaveBeenCalledTimes(1);
      const complete = events.find((e) => e.complete === true);
      expect(complete?.caseIdWarnings).toEqual([
        {
          testName: "[123, 999] login works",
          className: "com.example.TestClass",
          requestedCaseId: 999,
        },
      ]);
    });

    it("updates an ID-matched case non-destructively (preserves curated fields)", async () => {
      (baseDb.repositoryCases.findFirst as any).mockImplementation(
        async (args: any) =>
          args?.where?.id === 123
            ? { id: 123, name: "Curated", className: "Curated.Class" }
            : null
      );
      (baseDb.repositoryCases.update as any).mockResolvedValue({
        id: 123,
        name: "Curated",
        className: "Curated.Class",
      });

      setSingleCase("[123] renamed in code");

      const formData = new FormData();
      formData.append("files", createMockFile("results.xml"));
      formData.append("name", "CI Run");
      formData.append("projectId", "1");
      formData.append("caseMatcher", "name");

      const request = createFormDataRequest(formData);
      await readSseResponse(await POST(request));

      const updateArg = (baseDb.repositoryCases.update as any).mock.calls[0][0];
      expect(updateArg.where).toEqual({ id: 123 });
      // Only linkability fields are touched; name/class/template/state/estimate
      // are left to the user's curation.
      expect(updateArg.data).toEqual({
        automated: true,
        isDeleted: false,
        isArchived: false,
      });
    });
  });
});
