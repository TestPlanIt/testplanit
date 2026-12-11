import { beforeEach, describe, expect, it, vi } from "vitest";

import { auditTxStore } from "~/lib/audit/auditTxStore";
import {
  emitHeldTestRunResultAdded,
  emitTestRunCreated,
  emitTestRunDuplicated,
  emitTestRunResultAdded,
  emitTestRunUpdateEvents,
  holdTestRunResultAdded,
} from "./testRunEvents";

/**
 * testRunEvents emitter contract.
 *
 * lifecycle policy:
 * - state UNCHANGED on update -> no emission at all
 * - state CHANGED -> emit test_run.state_changed with the from/to envelope
 * - state CHANGED INTO an isCompleted state (workflowType==="DONE") -> ALSO emit
 * test_run.completed with the TestRunSummaryData payload
 *
 * The webhookEvents.emit helper and getTestRunSummary are mocked so the test
 * focuses on the detection + payload-assembly logic. The Prisma transaction
 * client `tx` is a stubbed object whose findUnique calls return canned
 * responses; we additionally assert that the SAME `tx` object is forwarded
 * through to webhookEvents.emit (wiring).
 */

// The run-case lookup reads tables these fake clients do not have; the
// snapshot's own flags are what these tests exercise.
vi.mock("~/lib/services/sensitiveColumns", async (original) => ({
  ...(await original<typeof import("~/lib/services/sensitiveColumns")>()),
  sensitiveNamesByRunCase: vi.fn(async () => new Map()),
}));

vi.mock("~/lib/webhooks/events", () => ({
  webhookEvents: {
    emit: vi.fn(async () => ({
      eventId: "evt_xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx",
      outboxRowId: "row_1",
    })),
  },
}));

vi.mock("~/lib/live/publish", () => ({
  publishTestRunWakeUp: vi.fn(),
}));

// Completing a run also closes any dispatched automated execution; the
// helper writes through the same tx, which the fixtures below do not model.
vi.mock("~/lib/execution/service", () => ({
  completeExecutionsForRun: vi.fn(async () => 0),
}));

vi.mock("~/lib/services/testRunSummary", () => ({
  getTestRunSummary: vi.fn(async () => ({
    testRunType: "REGULAR",
    workflowType: "DONE",
    totalCases: 3,
    statusCounts: [],
    completionRate: 100,
    totalElapsed: 0,
    totalEstimate: 0,
    commentsCount: 0,
    issues: [],
  })),
  // INT-03 — default fixture: one non-parameterized case (total: 0) +
  // one parameterized case (3 iterations, mixed). Tests that need
  // different shapes override via `countsMock.mockResolvedValue(...)`.
  getPerCaseIterationCounts: vi.fn(async () => [
    {
      testRunCaseId: 50,
      iterationCount: 0,
      iterationsByStatus: { passed: 0, failed: 0, skipped: 0, notRun: 0 },
    },
    {
      testRunCaseId: 51,
      iterationCount: 3,
      iterationsByStatus: { passed: 2, failed: 1, skipped: 0, notRun: 0 },
    },
  ]),
}));

import { webhookEvents } from "~/lib/webhooks/events";
import { completeExecutionsForRun } from "~/lib/execution/service";
import { publishTestRunWakeUp } from "~/lib/live/publish";
import {
  getPerCaseIterationCounts,
  getTestRunSummary,
} from "~/lib/services/testRunSummary";

const emitMock = webhookEvents.emit as unknown as ReturnType<typeof vi.fn>;
const summaryMock = getTestRunSummary as unknown as ReturnType<typeof vi.fn>;
const countsMock = getPerCaseIterationCounts as unknown as ReturnType<
  typeof vi.fn
>;
const wakeUpMock = publishTestRunWakeUp as unknown as ReturnType<typeof vi.fn>;

interface TxStub {
  workflows: { findUnique: ReturnType<typeof vi.fn> };
  testRuns: { findUnique: ReturnType<typeof vi.fn> };
  testRunCases: { findUnique: ReturnType<typeof vi.fn> };
  testRunResults: { findUnique: ReturnType<typeof vi.fn> };
  status: { findUnique: ReturnType<typeof vi.fn> };
  testRunCaseDataSetSnapshot: { findMany: ReturnType<typeof vi.fn> };
  appConfig: { findUnique: ReturnType<typeof vi.fn> };
}

