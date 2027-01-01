import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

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

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/api-token-auth", () => ({ authenticateRequest: vi.fn() }));

vi.mock("~/lib/db", () => ({
  baseDb: {
    user: { findUnique: vi.fn() },
    testRunResults: { findFirst: vi.fn() },
    status: { findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    steps: { findMany: vi.fn() },
    sharedStepItem: { findMany: vi.fn() },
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

vi.mock("~/lib/services/editWindow", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("~/lib/services/editWindow")>();
  return { ...actual, assertResultEditWindowOpen: vi.fn() };
});

vi.mock("~/lib/services/resultGuards", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("~/lib/services/resultGuards")>();
  return {
    ...actual,
    hasMissingRequiredResultField: vi.fn(),
    userCanMutateResults: vi.fn(),
  };
});

// The route runs its writes inside `auditedTransaction`; hand the callback a
// mock tx so the assertions can inspect exactly what the transaction wrote.
const { txMock } = vi.hoisted(() => ({
  txMock: {
    testRunResults: { update: vi.fn(), findFirst: vi.fn() },
    jUnitTestResult: { findFirst: vi.fn() },
    testRunCases: { update: vi.fn(), findUnique: vi.fn() },
    testRunCaseIteration: {
      update: vi.fn(),
      findMany: vi.fn(),
    },
    resultFieldValues: { update: vi.fn(), create: vi.fn() },
    testRunStepResults: { update: vi.fn(), create: vi.fn() },
    status: { findMany: vi.fn() },
  },
}));
/**
 * The edited result as the sync reads it, and the run case as both the sync
 * and the dependency handoff read it (told apart by what they select).
 */
const latestResult = (id: number, statusId: number) => ({
  id,
  statusId,
  status: { systemName: statusId === 2 ? "passed" : "failed" },
  executedAt: new Date("2026-11-30T10:00:00Z"),
});
function mockRunCase(statusIsSuccess?: boolean) {
  txMock.testRunCases.findUnique.mockImplementation(
    async (args: { select?: Record<string, unknown> }) =>
      args.select && "status" in args.select
        ? { status: { isSuccess: statusIsSuccess } }
        : {
            testRunId: 1,
            repositoryCaseId: 55,
            testRun: { testRunType: "REGULAR" },
          }
  );
}
const handoffStatusReads = () =>
  txMock.testRunCases.findUnique.mock.calls.filter(
    ([args]) => args?.select && "status" in args.select
  );

vi.mock("~/lib/audit/auditedTransaction", () => ({
  auditedTransaction: vi.fn((fn: (tx: unknown) => Promise<unknown>) =>
    fn(txMock)
  ),
}));
// Dependency handoff: the edit route evaluates it only on a not-passed →
// passed transition in an enforcing project, inside the transaction.
const dependencyMocks = vi.hoisted(() => ({
  findUnblockedDependants: vi.fn(),
  notifyUnblockedDependants: vi.fn(),
}));
vi.mock("~/lib/services/dependencyGate", () => ({
  findUnblockedDependants: dependencyMocks.findUnblockedDependants,
}));
vi.mock("~/lib/services/dependencyHandoff", () => ({
  notifyUnblockedDependants: dependencyMocks.notifyUnblockedDependants,
}));

import { getServerSession } from "next-auth";
import { authenticateRequest } from "~/lib/api-token-auth";
import { baseDb } from "~/lib/db";
import {
  hasMissingRequiredResultField,
  userCanMutateResults,
} from "~/lib/services/resultGuards";

/**
 * Regression coverage for the run/result status divergence: editing a result
 * updated only the `TestRunResults` row, so `TestRunCases.statusId` — the
 * column the run donut, per-case chip, and exports all read — kept the
 * pre-edit outcome. The Test Result History showed Failed while the run
 * still showed Passed.
 */
describe("Edit Result API Route — run-case status sync", () => {
  const createRequest = (body: unknown) =>
    new NextRequest("http://localhost/api/test-runs/edit-result", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  const baseExisting = {
    id: 468927,
    statusId: 2, // Passed
    testRunCaseId: 850743,
    iterationId: null as number | null,
    resultFieldValues: [],
    issues: [],
    stepResults: [],
    testRunCase: {
      assignedToId: "user-1",
      repositoryCase: { templateId: 7 },
      testRun: {
        name: "ABT-38594",
        createdById: "user-1",
        projectId: 2,
        isCompleted: false,
        project: {
          requireResultFlipJustification: false,
          requireIssueOnFailure: false,
          projectIntegrations: [],
        },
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
    vi.mocked(userCanMutateResults).mockResolvedValue(true);
    vi.mocked(hasMissingRequiredResultField).mockResolvedValue(false);
    txMock.testRunResults.update.mockResolvedValue({ id: 468927 });
    dependencyMocks.findUnblockedDependants.mockReset();
    dependencyMocks.findUnblockedDependants.mockResolvedValue([]);
    dependencyMocks.notifyUnblockedDependants.mockReset();
    dependencyMocks.notifyUnblockedDependants.mockResolvedValue(undefined);
  });

  it("refuses a restricted field the user may not change, comparing with what is stored", async () => {
    vi.mocked(baseDb.testRunResults.findFirst).mockResolvedValue({
      ...baseExisting,
      resultFieldValues: [{ id: 31, fieldId: 100, value: "High" }],
    } as never);
    restrictedMocks.findRefused.mockResolvedValueOnce("Severity");

    const res = await POST(
      createRequest({
        resultId: 468927,
        statusId: 2,
        fieldValues: [{ fieldId: 100, value: "Low" }],
      })
    );

    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("RESTRICTED_FIELD");
    const params = restrictedMocks.findRefused.mock.calls[0] as unknown as [
      { area: string; projectId: number; stored: Map<number, unknown> },
    ];
    expect(params[0].area).toBe("TestRunResultRestrictedFields");
    expect(params[0].projectId).toBe(2);
    expect([...params[0].stored]).toEqual([[100, "High"]]);
    expect(txMock.resultFieldValues.update).not.toHaveBeenCalled();
    expect(txMock.resultFieldValues.create).not.toHaveBeenCalled();
  });

  describe("dependency handoff", () => {
    const enforcingExisting = (priorPassed: boolean) => ({
      ...baseExisting,
      testRunCase: {
        ...baseExisting.testRunCase,
        repositoryCaseId: 55,
        status: { isSuccess: priorPassed },
        repositoryCase: { templateId: 7, name: "Create order" },
        testRun: {
          ...baseExisting.testRunCase.testRun,
          id: 1,
          project: {
            ...baseExisting.testRunCase.testRun.project,
            name: "Telco",
            enforceCaseDependencies: true,
          },
        },
      },
    });

    it("hands off when an edit moves the case from not-passed to passed", async () => {
      vi.mocked(baseDb.testRunResults.findFirst).mockResolvedValue(
        enforcingExisting(false) as never
      );
      txMock.testRunResults.findFirst.mockResolvedValue(
        latestResult(468927, 2)
      );
      mockRunCase(true);
      const dependants = [
        {
          testRunCaseId: 20,
          repositoryCaseId: 56,
          name: "Verify provisioning",
          assignedToId: "prov",
        },
      ];
      dependencyMocks.findUnblockedDependants.mockResolvedValue(dependants);

      const res = await POST(createRequest({ resultId: 468927, statusId: 2 }));

      expect(res.status).toBe(200);
      expect(dependencyMocks.findUnblockedDependants).toHaveBeenCalledWith(
        txMock,
        { testRunId: 1, repositoryCaseId: 55 }
      );
      expect(dependencyMocks.notifyUnblockedDependants).toHaveBeenCalledWith({
        dependants,
        actorUserId: "user-1",
        testRunId: 1,
        testRunName: "ABT-38594",
        projectId: 2,
        projectName: "Telco",
        prerequisiteCaseName: "Create order",
      });
    });

    it("does nothing when the case was already passed before the edit", async () => {
      vi.mocked(baseDb.testRunResults.findFirst).mockResolvedValue(
        enforcingExisting(true) as never
      );
      txMock.testRunResults.findFirst.mockResolvedValue(
        latestResult(468927, 2)
      );
      mockRunCase();

      const res = await POST(createRequest({ resultId: 468927, statusId: 2 }));

      expect(res.status).toBe(200);
      expect(handoffStatusReads()).toHaveLength(0);
      expect(dependencyMocks.notifyUnblockedDependants).not.toHaveBeenCalled();
    });

    it("does nothing when the edit leaves the case not passed", async () => {
      vi.mocked(baseDb.testRunResults.findFirst).mockResolvedValue(
        enforcingExisting(false) as never
      );
      txMock.testRunResults.findFirst.mockResolvedValue(
        latestResult(468927, 3)
      );
      mockRunCase(false);

      const res = await POST(createRequest({ resultId: 468927, statusId: 3 }));

      expect(res.status).toBe(200);
      expect(dependencyMocks.findUnblockedDependants).not.toHaveBeenCalled();
    });

    it("never evaluates the handoff when the project does not enforce dependencies", async () => {
      vi.mocked(baseDb.testRunResults.findFirst).mockResolvedValue({
        ...enforcingExisting(false),
        testRunCase: {
          ...enforcingExisting(false).testRunCase,
          testRun: {
            ...enforcingExisting(false).testRunCase.testRun,
            project: {
              ...enforcingExisting(false).testRunCase.testRun.project,
              enforceCaseDependencies: false,
            },
          },
        },
      } as never);
      txMock.testRunResults.findFirst.mockResolvedValue(
        latestResult(468927, 2)
      );
      mockRunCase();

      const res = await POST(createRequest({ resultId: 468927, statusId: 2 }));

      expect(res.status).toBe(200);
      expect(handoffStatusReads()).toHaveLength(0);
      expect(dependencyMocks.findUnblockedDependants).not.toHaveBeenCalled();
    });
  });

  it("writes the edited status onto the run case when the edited result is the latest", async () => {
    vi.mocked(baseDb.testRunResults.findFirst).mockResolvedValue(
      baseExisting as never
    );
    // The sync's "is this still the latest result?" probe.
    txMock.testRunResults.findFirst.mockResolvedValue(latestResult(468927, 3));
    mockRunCase();

    const res = await POST(
      createRequest({ resultId: 468927, statusId: 3 }) // Passed -> Failed
    );

    expect(res.status).toBe(200);
    expect(txMock.testRunCases.update).toHaveBeenCalledWith({
      where: { id: 850743 },
      data: { statusId: 3 },
    });
  });

  it("leaves the run case alone when an older attempt is edited", async () => {
    vi.mocked(baseDb.testRunResults.findFirst).mockResolvedValue(
      baseExisting as never
    );
    // A newer attempt exists — it, not the edited row, speaks for the case.
    txMock.testRunResults.findFirst.mockResolvedValue(latestResult(468999, 2));
    mockRunCase();

    const res = await POST(createRequest({ resultId: 468927, statusId: 3 }));

    expect(res.status).toBe(200);
    expect(txMock.testRunCases.update).not.toHaveBeenCalled();
  });

  it("rolls the case up through the iteration for a parameterized result", async () => {
    vi.mocked(baseDb.testRunResults.findFirst).mockResolvedValue({
      ...baseExisting,
      iterationId: 500,
    } as never);
    txMock.testRunResults.findFirst.mockResolvedValue(latestResult(468927, 3));
    txMock.testRunCaseIteration.findMany.mockResolvedValue([
      {
        statusId: 3,
        status: {
          id: 3,
          systemName: "failed",
          isSuccess: false,
          isFailure: true,
          isCompleted: true,
        },
      },
      {
        statusId: 2,
        status: {
          id: 2,
          systemName: "passed",
          isSuccess: true,
          isFailure: false,
          isCompleted: true,
        },
      },
    ]);
    txMock.status.findMany.mockResolvedValue([
      {
        id: 2,
        systemName: "passed",
        isSuccess: true,
        isFailure: false,
        isCompleted: true,
        order: 1,
      },
      {
        id: 3,
        systemName: "failed",
        isSuccess: false,
        isFailure: true,
        isCompleted: true,
        order: 2,
      },
    ]);

    const res = await POST(createRequest({ resultId: 468927, statusId: 3 }));

    expect(res.status).toBe(200);
    expect(txMock.testRunCaseIteration.update).toHaveBeenCalledWith({
      where: { id: 500 },
      data: {
        statusId: 3,
        isCompleted: true,
        completedAt: new Date("2026-11-30T10:00:00Z"),
      },
    });
    expect(txMock.testRunCases.update).toHaveBeenCalledWith({
      where: { id: 850743 },
      data: {
        statusId: 3,
        passedIterations: 1,
        failedIterations: 1,
        skippedIterations: 0,
      },
    });
  });

  it("does not sync when the edit is rejected before the transaction", async () => {
    vi.mocked(baseDb.testRunResults.findFirst).mockResolvedValue({
      ...baseExisting,
      testRunCase: {
        ...baseExisting.testRunCase,
        testRun: {
          ...baseExisting.testRunCase.testRun,
          isCompleted: true, // completed runs are frozen
        },
      },
    } as never);

    const res = await POST(createRequest({ resultId: 468927, statusId: 3 }));

    expect(res.status).toBe(409);
    expect(txMock.testRunCases.update).not.toHaveBeenCalled();
  });

  describe("step results", () => {
    const withSteps = (project: Record<string, unknown> = {}) => ({
      ...baseExisting,
      stepResults: [
        {
          id: 71,
          stepId: 501,
          sharedStepItemId: null,
          issues: [{ id: 9 }],
          _count: { issues: 1 },
        },
        {
          id: 72,
          stepId: 502,
          sharedStepItemId: 61,
          issues: [{ id: 8 }, { id: 9 }],
          _count: { issues: 2 },
        },
      ],
      testRunCase: {
        ...baseExisting.testRunCase,
        repositoryCaseId: 55,
        testRun: {
          ...baseExisting.testRunCase.testRun,
          project: { ...baseExisting.testRunCase.testRun.project, ...project },
        },
      },
    });

    beforeEach(() => {
      vi.mocked(baseDb.testRunResults.findFirst).mockResolvedValue(
        withSteps() as never
      );
      vi.mocked(baseDb.steps.findMany).mockResolvedValue([
        { id: 501, sharedStepGroupId: null },
        { id: 503, sharedStepGroupId: null },
      ] as never);
      vi.mocked(baseDb.status.count).mockImplementation(
        (async ({ where }: any) => where.id.in.length) as never
      );
    });

    it("updates the result's step results and adds new ones in the edit's transaction", async () => {
      const res = await POST(
        createRequest({
          resultId: 468927,
          statusId: 3,
          stepResults: [
            { id: 71, stepId: 501, statusId: 3, elapsed: null, issueIds: [] },
            { stepId: 503, statusId: 2, elapsed: 12, issueIds: [9] },
          ],
        })
      );

      expect(res.status).toBe(200);
      expect(txMock.testRunStepResults.update).toHaveBeenCalledWith({
        where: { id: 71 },
        data: { statusId: 3, elapsed: null, issues: { set: [] } },
      });
      expect(txMock.testRunStepResults.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          testRunResultId: 468927,
          stepId: 503,
          statusId: 2,
          elapsed: 12,
          issues: { connect: [{ id: 9 }] },
        }),
      });
    });

    describe("without Add/Edit on Issues", () => {
      beforeEach(() => {
        issueAccess.mayEdit = false;
      });

      it.each([
        ["links an issue to the result", { issueIds: [9] }],
        [
          "links another issue to a step result",
          { stepResults: [{ id: 71, stepId: 501, issueIds: [9, 10] }] },
        ],
        [
          "unlinks an issue from a step result",
          { stepResults: [{ id: 72, stepId: 502, issueIds: [8] }] },
        ],
        [
          "adds a step result with an issue",
          { stepResults: [{ stepId: 503, statusId: 2, issueIds: [9] }] },
        ],
      ])("refuses an edit that %s", async (_label, change) => {
        const res = await POST(
          createRequest({ resultId: 468927, statusId: 3, ...change })
        );

        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({
          error:
            "You do not have permission to add or edit issues in this project.",
          code: "ISSUES_NOT_PERMITTED",
        });
        expect(txMock.testRunResults.update).not.toHaveBeenCalled();
        expect(txMock.testRunStepResults.update).not.toHaveBeenCalled();
        expect(txMock.testRunStepResults.create).not.toHaveBeenCalled();
      });

      it("passes an edit that sends the issue links as they are stored", async () => {
        const res = await POST(
          createRequest({
            resultId: 468927,
            statusId: 3,
            issueIds: [],
            stepResults: [
              { id: 71, stepId: 501, statusId: 3, issueIds: [9] },
              { id: 72, stepId: 502, issueIds: [9, 8] },
            ],
          })
        );

        expect(res.status).toBe(200);
      });
    });

    describe("an issue written in the app for another project", () => {
      it.each([
        ["to the result", { issueIds: [10] }],
        [
          "to a step result",
          { stepResults: [{ id: 71, stepId: 501, issueIds: [9, 10] }] },
        ],
        [
          "to a new step result",
          { stepResults: [{ stepId: 503, statusId: 2, issueIds: [10] }] },
        ],
      ])("is not attached %s", async (_label, change) => {
        issueAccess.otherProjects = [10];

        const res = await POST(
          createRequest({ resultId: 468927, statusId: 3, ...change })
        );

        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({
          error: "An issue of another project cannot be linked here.",
          code: "ISSUE_OF_ANOTHER_PROJECT",
        });
        expect(txMock.testRunResults.update).not.toHaveBeenCalled();
        expect(txMock.testRunStepResults.update).not.toHaveBeenCalled();
        expect(txMock.testRunStepResults.create).not.toHaveBeenCalled();
      });

      it("stays where it is stored, and can be taken off", async () => {
        issueAccess.otherProjects = [8, 9];

        const kept = await POST(
          createRequest({
            resultId: 468927,
            statusId: 3,
            stepResults: [{ id: 72, stepId: 502, issueIds: [9, 8] }],
          })
        );
        expect(kept.status).toBe(200);

        const removed = await POST(
          createRequest({
            resultId: 468927,
            statusId: 3,
            stepResults: [{ id: 72, stepId: 502, issueIds: [] }],
          })
        );
        expect(removed.status).toBe(200);
      });

      it("is left to a system administrator", async () => {
        issueAccess.otherProjects = [10];
        vi.mocked(baseDb.user.findUnique).mockResolvedValue({
          id: "user-1",
          access: "ADMIN",
        } as never);

        const res = await POST(
          createRequest({ resultId: 468927, statusId: 3, issueIds: [10] })
        );

        expect(res.status).toBe(200);
      });
    });

    it.each([
      ["a step result of another result", [{ id: 99, stepId: 501 }]],
      ["a second result for a step", [{ stepId: 501, statusId: 2 }]],
      ["a new step result with no status", [{ stepId: 503 }]],
      ["a step of another case", [{ stepId: 777, statusId: 2 }]],
    ])("refuses %s and writes nothing", async (_label, stepResults) => {
      const res = await POST(
        createRequest({ resultId: 468927, statusId: 3, stepResults })
      );

      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("INVALID_STEP_RESULTS");
      expect(txMock.testRunResults.update).not.toHaveBeenCalled();
      expect(txMock.testRunStepResults.update).not.toHaveBeenCalled();
      expect(txMock.testRunStepResults.create).not.toHaveBeenCalled();
    });

    it("counts the issues the step results keep or get for an issue required on failure", async () => {
      vi.mocked(baseDb.testRunResults.findFirst).mockResolvedValue(
        withSteps({
          requireIssueOnFailure: true,
          projectIntegrations: [{ id: 1 }],
        }) as never
      );
      vi.mocked(baseDb.status.findUnique).mockResolvedValue({
        isFailure: true,
      } as never);

      const keptByOtherStep = await POST(
        createRequest({
          resultId: 468927,
          statusId: 3,
          issueIds: [],
          stepResults: [{ id: 71, stepId: 501, issueIds: [] }],
        })
      );
      expect(keptByOtherStep.status).toBe(200);

      vi.mocked(baseDb.testRunResults.findFirst).mockResolvedValue({
        ...withSteps({
          requireIssueOnFailure: true,
          projectIntegrations: [{ id: 1 }],
        }),
        stepResults: [
          {
            id: 71,
            stepId: 501,
            sharedStepItemId: null,
            issues: [{ id: 9 }],
            _count: { issues: 1 },
          },
        ],
      } as never);
      const allRemoved = await POST(
        createRequest({
          resultId: 468927,
          statusId: 3,
          issueIds: [],
          stepResults: [{ id: 71, stepId: 501, issueIds: [] }],
        })
      );
      expect(allRemoved.status).toBe(400);
      expect((await allRemoved.json()).code).toBe("ISSUE_REQUIRED_ON_FAILURE");
    });
  });
});
