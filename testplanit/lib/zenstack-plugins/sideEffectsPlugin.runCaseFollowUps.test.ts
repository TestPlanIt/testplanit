/**
 * What a run case write owes once its rows are written: the iterations of
 * the cases it restored, and a notice to the new assignee.
 *
 * The query hook finds both before the write, reading as the caller. The
 * after-write hook settles them on the rows the write changed, with the
 * transaction-bound client it is given. The two share only an
 * AsyncLocalStorage frame, so this test runs them the way the ORM does: the
 * mutation hook fires inside `proceed`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/queues", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/queues")>()),
  getNotificationQueue: () => ({ add: vi.fn(async () => ({ id: "job" })) }),
}));
vi.mock("~/lib/webhooks/event-emitters/testRunEvents", () => ({
  emitTestRunCreated: vi.fn(() => Promise.resolve()),
  emitTestRunDuplicated: vi.fn(() => Promise.resolve()),
  emitTestRunUpdateEvents: vi.fn(() => Promise.resolve()),
}));
vi.mock("~/lib/runCaseEligibilityGuard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/runCaseEligibilityGuard")>()),
  applyRunCaseEligibility: vi.fn(async () => undefined),
}));
vi.mock("~/lib/runCaseRestoreReset", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/runCaseRestoreReset")>()),
  findRunCasesToRestore: vi.fn(async () => []),
  restoreRunCaseIterations: vi.fn(async () => undefined),
}));
vi.mock("~/lib/runCaseAssignmentHook", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/runCaseAssignmentHook")>()),
  prepareRunCaseAssignment: vi.fn(async () => null),
}));
vi.mock("~/lib/services/assignmentNotifications", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("~/lib/services/assignmentNotifications")
  >()),
  notifyRunCaseAssignment: vi.fn(async () => undefined),
}));

import { runWithAuditContext } from "~/lib/auditContext";
import { prepareRunCaseAssignment } from "~/lib/runCaseAssignmentHook";
import {
  findRunCasesToRestore,
  restoreRunCaseIterations,
} from "~/lib/runCaseRestoreReset";
import { notifyRunCaseAssignment } from "~/lib/services/assignmentNotifications";
import { sideEffectsPlugin } from "./sideEffectsPlugin";

const onQuery = (sideEffectsPlugin as any).onQuery;
const afterEntityMutation = (sideEffectsPlugin as any).onEntityMutation.$all
  .afterEntityMutation;

const PLAIN_IN_TRANSACTION = { is: "the transaction's client, no plugins" };
const tx = { $unuseAll: vi.fn(() => PLAIN_IN_TRANSACTION) };

type RunCaseRow = {
  id: number;
  isDeleted: boolean;
  assignedToId: string | null;
};

/**
 * Runs a TestRunCases write through both hooks. `written` is what the
 * access-checked statement changed, as the after-write hook is given it.
 */
function write(args: unknown, written: RunCaseRow[]) {
  const proceed = vi.fn(async () => {
    await afterEntityMutation({
      model: "TestRunCases",
      action: "update",
      client: tx,
      loadAfterMutationEntities: async () => written,
      beforeMutationEntities: undefined,
    });
    return { count: written.length };
  });
  return runWithAuditContext(
    { userId: "user-1", userName: "Actor" } as never,
    async () =>
      await onQuery({
        model: "TestRunCases",
        operation: "updateMany",
        args,
        proceed,
        client: {
          $unuse: vi.fn(() => ({})),
          $unuseAll: vi.fn(() => ({})),
          $auth: { id: "user-1", access: "USER" },
        },
      })
  );
}

describe("sideEffectsPlugin — what a run case write owes afterwards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(findRunCasesToRestore).mockResolvedValue([]);
    vi.mocked(prepareRunCaseAssignment).mockResolvedValue(null);
  });

  it("restores the iterations of the removed cases the write brought back, in the write's transaction", async () => {
    vi.mocked(findRunCasesToRestore).mockResolvedValue([2, 3]);

    await write({ where: {}, data: { isDeleted: false } }, [
      { id: 2, isDeleted: false, assignedToId: null },
      // Written, but still removed.
      { id: 3, isDeleted: true, assignedToId: null },
      // Written, but it was not a removed case before.
      { id: 9, isDeleted: false, assignedToId: null },
    ]);

    expect(restoreRunCaseIterations).toHaveBeenCalledTimes(1);
    expect(restoreRunCaseIterations).toHaveBeenCalledWith(
      PLAIN_IN_TRANSACTION,
      [2]
    );
  });

  it("restores nothing when the write changed none of the removed cases", async () => {
    vi.mocked(findRunCasesToRestore).mockResolvedValue([2, 3]);

    await write({ where: {}, data: { isDeleted: false } }, []);

    expect(restoreRunCaseIterations).not.toHaveBeenCalled();
  });

  it("tells the assignee about the cases that changed hands in the write, and no others", async () => {
    vi.mocked(prepareRunCaseAssignment).mockResolvedValue({
      assignedToId: "user-2",
      testRunCaseIds: [1, 2],
    });

    await write({ where: {}, data: { assignedToId: "user-2" } }, [
      { id: 2, isDeleted: false, assignedToId: "user-2" },
      // Written, but it was this assignee's already.
      { id: 9, isDeleted: false, assignedToId: "user-2" },
    ]);

    expect(notifyRunCaseAssignment).toHaveBeenCalledTimes(1);
    expect(notifyRunCaseAssignment).toHaveBeenCalledWith(tx, {
      testRunCaseIds: [2],
      assignedToId: "user-2",
      actor: { id: "user-1", name: "Actor" },
    });
  });

  it("tells nobody when the write changed none of the cases", async () => {
    vi.mocked(prepareRunCaseAssignment).mockResolvedValue({
      assignedToId: "user-2",
      testRunCaseIds: [1, 2],
    });

    await write({ where: {}, data: { assignedToId: "user-2" } }, []);

    expect(notifyRunCaseAssignment).not.toHaveBeenCalled();
  });

  it("does nothing for a write that owes nothing", async () => {
    await write({ where: { id: 2 }, data: { order: 4 } }, [
      { id: 2, isDeleted: false, assignedToId: "user-2" },
    ]);

    expect(restoreRunCaseIterations).not.toHaveBeenCalled();
    expect(notifyRunCaseAssignment).not.toHaveBeenCalled();
  });
});