function makeTx(overrides: Partial<TxStub> = {}): TxStub {
  return {
    workflows: {
      findUnique: vi.fn(async () => ({
        name: "default",
        workflowType: "IN_PROGRESS",
      })),
      ...(overrides.workflows ?? {}),
    },
    testRuns: {
      findUnique: vi.fn(async () => ({ id: 1, name: "Run 1", projectId: 7 })),
      ...(overrides.testRuns ?? {}),
    },
    testRunCases: {
      findUnique: vi.fn(async () => ({
        repositoryCase: { id: 11, name: "Case 11" },
      })),
      ...(overrides.testRunCases ?? {}),
    },
    testRunResults: {
      findUnique: vi.fn(async () => ({
        notes: null,
        issues: [],
        stepResults: [],
      })),
      ...(overrides.testRunResults ?? {}),
    },
    status: {
      findUnique: vi.fn(async () => ({
        id: 5,
        name: "Passed",
        isCompleted: true,
      })),
      ...(overrides.status ?? {}),
    },
    testRunCaseDataSetSnapshot: {
      // Default fixture: no parameterized cases (assemblePerCaseRedactedIterations
      // returns an empty array). Tests that exercise INT-03 redaction
      // override this via `makeTx({ testRunCaseDataSetSnapshot: { findMany: ... } })`.
      findMany: vi.fn(async () => []),
      ...(overrides.testRunCaseDataSetSnapshot ?? {}),
    },
    // Backs readRecordKeyConfig — null rows keep the record-key feature
    // disabled so displayKey resolves to null (no project lookup fired).
    appConfig: {
      findUnique: vi.fn(async () => null),
      ...(overrides.appConfig ?? {}),
    },
  };
}

describe("emitTestRunCreated", () => {
  beforeEach(() => {
    emitMock.mockClear();
    summaryMock.mockClear();
    countsMock.mockClear();
  });

  it("emits test_run.created with the expected payload shape and forwards tx", async () => {
    const tx = makeTx({
      workflows: {
        findUnique: vi.fn(async () => ({
          name: "Open",
          workflowType: "NOT_STARTED",
          color: { value: "#3b82f6" },
        })),
      },
    });
    await emitTestRunCreated(
      { id: 1, projectId: 7, name: "Run 1", stateId: 100, isCompleted: false },
      tx as never
    );
    expect(emitMock).toHaveBeenCalledTimes(1);
    const [eventName, payload, opts] = emitMock.mock.calls[0];
    expect(eventName).toBe("test_run.created");
    expect(payload).toMatchObject({
      runId: 1,
      runTitle: "Run 1",
      projectId: 7,
      stateId: 100,
      stateName: "Open",
      stateColor: "#3b82f6",
      isCompleted: false,
    });
    expect(opts.tx).toBe(tx);
    expect(opts.projectId).toBe(7);
  });
});

