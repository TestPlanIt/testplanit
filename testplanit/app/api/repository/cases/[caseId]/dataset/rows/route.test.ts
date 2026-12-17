import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  enhanced: {
    $auth: undefined as unknown,
    repositoryCases: { findFirst: vi.fn() },
    dataSet: { findFirst: vi.fn() },
    dataSetRow: {
      findFirst: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
      count: vi.fn(async () => 0),
    },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
  },
  storedRow: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.session }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
// The route asks one shared check whether the viewer may read sensitive
// values in the dataset's project; here it answers from the test's viewer.
vi.mock("~/lib/services/sensitiveValuesAccess", () => ({
  userCanReadSensitiveInProject: vi.fn(async ({ area }: { area: string }) => {
    const viewer = mocks.enhanced.$auth as
      | {
          access?: string;
          role?: {
            rolePermissions?: Array<{
              area: string;
              canReadSensitive: boolean;
            }>;
          };
        }
      | undefined;
    return (
      viewer?.access === "ADMIN" ||
      (viewer?.role?.rolePermissions ?? []).some(
        (p) => p.area === area && p.canReadSensitive
      )
    );
  }),
}));
vi.mock("~/lib/auth/utils", () => ({
  getEnhancedDb: vi.fn(async () => mocks.enhanced),
}));

import { ORMError, ORMErrorReason } from "@zenstackhq/orm";

import { DELETE, PATCH, POST } from "./route";

const MASK = "[REDACTED]";
const call = (
  handler: typeof PATCH | typeof POST | typeof DELETE,
  body: Record<string, unknown>
) =>
  handler({ json: async () => body } as never, {
    params: Promise.resolve({ caseId: "11" }),
  });

const member = { access: "USER", role: { rolePermissions: [] } };
const trusted = {
  access: "USER",
  role: {
    rolePermissions: [
      { area: "TestCaseRestrictedFields", canReadSensitive: true },
    ],
  },
};

describe("dataset rows: a viewer shown masked values", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.session.mockResolvedValue({ user: { id: "user-1" } });
    mocks.enhanced.$auth = member;
    mocks.enhanced.repositoryCases.findFirst.mockResolvedValue({
      id: 11,
      projectId: 3,
    });
    mocks.enhanced.dataSet.findFirst.mockResolvedValue({ id: 7, projectId: 3 });
    // What this viewer's own read returns: the sensitive value masked.
    mocks.enhanced.dataSetRow.findFirst.mockResolvedValue({
      id: 21,
      rowIndex: 0,
      valuesJson: { username: "alice", password: MASK },
    });
    mocks.storedRow.mockResolvedValue({
      valuesJson: { username: "alice", password: "s3cret" },
    });
    mocks.enhanced.$transaction.mockImplementation(async (run) =>
      run(mocks.enhanced)
    );
    // The row as stored, read with a lock and without the mask.
    mocks.enhanced.$queryRaw.mockImplementation(async () => [
      await mocks.storedRow(),
    ]);
    mocks.enhanced.dataSetRow.update.mockImplementation(async (args) => args);
    mocks.enhanced.dataSetRow.create.mockImplementation(async (args) => args);
  });

  const written = () =>
    mocks.enhanced.dataSetRow.update.mock.calls[0][0].data.valuesJson;

  it("keeps the stored value of a cell they did not change", async () => {
    await call(PATCH, { rowId: 21, valuesJson: { username: "alice-2" } });
    expect(written()).toEqual({ username: "alice-2", password: "s3cret" });
  });

  it("keeps the stored value when the mask is sent back with the row", async () => {
    await call(PATCH, {
      rowId: 21,
      valuesJson: { username: "alice-2", password: MASK },
    });
    expect(written()).toEqual({ username: "alice-2", password: "s3cret" });
  });

  it("can replace a sensitive value with a new one", async () => {
    await call(PATCH, { rowId: 21, valuesJson: { password: "rotated" } });
    expect(written()).toEqual({ username: "alice", password: "rotated" });
  });

  it("cannot add a row that holds the mask", async () => {
    await call(POST, {
      valuesJson: { username: "bob", password: MASK },
    });
    expect(
      mocks.enhanced.dataSetRow.create.mock.calls[0][0].data.valuesJson
    ).toEqual({ username: "bob" });
  });

  it("leaves the text alone for a viewer who may read sensitive values", async () => {
    mocks.enhanced.$auth = trusted;
    await call(PATCH, { rowId: 21, valuesJson: { password: MASK } });
    expect(written()).toEqual({ username: "alice", password: MASK });
  });
});

// The access rules refuse these writes for a user who may open the case but
// not edit its dataset. An update of a row the rules hide finds nothing; an
// updateMany changes nothing and raises no error.
describe("dataset rows: a user who may not edit the dataset", () => {
  const FORBIDDEN = {
    error: "You do not have permission to edit this dataset.",
    code: "FORBIDDEN",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.session.mockResolvedValue({ user: { id: "user-1" } });
    mocks.enhanced.$auth = member;
    mocks.enhanced.repositoryCases.findFirst.mockResolvedValue({
      id: 11,
      projectId: 3,
    });
    mocks.enhanced.dataSet.findFirst.mockResolvedValue({ id: 7, projectId: 3 });
    mocks.enhanced.dataSetRow.findFirst.mockResolvedValue({
      id: 21,
      rowIndex: 0,
      valuesJson: { username: "alice" },
    });
    mocks.storedRow.mockResolvedValue({ valuesJson: { username: "alice" } });
    mocks.enhanced.$transaction.mockImplementation(async (cb) =>
      cb(mocks.enhanced)
    );
    mocks.enhanced.$queryRaw.mockImplementation(async () => [
      await mocks.storedRow(),
    ]);
  });

  it("is told so when the change to a row is refused", async () => {
    mocks.enhanced.dataSetRow.update.mockRejectedValue(
      new ORMError(ORMErrorReason.NOT_FOUND, "Record not found")
    );
    const res = await call(PATCH, { rowId: 21, valuesJson: { username: "x" } });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(FORBIDDEN);
  });

  it("is told so when adding a row is refused", async () => {
    mocks.enhanced.dataSetRow.create.mockRejectedValue(
      new ORMError(ORMErrorReason.REJECTED_BY_POLICY, "not allowed")
    );
    const res = await call(POST, { valuesJson: { username: "bob" } });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(FORBIDDEN);
  });

  it("is told so when a delete changes nothing and the rows are still there", async () => {
    mocks.enhanced.dataSetRow.updateMany.mockResolvedValue({ count: 0 });
    const res = await call(DELETE, { rowIds: [21] });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(FORBIDDEN);
  });

  it("gets a plain success for rows that were already deleted", async () => {
    mocks.enhanced.dataSetRow.updateMany.mockResolvedValue({ count: 0 });
    mocks.enhanced.dataSetRow.findFirst.mockResolvedValue(null);
    const res = await call(DELETE, { rowIds: [21] });
    expect(res.status).toBe(200);
  });

  it("still fails with a 500 on an error that is not a refusal", async () => {
    mocks.enhanced.dataSetRow.update.mockRejectedValue(new Error("boom"));
    const res = await call(PATCH, { rowId: 21, valuesJson: { username: "x" } });
    expect(res.status).toBe(500);
  });
});
