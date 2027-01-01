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
  lock: vi.fn(async (..._query: unknown[]) => []),
  audit: vi.fn(async (_event: unknown) => undefined),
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
  captureAuditEvent: mocks.audit,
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

  it("answers 400 for a path id that is not a record id", async () => {
    const response = await (
      PATCH as unknown as (...args: unknown[]) => Promise<Response>
    )(
      { json: async () => ({ values: {} }) },
      { params: Promise.resolve({ runId: "7", caseId: "11", iterId: "13x" }) }
    );

    expect(response.status).toBe(400);
    expect(mocks.findIteration).not.toHaveBeenCalled();
  });

  it("looks for the iteration only in a run, a run case and a project that are not removed", async () => {
    mocks.findIteration.mockResolvedValue(null);

    const response = await patch({ username: "bob" });

    expect(response.status).toBe(404);
    expect(mocks.findIteration.mock.calls[0][0].where).toEqual({
      id: 13,
      testRunCaseId: 11,
      isDeleted: false,
      testRunCase: {
        testRunId: 7,
        isDeleted: false,
        testRun: { isDeleted: false, project: { isDeleted: false } },
      },
    });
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
    const takenAt = new Date("2026-12-31T10:00:00Z");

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
        snapshotAt: takenAt,
      });
      mocks.storedIteration.mockResolvedValue({
        valuesJson: { username: "alice", password: "s3cret" },
        isDeleted: false,
        statusId: null,
        dataSetSnapshot: { snapshotAt: new Date(takenAt) },
      });
      mocks.viewer.mockResolvedValue({
        access: "USER",
        role: { rolePermissions: [] },
      });
      mocks.auditedTransaction.mockImplementation(
        async (fn: (tx: unknown) => unknown) =>
          fn({
            $queryRaw: mocks.lock,
            testRunCaseIteration: {
              findUnique: mocks.storedIteration,
              update: mocks.update,
            },
          })
      );
    });

    it("locks the row before it reads the values it writes back", async () => {
      await patch({ username: "alice-2", password: MASK });

      expect((mocks.lock.mock.calls[0][0] as string[]).join("?")).toContain(
        'FROM "TestRunCaseIteration" WHERE id = ? FOR UPDATE'
      );
      expect(mocks.lock.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.storedIteration.mock.invocationCallOrder[0]
      );
    });

    it.each([
      ["was removed", { isDeleted: true }],
      ["got a result", { statusId: 4 }],
      [
        "belongs to rows the run case took again",
        { dataSetSnapshot: { snapshotAt: new Date("2026-12-31T10:05:00Z") } },
      ],
      ["was taken out of the run case's rows", { dataSetSnapshot: null }],
    ])("writes nothing when the row %s in the meantime", async (_what, now) => {
      mocks.storedIteration.mockResolvedValue({
        valuesJson: { username: "alice", password: "s3cret" },
        isDeleted: false,
        statusId: null,
        dataSetSnapshot: { snapshotAt: new Date(takenAt) },
        ...now,
      });

      const response = await patch({ username: "alice-2", password: MASK });

      expect(response.status).toBe(409);
      expect((await response.json()).code).toBe("ITERATION_CHANGED");
      expect(mocks.update).not.toHaveBeenCalled();
      expect(mocks.audit).not.toHaveBeenCalled();
    });

    it("records the earlier values of the run's copy with the sensitive ones masked, whoever saves", async () => {
      mocks.findSnapshot.mockResolvedValue({
        parametersJson: [
          { name: "username", type: "STRING", required: true },
          { name: "password", type: "STRING", required: true, sensitive: true },
        ],
        // As a viewer who reads sensitive values gets the row.
        rowsJson: [
          {
            sourceRowId: 1,
            rowIndex: 0,
            label: null,
            valuesJson: { username: "alice", password: "s3cret" },
          },
        ],
        snapshotAt: takenAt,
      });

      await patch({ username: "alice-2", password: "rotated" });

      const { metadata } = mocks.audit.mock.calls[0][0] as {
        metadata: { before: unknown; after: unknown };
      };
      expect(metadata.before).toEqual({ username: "alice", password: MASK });
      expect(metadata.after).toEqual({ username: "alice-2", password: MASK });
      expect(JSON.stringify(metadata)).not.toContain("s3cret");
      expect(JSON.stringify(metadata)).not.toContain("rotated");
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