describe("emitTestRunUpdateEvents — lifecycle policy", () => {
  beforeEach(() => {
    emitMock.mockClear();
    summaryMock.mockClear();
    countsMock.mockClear();
  });

  it("emits NOTHING when neither stateId nor isCompleted changed", async () => {
    const tx = makeTx();
    const row = {
      id: 1,
      projectId: 7,
      name: "Run 1",
      stateId: 100,
      isCompleted: false,
    };
    await emitTestRunUpdateEvents(row, row, tx as never);
    expect(emitMock).not.toHaveBeenCalled();
  });

  it("emits ONLY test_run.completed when isCompleted flips false→true without a stateId change (project admin marked the run complete in place)", async () => {
    const tx = makeTx();
    await emitTestRunUpdateEvents(
      { id: 1, projectId: 7, name: "Run 1", stateId: 100, isCompleted: false },
      { id: 1, projectId: 7, name: "Run 1", stateId: 100, isCompleted: true },
      tx as never
    );
    expect(emitMock).toHaveBeenCalledTimes(1);
    expect(emitMock.mock.calls[0][0]).toBe("test_run.completed");
    expect(summaryMock).toHaveBeenCalledWith(1, { client: tx });
    // Completion closes any in-flight automated execution, in the same tx.
    expect(completeExecutionsForRun).toHaveBeenCalledWith(tx, 1);
  });

  it("does not touch executions when only the state changed", async () => {
    const tx = makeTx({
      workflows: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({ name: "Open", workflowType: "NOT_STARTED" })
          .mockResolvedValueOnce({
            name: "Active",
            workflowType: "IN_PROGRESS",
          }),
      },
    });
    const callsBefore = (completeExecutionsForRun as ReturnType<typeof vi.fn>)
      .mock.calls.length;
    await emitTestRunUpdateEvents(
      { id: 1, projectId: 7, name: "Run 1", stateId: 100, isCompleted: false },
      { id: 1, projectId: 7, name: "Run 1", stateId: 101, isCompleted: false },
      tx as never
    );
    expect(
      (completeExecutionsForRun as ReturnType<typeof vi.fn>).mock.calls.length
    ).toBe(callsBefore);
  });

  it("emits ONLY test_run.state_changed when stateId changed but isCompleted stayed true (DONE→DONE2)", async () => {
    const tx = makeTx({
      workflows: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({ name: "Done", workflowType: "DONE" })
          .mockResolvedValueOnce({ name: "Closed", workflowType: "DONE" }),
      },
    });
    await emitTestRunUpdateEvents(
      { id: 1, projectId: 7, name: "Run 1", stateId: 100, isCompleted: true },
      { id: 1, projectId: 7, name: "Run 1", stateId: 200, isCompleted: true },
      tx as never
    );
    expect(emitMock).toHaveBeenCalledTimes(1);
    expect(emitMock.mock.calls[0][0]).toBe("test_run.state_changed");
    expect(summaryMock).not.toHaveBeenCalled();
  });

  it("emits ONLY test_run.state_changed when stateId changed but to-state is not isCompleted", async () => {
    const tx = makeTx({
      workflows: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({ name: "Open", workflowType: "NOT_STARTED" })
          .mockResolvedValueOnce({
            name: "In Progress",
            workflowType: "IN_PROGRESS",
          }),
      },
    });
    await emitTestRunUpdateEvents(
      { id: 1, projectId: 7, name: "Run 1", stateId: 100, isCompleted: false },
      { id: 1, projectId: 7, name: "Run 1", stateId: 200, isCompleted: false },
      tx as never
    );
    expect(emitMock).toHaveBeenCalledTimes(1);
    const [eventName, payload] = emitMock.mock.calls[0];
    expect(eventName).toBe("test_run.state_changed");
    expect(payload).toMatchObject({
      runId: 1,
      from: { stateId: 100, stateName: "Open", isCompleted: false },
      to: { stateId: 200, stateName: "In Progress", isCompleted: false },
      isCompletedTransition: false,
    });
  });

  it("emits BOTH test_run.state_changed AND test_run.completed when transitioning into a DONE state", async () => {
    const tx = makeTx({
      workflows: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({
            name: "In Progress",
            workflowType: "IN_PROGRESS",
          })
          .mockResolvedValueOnce({ name: "Done", workflowType: "DONE" }),
      },
    });
    await emitTestRunUpdateEvents(
      { id: 1, projectId: 7, name: "Run 1", stateId: 100, isCompleted: false },
      { id: 1, projectId: 7, name: "Run 1", stateId: 200, isCompleted: true },
      tx as never
    );
    expect(emitMock).toHaveBeenCalledTimes(2);
    expect(emitMock.mock.calls[0][0]).toBe("test_run.state_changed");
    expect(emitMock.mock.calls[0][1]).toMatchObject({
      isCompletedTransition: true,
    });
    expect(emitMock.mock.calls[1][0]).toBe("test_run.completed");
    // payload comes from getTestRunSummary
    expect(summaryMock).toHaveBeenCalledWith(1, { client: tx });
    expect(emitMock.mock.calls[1][1]).toMatchObject({ workflowType: "DONE" });
  });
});

