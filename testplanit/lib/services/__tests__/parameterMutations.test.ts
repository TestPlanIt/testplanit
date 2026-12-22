import type { TxClient } from "~/lib/zenstack";
import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("~/lib/services/parameterMaintenance", () => ({
  updateHasParameters: vi.fn(async () => undefined),
}));

vi.mock("~/lib/services/testCaseVersionService", () => ({
  createTestCaseVersionInTransaction: vi.fn(async () => ({ id: 100 })),
}));

vi.mock("~/lib/services/parameterReferences", () => ({
  scanParameterReferences: vi.fn(async () => ({
    stepCount: 0,
    expectedCount: 0,
    rowCount: 0,
    steps: [],
    rows: [],
  })),
  rewriteParameterReferences: vi.fn(async () => undefined),
  removeParameterValues: vi.fn(async () => undefined),
}));

import { updateHasParameters } from "~/lib/services/parameterMaintenance";
import { createTestCaseVersionInTransaction } from "~/lib/services/testCaseVersionService";
import {
  removeParameterValues,
  rewriteParameterReferences,
} from "~/lib/services/parameterReferences";
import {
  createParameterInTransaction,
  ParameterNameInUseError,
  reorderParametersInTransaction,
  UnknownParametersError,
  updateParameterInTransaction,
  softDeleteParameterInTransaction,
} from "~/lib/services/parameterMutations";

const session = { id: "user-1", name: "User One", email: "u@example.com" };

interface BuildTxOpts {
  existingParam?: { id: number; name: string; testCaseId: number } | null;
  /** The case's parameter that holds the name being taken, if any. */
  nameHolder?: { id: number; isDeleted: boolean } | null;
  live?: Array<{ id: number; order: number }>;
  createReturn?: unknown;
  updateReturn?: unknown;
}

function buildTx(opts: BuildTxOpts = {}) {
  const calls: string[] = [];
  const txMock = {
    testCaseParameter: {
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        calls.push("testCaseParameter.create");
        return opts.createReturn ?? { id: 1, ...args.data };
      }),
      update: vi.fn(
        async (args: {
          where: { id: number };
          data: Record<string, unknown>;
        }) => {
          calls.push("testCaseParameter.update");
          return (
            opts.updateReturn ?? {
              id: args.where.id,
              ...(opts.existingParam ?? {}),
              ...args.data,
            }
          );
        }
      ),
      findFirst: vi.fn(async (args: { where: { name?: string } }) =>
        args.where.name === undefined
          ? (opts.existingParam ?? null)
          : (opts.nameHolder ?? null)
      ),
      findUnique: vi.fn(async (args: { where: { id: number } }) => ({
        id: args.where.id,
      })),
      findMany: vi.fn(async () => opts.live ?? []),
    },
    $executeRaw: vi.fn(async () => 1),
    repositoryCases: {
      update: vi.fn(async (args: Record<string, unknown>) => {
        calls.push("repositoryCases.update");
        return args;
      }),
    },
  };
  const tx = txMock as unknown as TxClient & typeof txMock;
  return { tx, calls };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("createParameterInTransaction", () => {
  it("calls create + updateHasParameters + currentVersion increment + version snapshot, in order", async () => {
    const { tx, calls } = buildTx();
    await createParameterInTransaction(
      tx,
      42,
      {
        testCaseId: 42,
        name: "username",
        type: "STRING",
        description: null,
        defaultValue: null,
        order: 0,
        required: false,
        sensitive: false,
        allowedValuesJson: null,
        lookupDataSetId: null,
      },
      session
    );

    expect(tx.testCaseParameter.create).toHaveBeenCalledTimes(1);
    expect(updateHasParameters).toHaveBeenCalledTimes(1);
    expect(updateHasParameters).toHaveBeenCalledWith(42, tx);

    // currentVersion increment must happen
    expect(tx.repositoryCases.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 42 },
        data: expect.objectContaining({
          currentVersion: { increment: 1 },
        }),
      })
    );

    expect(createTestCaseVersionInTransaction).toHaveBeenCalledTimes(1);
    expect(createTestCaseVersionInTransaction).toHaveBeenCalledWith(
      tx,
      42,
      expect.objectContaining({
        creatorId: "user-1",
        creatorName: expect.any(String),
      })
    );

    // Order: create -> updateHasParameters -> repositoryCases.update -> snapshot
    const createIdx = calls.indexOf("testCaseParameter.create");
    const repoIdx = calls.indexOf("repositoryCases.update");
    expect(createIdx).toBeLessThan(repoIdx);
  });
});

