import { beforeEach, describe, expect, it, vi } from "vitest";

// The run-case lookup reads tables these fake clients do not have; the
// snapshot's own flags are what these tests exercise.
vi.mock("~/lib/services/sensitiveColumns", async (original) => ({
  ...(await original<typeof import("~/lib/services/sensitiveColumns")>()),
  sensitiveNamesByRunCase: vi.fn(async () => new Map()),
}));

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  findIteration: vi.fn(),
  findSnapshot: vi.fn(),
  transaction: vi.fn(),
  auditedTransaction: vi.fn(),
  storedIteration: vi.fn(),
  viewer: vi.fn(),
  update: vi.fn(),
  mayRecord: vi.fn(async () => true),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.session }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/auth/utils", () => ({
  getEnhancedDb: vi.fn(async () => ({
    testRunCaseIteration: { findFirst: mocks.findIteration },
    testRunCaseDataSetSnapshot: { findFirst: mocks.findSnapshot },
  })),
}));
vi.mock("~/lib/db", () => ({
  baseDb: {
    $transaction: mocks.transaction,
    user: { findUnique: mocks.viewer },
    testRunCaseIteration: { findUnique: mocks.storedIteration },
  },
}));
vi.mock("~/lib/audit/auditedTransaction", () => ({
  auditedTransaction: mocks.auditedTransaction,
}));
vi.mock("~/lib/services/resultGuards", () => ({
  userCanMutateResults: mocks.mayRecord,
}));
vi.mock("~/lib/auditContext", () => ({ updateAuditContext: vi.fn() }));
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: unknown) => handler,
}));
vi.mock("~/lib/services/auditLog", () => ({
  captureAuditEvent: vi.fn(async () => undefined),
}));

import { PATCH } from "./route";

const patch = (values: Record<string, unknown>) =>
  (PATCH as unknown as (...args: unknown[]) => Promise<Response>)(
    { json: async () => ({ values }) },
    { params: Promise.resolve({ runId: "7", caseId: "11", iterId: "13" }) }
  );

describe("PATCH iteration values", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mayRecord.mockResolvedValue(true);
    mocks.session.mockResolvedValue({ user: { id: "user-1" } });
  });

  // The route writes through the unrestricted client, so the completed-run
  // lock in the access rules does not reach it.
  it("refuses to change the values of an iteration on a completed run", async () => {
    mocks.findIteration.mockResolvedValue({
      id: 13,
      rowIndex: 0,
      statusId: null,
      valuesJson: { username: "alice" },
      dataSetSnapshotId: 5,
      testRunCase: { testRun: { projectId: 3, isCompleted: true } },
    });

    const response = await patch({ username: "mallory" });

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("RUN_COMPLETED");
    expect(mocks.findSnapshot).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.auditedTransaction).not.toHaveBeenCalled();
  });

  it("goes on to the snapshot for an iteration on an open run", async () => {
    mocks.findIteration.mockResolvedValue({
      id: 13,
      rowIndex: 0,
      statusId: null,
      valuesJson: { username: "alice" },
      dataSetSnapshotId: 5,
      testRunCase: { testRun: { projectId: 3, isCompleted: false } },
    });
    mocks.findSnapshot.mockResolvedValue(null);

    const response = await patch({ username: "bob" });

    expect(mocks.findSnapshot).toHaveBeenCalled();
    expect(response.status).toBe(422);
  });

  it.each([
    ["who may not record results", { statusId: null }, false, 403],
    ["of an iteration that has a result", { statusId: 4 }, true, 409],
  ])("refuses a user %s", async (_who, stored, mayRecord, status) => {
    mocks.mayRecord.mockResolvedValue(mayRecord);
    mocks.findIteration.mockResolvedValue({
      id: 13,
      rowIndex: 0,
      ...stored,
      valuesJson: { username: "alice" },
      dataSetSnapshotId: 5,
      testRunCase: { testRun: { projectId: 3, isCompleted: false } },
    });
    const response = await patch({ username: "bob" });
    expect(response.status).toBe(status);
    expect(mocks.auditedTransaction).not.toHaveBeenCalled();
  });

  describe("for a viewer shown masked values", () => {
    const MASK = "[REDACTED]";

    beforeEach(() => {
      // What this viewer's own read returns: the sensitive value masked.
      mocks.findIteration.mockResolvedValue({
        id: 13,
        rowIndex: 0,
        statusId: null,
        valuesJson: { username: "alice", password: MASK },
        dataSetSnapshotId: 5,
        testRunCase: { testRun: { projectId: 3, isCompleted: false } },
      });
      mocks.findSnapshot.mockResolvedValue({
        parametersJson: [
          { name: "username", type: "STRING", required: true },
          {
            name: "password",
            type: "STRING",
            required: true,
            sensitive: true,
          },
        ],
        rowsJson: [{ username: "alice", password: MASK }],
      });
      mocks.storedIteration.mockResolvedValue({
        valuesJson: { username: "alice", password: "s3cret" },
      });
      mocks.viewer.mockResolvedValue({
        access: "USER",
        role: { rolePermissions: [] },
      });
      mocks.auditedTransaction.mockImplementation(
        async (fn: (tx: unknown) => unknown) =>
          fn({ testRunCaseIteration: { update: mocks.update } })
      );
    });

    it("keeps the stored sensitive value and returns it masked", async () => {
      const response = await patch({ username: "alice-2", password: MASK });

      expect(response.status).toBe(200);
      expect(mocks.update.mock.calls[0][0].data.valuesJson).toEqual({
        username: "alice-2",
        password: "s3cret",
      });
      expect((await response.json()).iteration.valuesJson).toEqual({
        username: "alice-2",
        password: MASK,
      });
    });

    it("lets them set a new sensitive value without reading it back", async () => {
      const response = await patch({ username: "alice", password: "rotated" });

      expect(mocks.update.mock.calls[0][0].data.valuesJson).toEqual({
        username: "alice",
        password: "rotated",
      });
      expect((await response.json()).iteration.valuesJson.password).toBe(MASK);
    });
  });
});