describe("emitTestRunResultAdded", () => {
  beforeEach(() => {
    emitMock.mockClear();
  });

  it("emits test_run.result_added with the enriched payload (status name, case name, run name)", async () => {
    const executedAt = new Date("2026-01-01T00:00:00Z");
    const tx = makeTx({
      testRuns: {
        findUnique: vi.fn(async () => ({ id: 1, name: "Run 1", projectId: 7 })),
      },
      status: {
        findUnique: vi.fn(async () => ({
          id: 5,
          name: "Passed",
          isCompleted: true,
        })),
      },
      testRunCases: {
        findUnique: vi.fn(async () => ({
          repositoryCase: { id: 11, name: "Case 11" },
        })),
      },
    });
    await emitTestRunResultAdded(
      {
        id: 99,
        testRunId: 1,
        testRunCaseId: 50,
        statusId: 5,
        attempt: 2,
        executedById: "user-1",
        executedAt,
      },
      tx as never
    );
    expect(emitMock).toHaveBeenCalledTimes(1);
    const [eventName, payload, opts] = emitMock.mock.calls[0];
    expect(eventName).toBe("test_run.result_added");
    expect(payload).toMatchObject({
      runId: 1,
      runTitle: "Run 1",
      caseId: 11,
      caseName: "Case 11",
      resultId: 99,
      statusId: 5,
      statusName: "Passed",
      isCompleted: true,
      executedById: "user-1",
      executedAt: executedAt.toISOString(),
      attempt: 2,
    });
    expect(opts.tx).toBe(tx);
    expect(opts.projectId).toBe(7);
  });

  it("returns silently when the parent testRun was deleted between insert and emit", async () => {
    const tx = makeTx({
      testRuns: { findUnique: vi.fn(async () => null) },
    });
    await emitTestRunResultAdded(
      { id: 99, testRunId: 1, testRunCaseId: 50, statusId: 5 },
      tx as never
    );
    expect(emitMock).not.toHaveBeenCalled();
  });

  describe("issues, notes and the run link", () => {
    const issue = (id: number, extra: Record<string, unknown> = {}) => ({
      id,
      name: `TP-${id}`,
      title: `Issue ${id}`,
      externalId: `100${id}`,
      externalKey: `TP-${id}`,
      externalUrl: `https://tracker.example.com/browse/TP-${id}`,
      externalStatus: "Open",
      issueTypeName: "Bug",
      isRequirement: false,
      isDeleted: false,
      integration: { id: 3, name: "Jira", provider: "JIRA" },
      ...extra,
    });
    const paragraph = (text: string) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    });
    const row = { id: 99, testRunId: 1, testRunCaseId: 50, statusId: 5 };
    const payloadOf = async (tx: TxStub) => {
      await emitTestRunResultAdded(row, tx as never);
      return emitMock.mock.calls[0][1] as Record<string, any>;
    };

    it("lists the issues of the result and of its steps once each, lowest id first", async () => {
      const tx = makeTx({
        testRunResults: {
          findUnique: vi.fn(async () => ({
            notes: null,
            issues: [issue(7), issue(4)],
            stepResults: [{ issues: [issue(4), issue(2)] }, { issues: [] }],
          })),
        },
      });

      const payload = await payloadOf(tx);

      expect(payload.resultIssues.map((entry: any) => entry.id)).toEqual([
        2, 4, 7,
      ]);
      const { isDeleted: _isDeleted, ...sent } = issue(2);
      expect(payload.resultIssues[0]).toEqual(sent);
      expect(tx.testRunResults.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 99 },
          select: expect.objectContaining({
            stepResults: expect.objectContaining({
              where: { isDeleted: false },
            }),
          }),
        })
      );
    });

    it("lists the case's issues apart, with requirements marked", async () => {
      const tx = makeTx({
        testRunCases: {
          findUnique: vi.fn(async () => ({
            repositoryCase: {
              id: 11,
              name: "Case 11",
              caseIssues: [
                { issue: issue(9, { isRequirement: true }) },
                { issue: issue(8) },
              ],
            },
          })),
        },
      });

      const payload = await payloadOf(tx);

      expect(
        payload.caseIssues.map((entry: any) => [entry.id, entry.isRequirement])
      ).toEqual([
        [8, false],
        [9, true],
      ]);
      expect(payload.resultIssues).toEqual([]);
    });

    it("leaves out an issue deleted in TestPlanIt", async () => {
      const tx = makeTx({
        testRunResults: {
          findUnique: vi.fn(async () => ({
            notes: null,
            issues: [issue(1, { isDeleted: true }), issue(2)],
            stepResults: [],
          })),
        },
        testRunCases: {
          findUnique: vi.fn(async () => ({
            repositoryCase: {
              id: 11,
              name: "Case 11",
              caseIssues: [{ issue: issue(3, { isDeleted: true }) }],
            },
          })),
        },
      });

      const payload = await payloadOf(tx);

      expect(payload.resultIssues.map((entry: any) => entry.id)).toEqual([2]);
      expect(payload.resultIssues[0]).not.toHaveProperty("isDeleted");
      expect(payload.caseIssues).toEqual([]);
    });

    it("sends the notes as plain text, one line per paragraph", async () => {
      const tx = makeTx({
        testRunResults: {
          findUnique: vi.fn(async () => ({
            notes: {
              type: "doc",
              content: [paragraph("Login fails."), paragraph("See the log.")],
            },
            issues: [],
            stepResults: [],
          })),
        },
      });

      const payload = await payloadOf(tx);

      expect(payload.notes).toBe("Login fails.\nSee the log.");
      expect(payload.notesTruncated).toBe(false);
    });

    it.each([
      [
        "a document stored as a string",
        JSON.stringify({
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Old row" }] },
          ],
        }),
        "Old row",
      ],
      ["bare text", "Typed by an API client", "Typed by an API client"],
    ])("reads notes kept as %s", async (_label, notes, expected) => {
      const tx = makeTx({
        testRunResults: {
          findUnique: vi.fn(async () => ({
            notes,
            issues: [],
            stepResults: [],
          })),
        },
      });

      expect((await payloadOf(tx)).notes).toBe(expected);
    });

    it("sends null notes for an empty document and for a result that is gone", async () => {
      const empty = makeTx({
        testRunResults: {
          findUnique: vi.fn(async () => ({
            notes: { type: "doc", content: [{ type: "paragraph" }] },
            issues: [],
            stepResults: [],
          })),
        },
      });
      expect((await payloadOf(empty)).notes).toBeNull();

      emitMock.mockClear();
      const gone = makeTx({
        testRunResults: { findUnique: vi.fn(async () => null) },
      });
      const payload = await payloadOf(gone);
      expect(payload.notes).toBeNull();
      expect(payload.resultIssues).toEqual([]);
    });

    it("cuts notes longer than 4 KB on a whole character and says so", async () => {
      const tx = makeTx({
        testRunResults: {
          findUnique: vi.fn(async () => ({
            notes: { type: "doc", content: [paragraph("é".repeat(2049))] },
            issues: [],
            stepResults: [],
          })),
        },
      });

      const payload = await payloadOf(tx);

      expect(payload.notesTruncated).toBe(true);
      expect(payload.notes).toBe("é".repeat(2048));
    });

    it("links to the run", async () => {
      const payload = await payloadOf(makeTx());

      expect(payload.runUrl).toMatch(/\/projects\/runs\/7\/1$/);
    });
  });

  describe("held until the end of the transaction that creates the result", () => {
    const first = { id: 99, testRunId: 1, testRunCaseId: 50, statusId: 5 };
    const second = { id: 100, testRunId: 1, testRunCaseId: 51, statusId: 5 };

    it("emits nothing when the row appears, and each held result once asked", async () => {
      const tx = makeTx();
      holdTestRunResultAdded(tx as never);

      // The plugin's hook client is not the transaction object itself.
      const hookClient = makeTx();
      await auditTxStore.run(tx as never, async () => {
        await emitTestRunResultAdded(first, hookClient as never);
        await emitTestRunResultAdded(second, hookClient as never);
      });
      expect(emitMock).not.toHaveBeenCalled();
      expect(wakeUpMock).not.toHaveBeenCalled();

      await emitHeldTestRunResultAdded(tx as never);

      expect(emitMock.mock.calls.map((call) => call[1].resultId)).toEqual([
        99, 100,
      ]);
      expect(emitMock.mock.calls[0][2].tx).toBe(tx);

      // Asked again, there is nothing left to emit.
      emitMock.mockClear();
      await emitHeldTestRunResultAdded(tx as never);
      expect(emitMock).not.toHaveBeenCalled();
    });

    it("emits at once in a transaction that holds nothing, and outside any", async () => {
      const tx = makeTx();
      await auditTxStore.run(tx as never, () =>
        emitTestRunResultAdded(first, tx as never)
      );
      await emitTestRunResultAdded(second, tx as never);

      expect(emitMock.mock.calls.map((call) => call[1].resultId)).toEqual([
        99, 100,
      ]);
    });

    it("does not hold another transaction's results", async () => {
      const holding = makeTx();
      const other = makeTx();
      holdTestRunResultAdded(holding as never);

      await auditTxStore.run(other as never, () =>
        emitTestRunResultAdded(first, other as never)
      );

      expect(emitMock).toHaveBeenCalledTimes(1);
    });
  });
});

