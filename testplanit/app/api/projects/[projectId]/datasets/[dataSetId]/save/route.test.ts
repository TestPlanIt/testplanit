import { ORMError, ORMErrorReason } from "@zenstackhq/orm";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("~/server/auth", () => ({
  authOptions: {},
}));

// Hoisted mocks (vi.mock factories run before the file's top-level
// statements, so all mock fns must be created inside vi.hoisted).
const mocks = vi.hoisted(() => ({
  dataSetFindFirst: vi.fn(),
  txDataSetVersionAggregate: vi.fn(),
  txDataSetVersionCreate: vi.fn(),
  txDataSetUpdate: vi.fn(),
  txDataSetRowFindMany: vi.fn(),
  txDataSetRowFindFirst: vi.fn(async () => null),
  txDataSetRowUpdateMany: vi.fn(),
  txDataSetRowCreateMany: vi.fn(),
  txDataSetVersionFindFirst: vi.fn(async () => null as unknown),
  // The only rows read with raw SQL are the live ones.
  txQueryRaw: vi.fn(async () => [] as unknown[]),
  // The signed-in user the route's client is bound to.
  viewer: { current: undefined as unknown },
  captureAuditEvent: vi.fn(async () => undefined) as unknown as ReturnType<
    typeof vi.fn<(...args: any[]) => Promise<void>>
  >,
}));