describe("a parameter name that is already held", () => {
  const data = { testCaseId: 42, name: "user", type: "STRING" as const };

  it("is refused when the other parameter is in use", async () => {
    const { tx } = buildTx({ nameHolder: { id: 5, isDeleted: false } });
    await expect(
      createParameterInTransaction(tx, 42, data, session)
    ).rejects.toBeInstanceOf(ParameterNameInUseError);
    expect(tx.testCaseParameter.create).not.toHaveBeenCalled();
    expect(tx.testCaseParameter.update).not.toHaveBeenCalled();
  });

  it("is taken over from a deleted parameter, without its settings or values", async () => {
    const { tx } = buildTx({ nameHolder: { id: 5, isDeleted: true } });
    await createParameterInTransaction(tx, 42, data, session);
    expect(tx.testCaseParameter.update).toHaveBeenCalledWith({
      where: { id: 5 },
      data: {
        type: "STRING",
        description: null,
        lookupDataSetId: null,
        required: false,
        sensitive: false,
        isDeleted: false,
      },
    });
    // The default value and the allowed values.
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
    expect(removeParameterValues).toHaveBeenCalledWith(tx, 42, "user");
  });

  it("refuses a rename onto it", async () => {
    const { tx } = buildTx({
      existingParam: { id: 7, name: "login", testCaseId: 42 },
      nameHolder: { id: 5, isDeleted: false },
    });
    await expect(
      updateParameterInTransaction(tx, 42, 7, { name: "user" }, session)
    ).rejects.toBeInstanceOf(ParameterNameInUseError);
    expect(rewriteParameterReferences).not.toHaveBeenCalled();
  });
});

describe("reorderParametersInTransaction", () => {
  const live = [
    { id: 1, order: 0 },
    { id: 2, order: 1 },
    { id: 3, order: 2 },
  ];

  it("moves what changed and makes one new version", async () => {
    const { tx } = buildTx({ live });
    await reorderParametersInTransaction(tx, 42, [2, 1, 3], session);
    expect(
      tx.testCaseParameter.update.mock.calls.map(([args]) => args)
    ).toEqual([
      { where: { id: 2 }, data: { order: 0 } },
      { where: { id: 1 }, data: { order: 1 } },
    ]);
    expect(createTestCaseVersionInTransaction).toHaveBeenCalledTimes(1);
  });

  it("refuses a list that is not the case's parameters", async () => {
    const { tx } = buildTx({ live });
    await expect(
      reorderParametersInTransaction(tx, 42, [2, 1], session)
    ).rejects.toBeInstanceOf(UnknownParametersError);
  });
});

describe("updateParameterInTransaction", () => {
  it("calls update + version invariants without rewrite when name unchanged", async () => {
    const { tx } = buildTx({
      existingParam: { id: 7, name: "username", testCaseId: 42 },
    });

    await updateParameterInTransaction(tx, 42, 7, { sensitive: true }, session);

    expect(tx.testCaseParameter.update).toHaveBeenCalledTimes(1);
    expect(rewriteParameterReferences).not.toHaveBeenCalled();
    expect(updateHasParameters).toHaveBeenCalledWith(42, tx);
    expect(createTestCaseVersionInTransaction).toHaveBeenCalledTimes(1);
  });

  it("invokes rewriteParameterReferences when name changes", async () => {
    const { tx } = buildTx({
      existingParam: { id: 7, name: "old", testCaseId: 42 },
    });

    await updateParameterInTransaction(tx, 42, 7, { name: "new" }, session);

    expect(rewriteParameterReferences).toHaveBeenCalledWith(
      tx,
      42,
      "old",
      "new"
    );
    expect(rewriteParameterReferences).toHaveBeenCalledTimes(1);
  });
});

describe("softDeleteParameterInTransaction", () => {
  it("performs soft delete (isDeleted: true) and invokes invariants — never tx.delete", async () => {
    const { tx } = buildTx({
      existingParam: { id: 9, name: "username", testCaseId: 42 },
    });

    await softDeleteParameterInTransaction(tx, 42, 9, session);

    // Must use update, not delete
    expect(tx.testCaseParameter.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 9 },
        data: expect.objectContaining({ isDeleted: true }),
      })
    );
    expect(updateHasParameters).toHaveBeenCalledWith(42, tx);
    expect(createTestCaseVersionInTransaction).toHaveBeenCalledTimes(1);
  });
});