describe("INT-03 — test_run.completed perCaseIterationCounts + redaction", () => {
  beforeEach(() => {
    emitMock.mockClear();
    summaryMock.mockClear();
    countsMock.mockClear();
  });

  it("test_run.completed payload includes perCaseIterationCounts read inside the same tx", async () => {
    countsMock.mockResolvedValueOnce([
      {
        testRunCaseId: 100,
        iterationCount: 0,
        iterationsByStatus: { passed: 0, failed: 0, skipped: 0, notRun: 0 },
      },
      {
        testRunCaseId: 101,
        iterationCount: 5,
        iterationsByStatus: { passed: 3, failed: 1, skipped: 1, notRun: 0 },
      },
    ]);
    const tx = makeTx({
      workflows: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({
            name: "In Progress",
            workflowType: "IN_PROGRESS",
          })
          .mockResolvedValueOnce({ name: "Done", workflowType: "DONE" }),
      },
    });
    await emitTestRunUpdateEvents(
      { id: 1, projectId: 7, name: "Run 1", stateId: 100, isCompleted: false },
      { id: 1, projectId: 7, name: "Run 1", stateId: 200, isCompleted: true },
      tx as never
    );
    expect(countsMock).toHaveBeenCalledWith(1, tx);
    const completedCall = emitMock.mock.calls.find(
      ([eventName]) => eventName === "test_run.completed"
    );
    expect(completedCall).toBeDefined();
    const payload = completedCall![1];
    expect(payload).toMatchObject({
      perCaseIterationCounts: [
        {
          testRunCaseId: 100,
          iterationCount: 0,
          iterationsByStatus: { passed: 0, failed: 0, skipped: 0, notRun: 0 },
        },
        {
          testRunCaseId: 101,
          iterationCount: 5,
          iterationsByStatus: { passed: 3, failed: 1, skipped: 1, notRun: 0 },
        },
      ],
    });
  });

  it("non-parameterized cases (no snapshot) are absent from perCaseRedactedIterations but still present in perCaseIterationCounts", async () => {
    countsMock.mockResolvedValueOnce([
      {
        testRunCaseId: 100,
        iterationCount: 0,
        iterationsByStatus: { passed: 0, failed: 0, skipped: 0, notRun: 0 },
      },
    ]);
    const tx = makeTx({
      workflows: {
        findUnique: vi.fn(async () => ({ name: "Done", workflowType: "DONE" })),
      },
      // No snapshots — assemblePerCaseRedactedIterations returns [].
      testRunCaseDataSetSnapshot: { findMany: vi.fn(async () => []) },
    });
    await emitTestRunUpdateEvents(
      { id: 1, projectId: 7, name: "Run 1", stateId: 100, isCompleted: false },
      { id: 1, projectId: 7, name: "Run 1", stateId: 100, isCompleted: true },
      tx as never
    );
    const completedCall = emitMock.mock.calls.find(
      ([eventName]) => eventName === "test_run.completed"
    );
    expect(completedCall).toBeDefined();
    const payload = completedCall![1];
    expect(payload.perCaseRedactedIterations).toEqual([]);
    // perCaseIterationCounts still lists the case (with zero iterations).
    expect(payload.perCaseIterationCounts).toHaveLength(1);
  });

  it("sensitive parameter values are [REDACTED] in the test_run.completed perCaseRedactedIterations payload", async () => {
    countsMock.mockResolvedValueOnce([
      {
        testRunCaseId: 200,
        iterationCount: 1,
        iterationsByStatus: { passed: 1, failed: 0, skipped: 0, notRun: 0 },
      },
    ]);
    const tx = makeTx({
      workflows: {
        findUnique: vi.fn(async () => ({ name: "Done", workflowType: "DONE" })),
      },
      testRunCaseDataSetSnapshot: {
        findMany: vi.fn(async () => [
          {
            testRunCaseId: 200,
            parametersJson: [
              { name: "username", sensitive: false },
              { name: "password", sensitive: true },
            ],
            iterations: [
              {
                id: 9001,
                rowIndex: 0,
                valuesJson: { username: "alice", password: "p@ssw0rd!" },
              },
            ],
          },
        ]),
      },
    });
    await emitTestRunUpdateEvents(
      { id: 1, projectId: 7, name: "Run 1", stateId: 100, isCompleted: false },
      { id: 1, projectId: 7, name: "Run 1", stateId: 100, isCompleted: true },
      tx as never
    );
    const completedCall = emitMock.mock.calls.find(
      ([eventName]) => eventName === "test_run.completed"
    );
    expect(completedCall).toBeDefined();
    const payload = completedCall![1];
    expect(payload.perCaseRedactedIterations).toEqual([
      {
        testRunCaseId: 200,
        iterations: [
          {
            iterationId: 9001,
            rowIndex: 0,
            redactedValues: {
              username: "alice",
              password: "[REDACTED]",
            },
          },
        ],
      },
    ]);
  });

  it("valuesJson value larger than 4 KB is truncated with the marker string in the webhook payload", async () => {
    countsMock.mockResolvedValueOnce([
      {
        testRunCaseId: 300,
        iterationCount: 1,
        iterationsByStatus: { passed: 1, failed: 0, skipped: 0, notRun: 0 },
      },
    ]);
    const bigValue = "x".repeat(5 * 1024); // 5 KB → over the 4 KB cap.
    const tx = makeTx({
      workflows: {
        findUnique: vi.fn(async () => ({ name: "Done", workflowType: "DONE" })),
      },
      testRunCaseDataSetSnapshot: {
        findMany: vi.fn(async () => [
          {
            testRunCaseId: 300,
            parametersJson: [{ name: "payload", sensitive: false }],
            iterations: [
              {
                id: 9100,
                rowIndex: 0,
                valuesJson: { payload: bigValue },
              },
            ],
          },
        ]),
      },
    });
    await emitTestRunUpdateEvents(
      { id: 1, projectId: 7, name: "Run 1", stateId: 100, isCompleted: false },
      { id: 1, projectId: 7, name: "Run 1", stateId: 100, isCompleted: true },
      tx as never
    );
    const completedCall = emitMock.mock.calls.find(
      ([eventName]) => eventName === "test_run.completed"
    );
    expect(completedCall).toBeDefined();
    const payload = completedCall![1];
    const iter =
      payload.perCaseRedactedIterations[0].iterations[0].redactedValues;
    expect(iter.payload).toMatch(/^<value truncated: \d+ bytes>$/);
    expect(iter.payload).toContain(`${5 * 1024}`);
  });
});