// The route asks one shared check whether the viewer may read sensitive
// values in the dataset's project; here it answers from the test's viewer.
vi.mock("~/lib/services/sensitiveValuesAccess", () => ({
  userCanReadSensitiveInProject: vi.fn(async ({ area }: { area: string }) => {
    const viewer = mocks.viewer.current as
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
  getEnhancedDb: vi.fn(async () => ({
    get $auth() {
      return mocks.viewer.current;
    },
    dataSet: { findFirst: mocks.dataSetFindFirst },
    $transaction: async (cb: any) =>
      cb({
        dataSetVersion: {
          aggregate: mocks.txDataSetVersionAggregate,
          create: mocks.txDataSetVersionCreate,
          findFirst: mocks.txDataSetVersionFindFirst,
        },
        $queryRaw: mocks.txQueryRaw,
        $executeRaw: vi.fn(),
        dataSet: { update: mocks.txDataSetUpdate },
        dataSetRow: {
          findFirst: mocks.txDataSetRowFindFirst,
          findMany: mocks.txDataSetRowFindMany,
          updateMany: mocks.txDataSetRowUpdateMany,
          createMany: mocks.txDataSetRowCreateMany,
        },
      }),
  })),
}));

// The pre-edit baseline is read through the unrestricted client, so it holds
// the stored values whoever makes the first save.
vi.mock("~/lib/db", () => ({
  baseDb: {
    dataSetRow: {
      findMany: (...args: any[]) => mocks.txDataSetRowFindMany(...args),
    },
  },
}));

vi.mock("~/lib/services/auditLog", () => ({
  captureAuditEvent: (...args: any[]) => mocks.captureAuditEvent(...args),
}));

import { getServerSession } from "next-auth";

import { POST } from "./route";

const session = { user: { id: "user-1", name: "Tester" } };

const buildPost = (
  projectId: string,
  dataSetId: string,
  body: unknown
): [
  NextRequest,
  { params: Promise<{ projectId: string; dataSetId: string }> },
] => {
  const url = `http://localhost/api/projects/${projectId}/datasets/${dataSetId}/save`;
  const req = new NextRequest(url, {
    method: "POST",
    body: JSON.stringify(body),
  });
  return [req, { params: Promise.resolve({ projectId, dataSetId }) }];
};

const sharedDataset = (
  overrides: Partial<{ id: number; isShared: boolean }> = {}
) => ({
  id: overrides.id ?? 7,
  isShared: overrides.isShared ?? true,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.txQueryRaw.mockResolvedValue([]);
  mocks.viewer.current = { access: "ADMIN" };
});

describe("POST /api/projects/[projectId]/datasets/[dataSetId]/save", () => {
  it("returns 401 when unauthenticated", async () => {
    (getServerSession as any).mockResolvedValue(null);
    const [req, ctx] = buildPost("1", "7", { rowsJson: [] });
    const res = await POST(req, ctx);
    expect(res.status).toBe(401);
  });

  it("returns 400 for non-numeric path params", async () => {
    (getServerSession as any).mockResolvedValue(session);
    const [req, ctx] = buildPost("x", "y", { rowsJson: [] });
    const res = await POST(req, ctx);
    expect(res.status).toBe(400);
  });

  it("returns 404 when the dataset is not found in the project", async () => {
    (getServerSession as any).mockResolvedValue(session);
    mocks.dataSetFindFirst.mockResolvedValue(null);
    const [req, ctx] = buildPost("1", "7", { rowsJson: [] });
    const res = await POST(req, ctx);
    expect(res.status).toBe(404);
  });

  it("returns 422 when the target dataset is an owner dataset (isShared=false)", async () => {
    (getServerSession as any).mockResolvedValue(session);
    mocks.dataSetFindFirst.mockResolvedValue(
      sharedDataset({ isShared: false })
    );
    const [req, ctx] = buildPost("1", "7", { rowsJson: [] });
    const res = await POST(req, ctx);
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error).toMatch(/owner datasets are not versioned/i);
  });

  it("returns 422 when the payload exceeds the 5000-row cap", async () => {
    (getServerSession as any).mockResolvedValue(session);
    mocks.dataSetFindFirst.mockResolvedValue(sharedDataset());

    const tooMany = Array.from({ length: 6000 }, (_, i) => ({
      label: `row-${i}`,
      valuesJson: { email: `u${i}@x` },
    }));
    const [req, ctx] = buildPost("1", "7", { rowsJson: tooMany });
    const res = await POST(req, ctx);
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error).toBe("Validation failed");
  });

  it("first save (lazy v1 backfill) writes v1 baseline + v2 post-edit and bumps DataSet.version to 2", async () => {
    (getServerSession as any).mockResolvedValue(session);
    mocks.dataSetFindFirst.mockResolvedValue(sharedDataset());
    // No prior versions → triggers lazy backfill.
    mocks.txDataSetVersionAggregate.mockResolvedValue({
      _max: { version: null },
    });
    // Two pre-existing live rows the backfill captures into v1.
    mocks.txDataSetRowFindMany.mockResolvedValue([
      {
        label: "alice",
        valuesJson: { email: "alice@x", password: "pa" },
      },
      {
        label: "bob",
        valuesJson: { email: "bob@x", password: "pb" },
      },
    ]);
    mocks.txQueryRaw.mockResolvedValue([
      { id: 31, rowIndex: 0 },
      { id: 32, rowIndex: 1 },
    ]);
    mocks.txDataSetVersionCreate
      // v1 (baseline)
      .mockResolvedValueOnce({ id: 100, version: 1, rowCount: 2 })
      // v2 (post-edit)
      .mockResolvedValueOnce({ id: 101, version: 2, rowCount: 1 });

    const [req, ctx] = buildPost("1", "7", {
      rowsJson: [{ valuesJson: { email: "carol@x", password: "pc" } }],
    });
    const res = await POST(req, ctx);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.version).toBe(2);
    expect(json.rowCount).toBe(1);

    // Two version creates: v1 baseline first, then v2 post-edit.
    expect(mocks.txDataSetVersionCreate).toHaveBeenCalledTimes(2);
    const v1Args = mocks.txDataSetVersionCreate.mock.calls[0][0];
    const v2Args = mocks.txDataSetVersionCreate.mock.calls[1][0];
    expect(v1Args.data.version).toBe(1);
    expect(v1Args.data.rowCount).toBe(2);
    expect(v2Args.data.version).toBe(2);
    expect(v2Args.data.rowCount).toBe(1);

    // W5 lock: v1 parametersJson is non-null AND derived from live row column names.
    expect(v1Args.data.parametersJson).not.toBeNull();
    expect(Array.isArray(v1Args.data.parametersJson)).toBe(true);
    expect(v1Args.data.parametersJson.map((p: any) => p.name).sort()).toEqual([
      "email",
      "password",
    ]);
    // Each derived parameter is { name, type: "STRING", order, required: false }
    for (const p of v1Args.data.parametersJson) {
      expect(p.type).toBe("STRING");
      expect(p.required).toBe(false);
      expect(typeof p.order).toBe("number");
    }

    // DataSet pointer bumps to 2.
    expect(mocks.txDataSetUpdate).toHaveBeenCalledWith({
      where: { id: 7 },
      data: { version: 2 },
    });

    // Live rows that are not in the save are soft-deleted, the new ones added.
    expect(mocks.txDataSetRowUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: [31, 32] } },
      data: { isDeleted: true },
    });
    expect(mocks.txDataSetRowCreateMany).toHaveBeenCalledTimes(1);
  });

  it("first save with EMPTY pre-edit dataset still backfills v1 with empty parametersJson (NOT null)", async () => {
    (getServerSession as any).mockResolvedValue(session);
    mocks.dataSetFindFirst.mockResolvedValue(sharedDataset());
    mocks.txDataSetVersionAggregate.mockResolvedValue({
      _max: { version: null },
    });
    mocks.txDataSetRowFindMany.mockResolvedValue([]); // empty pre-edit
    mocks.txDataSetVersionCreate
      .mockResolvedValueOnce({ id: 100, version: 1, rowCount: 0 })
      .mockResolvedValueOnce({ id: 101, version: 2, rowCount: 1 });

    const [req, ctx] = buildPost("1", "7", {
      rowsJson: [{ valuesJson: { email: "carol@x" } }],
    });
    await POST(req, ctx);

    const v1Args = mocks.txDataSetVersionCreate.mock.calls[0][0];
    // W5 lock: empty pre-edit → empty parametersJson array, NEVER null.
    expect(v1Args.data.parametersJson).not.toBeNull();
    expect(Array.isArray(v1Args.data.parametersJson)).toBe(true);
    expect(v1Args.data.parametersJson).toEqual([]);
  });

  it("subsequent save (existing v3) writes v4 and bumps pointer to 4", async () => {
    (getServerSession as any).mockResolvedValue(session);
    mocks.dataSetFindFirst.mockResolvedValue(sharedDataset());
    mocks.txDataSetVersionAggregate.mockResolvedValue({ _max: { version: 3 } });
    mocks.txDataSetVersionCreate.mockResolvedValueOnce({
      id: 200,
      version: 4,
      rowCount: 2,
    });

    const [req, ctx] = buildPost("1", "7", {
      rowsJson: [
        { valuesJson: { email: "a@x" } },
        { valuesJson: { email: "b@x" } },
      ],
    });
    const res = await POST(req, ctx);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.version).toBe(4);

    // Only one version create — no v1 backfill on a versioned dataset.
    expect(mocks.txDataSetVersionCreate).toHaveBeenCalledTimes(1);
    expect(mocks.txDataSetVersionCreate.mock.calls[0][0].data.version).toBe(4);

    // No backfill row read.
    expect(mocks.txDataSetRowFindMany).not.toHaveBeenCalled();

    // DataSet pointer bumped to 4.
    expect(mocks.txDataSetUpdate).toHaveBeenCalledWith({
      where: { id: 7 },
      data: { version: 4 },
    });
  });

  it("save with branchedFromVersionId=2 while DataSet.version=5 still writes v6 (NOT v3)", async () => {
    (getServerSession as any).mockResolvedValue(session);
    mocks.dataSetFindFirst.mockResolvedValue(sharedDataset());
    // Current max is 5 (the parent dataset version).
    mocks.txDataSetVersionAggregate.mockResolvedValue({ _max: { version: 5 } });
    mocks.txDataSetVersionCreate.mockResolvedValueOnce({
      id: 300,
      version: 6,
      rowCount: 1,
    });

    const [req, ctx] = buildPost("1", "7", {
      branchedFromVersionId: 2,
      rowsJson: [{ valuesJson: { email: "x@x" } }],
    });
    const res = await POST(req, ctx);
    expect(res.status).toBe(200);
    const json = await res.json();
    // Branched-from is captured in the audit metadata only; the new
    // version is currentMax+1, not branch+1.
    expect(json.version).toBe(6);
    expect(mocks.txDataSetVersionCreate.mock.calls[0][0].data.version).toBe(6);
    expect(mocks.txDataSetUpdate).toHaveBeenCalledWith({
      where: { id: 7 },
      data: { version: 6 },
    });
  });

  it("refuses a save based on a version that is not the newest", async () => {
    (getServerSession as any).mockResolvedValue(session);
    mocks.dataSetFindFirst.mockResolvedValue(sharedDataset());
    mocks.txDataSetVersionAggregate.mockResolvedValue({ _max: { version: 5 } });
    const [req, ctx] = buildPost("1", "7", { baseVersion: 4, rowsJson: [] });
    const res = await POST(req, ctx);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: "VERSION_CONFLICT",
      version: 5,
    });
    expect(mocks.txDataSetVersionCreate).not.toHaveBeenCalled();
  });

  it("names the cells that do not fit their column, and saves nothing", async () => {
    (getServerSession as any).mockResolvedValue(session);
    mocks.dataSetFindFirst.mockResolvedValue(sharedDataset());
    const [req, ctx] = buildPost("1", "7", {
      parametersJson: [
        { name: "user", type: "STRING", required: true, order: 0 },
        { name: "n", type: "INTEGER", order: 1 },
      ],
      rowsJson: [
        { valuesJson: { user: "a", n: "3" } },
        { valuesJson: { user: "", n: "x" } },
      ],
    });
    const res = await POST(req, ctx);
    expect(res.status).toBe(422);
    const { errors } = await res.json();
    expect(errors).toHaveLength(1);
    expect(errors[0].rowIndex).toBe(1);
    expect(errors[0].issues.map((i: any) => i.path)).toEqual([["user"], ["n"]]);
    expect(mocks.txDataSetVersionAggregate).not.toHaveBeenCalled();
  });

  it("stores typed values of declared columns only", async () => {
    (getServerSession as any).mockResolvedValue(session);
    mocks.dataSetFindFirst.mockResolvedValue(sharedDataset());
    mocks.txDataSetVersionAggregate.mockResolvedValue({ _max: { version: 1 } });
    mocks.txDataSetVersionCreate.mockResolvedValueOnce({ id: 9, version: 2 });
    const [req, ctx] = buildPost("1", "7", {
      parametersJson: [{ name: "n", type: "INTEGER", order: 0 }],
      rowsJson: [{ valuesJson: { n: "3", deleted: "left over" } }],
    });
    expect((await POST(req, ctx)).status).toBe(200);
    expect(mocks.txDataSetVersionCreate.mock.calls[0][0].data.rowsJson).toEqual(
      [{ label: null, valuesJson: { n: 3 } }]
    );
  });

  it("emits an audit event with newVersion + branchedFromVersionId in metadata", async () => {
    (getServerSession as any).mockResolvedValue(session);
    mocks.dataSetFindFirst.mockResolvedValue(sharedDataset());
    mocks.txDataSetVersionAggregate.mockResolvedValue({ _max: { version: 5 } });
    mocks.txDataSetVersionCreate.mockResolvedValueOnce({
      id: 300,
      version: 6,
      rowCount: 0,
    });

    const [req, ctx] = buildPost("1", "7", {
      branchedFromVersionId: 2,
      rowsJson: [],
    });
    await POST(req, ctx);

    expect(mocks.captureAuditEvent).toHaveBeenCalledTimes(1);
    const event = mocks.captureAuditEvent.mock.calls[0][0];
    expect(event).toMatchObject({
      action: "UPDATE",
      entityType: "DataSet",
      entityId: "7",
      projectId: 1,
      userId: "user-1",
      metadata: {
        newVersion: 6,
        branchedFromVersionId: 2,
        backfilledV1: false,
      },
    });
  });

  describe("for a viewer who is shown sensitive values masked", () => {
    const MASK = "[REDACTED]";

    beforeEach(() => {
      (getServerSession as any).mockResolvedValue(session);
      mocks.viewer.current = { access: "USER", role: { rolePermissions: [] } };
      mocks.dataSetFindFirst.mockResolvedValue(sharedDataset());
      mocks.txDataSetVersionAggregate.mockResolvedValue({
        _max: { version: null },
      });
      mocks.txDataSetVersionCreate.mockResolvedValue({
        id: 90,
        version: 2,
        rowCount: 1,
      });
      mocks.txDataSetRowFindMany.mockResolvedValue([
        { label: "svc", valuesJson: { account: "svc-1", token: "tok-123" } },
      ]);
    });

    // The rows of a version have no identity to match a returned mask to the
    // value it stands for, so the save is refused, not guessed at.
    it("refuses rows that still hold the mask", async () => {
      const [req, ctx] = buildPost("1", "7", {
        rowsJson: [
          { label: "svc", valuesJson: { account: "svc-2", token: MASK } },
        ],
      });
      const res = await POST(req, ctx);

      expect(res.status).toBe(422);
      expect((await res.json()).code).toBe("SENSITIVE_VALUES_MASKED");
      expect(mocks.txDataSetVersionCreate).not.toHaveBeenCalled();
      expect(mocks.txDataSetRowUpdateMany).not.toHaveBeenCalled();
    });

    it("captures the first baseline from the stored values", async () => {
      const [req, ctx] = buildPost("1", "7", {
        rowsJson: [
          { label: "svc", valuesJson: { account: "svc-2", token: "new" } },
        ],
      });
      const res = await POST(req, ctx);

      expect(res.status).toBe(200);
      const baseline = mocks.txDataSetVersionCreate.mock.calls[0][0].data;
      expect(baseline.version).toBe(1);
      expect(baseline.rowsJson).toEqual([
        { label: "svc", valuesJson: { account: "svc-1", token: "tok-123" } },
      ]);
    });

    it("saves the same text for a viewer who may read sensitive values", async () => {
      mocks.viewer.current = {
        access: "USER",
        role: {
          rolePermissions: [
            { area: "TestCaseRestrictedFields", canReadSensitive: true },
          ],
        },
      };
      const [req, ctx] = buildPost("1", "7", {
        rowsJson: [
          { label: "svc", valuesJson: { account: "svc-2", token: MASK } },
        ],
      });
      expect((await POST(req, ctx)).status).toBe(200);
    });
  });

  // A user who may open the dataset but not edit it: the access rules refuse
  // the write, by rejecting it or by hiding the rows from the statement.
  it.each([
    ["rejected by the access rules", ORMErrorReason.REJECTED_BY_POLICY],
    ["finds no row it may change", ORMErrorReason.NOT_FOUND],
  ])("answers 403 when the save is %s", async (_name, reason) => {
    (getServerSession as any).mockResolvedValue(session);
    mocks.dataSetFindFirst.mockResolvedValue(sharedDataset());
    mocks.txDataSetVersionAggregate.mockResolvedValue({ _max: { version: 3 } });
    mocks.txDataSetVersionCreate.mockRejectedValueOnce(
      new ORMError(reason, "refused")
    );

    const [req, ctx] = buildPost("1", "7", {
      rowsJson: [{ valuesJson: { email: "a@x" } }],
    });
    const res = await POST(req, ctx);

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "You do not have permission to edit this dataset.",
      code: "FORBIDDEN",
    });
  });
});