describe("emitTestRunDuplicated", () => {
  beforeEach(() => {
    emitMock.mockClear();
  });

  it("emits test_run.duplicated with sourceRunId and newRunId", async () => {
    const tx = makeTx({
      testRuns: {
        findUnique: vi.fn(async () => ({
          id: 2,
          name: "Copy of Run 1",
          projectId: 7,
        })),
      },
    });
    await emitTestRunDuplicated(2, 1, tx as never, { projectId: 7 });
    expect(emitMock).toHaveBeenCalledTimes(1);
    const [eventName, payload, opts] = emitMock.mock.calls[0];
    expect(eventName).toBe("test_run.duplicated");
    expect(payload).toMatchObject({
      newRunId: 2,
      sourceRunId: 1,
      runTitle: "Copy of Run 1",
      projectId: 7,
    });
    expect(opts.tx).toBe(tx);
  });
});

/**
 * publishTestRunWakeUp wiring.
 *
 * Catches the regression where an emitter fires a webhook but forgets the
 * companion SSE wake-up, OR where the wake-up is fired but the projectId
 * is missing/wrong (which silently breaks the list-page consumer because
 * the per-project channel never gets the publish). The webhook tests above
 * cover the webhook side; these tests cover the wake-up side.
 */
describe("publishTestRunWakeUp wiring", () => {
  beforeEach(() => {
    emitMock.mockClear();
    summaryMock.mockClear();
    countsMock.mockClear();
    wakeUpMock.mockClear();
  });

  it("fires test_run.state_changed wake-up with the run's projectId on a state change", async () => {
    const tx = makeTx({
      workflows: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({ name: "Open", workflowType: "NOT_STARTED" })
          .mockResolvedValueOnce({
            name: "In Progress",
            workflowType: "IN_PROGRESS",
          }),
      },
    });
    await emitTestRunUpdateEvents(
      {
        id: 18,
        projectId: 293,
        name: "Run 18",
        stateId: 100,
        isCompleted: false,
      },
      {
        id: 18,
        projectId: 293,
        name: "Run 18",
        stateId: 200,
        isCompleted: false,
      },
      tx as never
    );
    expect(wakeUpMock).toHaveBeenCalledTimes(1);
    expect(wakeUpMock).toHaveBeenCalledWith({
      event: "test_run.state_changed",
      runId: 18,
      projectId: 293,
    });
  });

  it("fires BOTH state_changed AND completed wake-ups on a DONE transition, each with the projectId", async () => {
    const tx = makeTx({
      workflows: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({
            name: "In Progress",
            workflowType: "IN_PROGRESS",
          })
          .mockResolvedValueOnce({ name: "Done", workflowType: "DONE" }),
      },
    });
    await emitTestRunUpdateEvents(
      {
        id: 42,
        projectId: 7,
        name: "Run 42",
        stateId: 100,
        isCompleted: false,
      },
      { id: 42, projectId: 7, name: "Run 42", stateId: 999, isCompleted: true },
      tx as never
    );
    expect(wakeUpMock).toHaveBeenCalledTimes(2);
    const events = wakeUpMock.mock.calls.map((c) => c[0]);
    expect(events).toContainEqual({
      event: "test_run.state_changed",
      runId: 42,
      projectId: 7,
    });
    expect(events).toContainEqual({
      event: "test_run.completed",
      runId: 42,
      projectId: 7,
    });
  });

  it("fires test_run.result_added wake-up with projectId AND the testRunCaseId as targetId", async () => {
    // emitTestRunResultAdded reads run + case from tx and publishes
    // {event, runId, projectId, targetId: testRunCaseId}
    const tx = makeTx({
      testRuns: {
        findUnique: vi.fn(async () => ({
          id: 99,
          name: "Run 99",
          projectId: 555,
        })),
      },
      testRunCases: {
        findUnique: vi.fn(async () => ({
          id: 50,
          repositoryCase: { id: 1000, name: "Login flow" },
        })),
      },
      status: {
        findUnique: vi.fn(async () => ({
          id: 1,
          name: "Passed",
          isCompleted: true,
          isSuccess: true,
          isFailure: false,
          color: { value: "#00FF00" },
        })),
      },
    });
    await emitTestRunResultAdded(
      {
        id: 7891,
        testRunCaseId: 50,
        attempt: 1,
        executedById: "u1",
        executedAt: new Date(),
      } as never,
      tx as never,
      { projectId: 555 }
    );
    expect(wakeUpMock).toHaveBeenCalledTimes(1);
    expect(wakeUpMock).toHaveBeenCalledWith({
      event: "test_run.result_added",
      runId: 99,
      projectId: 555,
      targetId: 50,
    });
  });

  it("does NOT fire a wake-up when neither stateId nor isCompleted changed", async () => {
    // No webhook → no wake-up. The list page consumer would never see
    // this no-op anyway, but we don't want speculative wake-ups either
    // (they'd cause unnecessary React Query refetch storms).
    const tx = makeTx();
    const row = {
      id: 1,
      projectId: 7,
      name: "Run 1",
      stateId: 100,
      isCompleted: false,
    };
    await emitTestRunUpdateEvents(row, row, tx as never);
    expect(wakeUpMock).not.toHaveBeenCalled();
  });
});
