import { describe, expect, it, vi } from "vitest";
import type { TxClient } from "~/lib/zenstack";

import { createTestCaseVersionInTransaction } from "~/lib/services/testCaseVersionService";

interface TestCaseFixtureOverrides {
  parameters?: Array<{
    id: number;
    name: string;
    description: string | null;
    type: "STRING" | "INTEGER" | "BOOLEAN" | "SELECT";
    defaultValue: string | null;
    order: number;
    required: boolean;
    sensitive: boolean;
    allowedValuesJson: unknown | null;
    lookupDataSetId: number | null;
  }>;
  attachments?: Array<{
    id: number;
    testCaseId: number | null;
    url: string;
    name: string;
    note: string | null;
    isDeleted: boolean;
    mimeType: string;
    size: bigint;
    createdAt: Date;
    createdById: string;
  }>;
}

function buildTestCaseFixture(overrides: TestCaseFixtureOverrides = {}) {
  return {
    id: 1,
    projectId: 10,
    repositoryId: 20,
    folderId: 30,
    templateId: 40,
    stateId: 50,
    creatorId: "user-1",
    name: "Test Case",
    estimate: null,
    forecastManual: null,
    forecastAutomated: null,
    automated: false,
    isArchived: false,
    order: 1,
    currentVersion: 2,
    project: { name: "Project" },
    folder: { name: "Folder" },
    template: { templateName: "Template" },
    state: { name: "Active" },
    creator: { name: "Creator" },
    caseTags: [{ tag: { name: "smoke" } }],
    caseIssues: [{ issue: { id: 7, name: "ISSUE-7", externalId: "EXT-7" } }],
    steps: [{ step: "step-text", expectedResult: "expected" }],
    parameters: overrides.parameters ?? [],
    attachments: overrides.attachments ?? [],
  };
}

function buildTx(testCase: ReturnType<typeof buildTestCaseFixture>) {
  const create = vi.fn<
    (args: { data: Record<string, unknown> }) => Promise<unknown>
  >(async ({ data }) => ({ id: 999, ...data }));
  const findUnique = vi.fn<
    (args: {
      where: { id: number };
      include: Record<string, unknown>;
    }) => Promise<unknown>
  >(async () => testCase);
  const findUser = vi.fn<
    (args: {
      where: { id: string };
    }) => Promise<{ name: string; email: string } | null>
  >(async ({ where }) =>
    where.id === "user-2"
      ? { name: "Edith Editor", email: "edith@example.com" }
      : null
  );
  return {
    tx: {
      repositoryCases: { findUnique },
      repositoryCaseVersions: { create },
      user: { findUnique: findUser },
    } as unknown as TxClient,
    findUnique,
    findUser,
    create,
  };
}

/** Who makes the version: not the fixture case's creator, "user-1". */
const AUTHOR = { creatorId: "user-2" };

describe("createTestCaseVersionInTransaction", () => {
  it("credits the version to the author it is given, not to the case's creator", async () => {
    const { tx, create } = buildTx(buildTestCaseFixture());

    await createTestCaseVersionInTransaction(tx, 1, AUTHOR);

    const data = create.mock.calls[0]![0]!.data as Record<string, unknown>;
    expect(data.creatorId).toBe("user-2");
    expect(data.creatorName).toBe("Edith Editor");
  });

  it("keeps the author name it is given, without reading the user", async () => {
    const { tx, create, findUser } = buildTx(buildTestCaseFixture());

    await createTestCaseVersionInTransaction(tx, 1, {
      creatorId: "imported-9",
      creatorName: "Ines Imported",
    });

    const data = create.mock.calls[0]![0]!.data as Record<string, unknown>;
    expect(data.creatorId).toBe("imported-9");
    expect(data.creatorName).toBe("Ines Imported");
    expect(findUser).not.toHaveBeenCalled();
  });

  it("keeps an author without a name by email", async () => {
    const { tx, create, findUser } = buildTx(buildTestCaseFixture());
    findUser.mockResolvedValueOnce({ name: "", email: "edith@example.com" });

    await createTestCaseVersionInTransaction(tx, 1, AUTHOR);

    const data = create.mock.calls[0]![0]!.data as Record<string, unknown>;
    expect(data.creatorName).toBe("edith@example.com");
  });

  it("does not read the case's creator for the snapshot", async () => {
    const { tx, findUnique } = buildTx(buildTestCaseFixture());

    await createTestCaseVersionInTransaction(tx, 1, AUTHOR);

    expect(findUnique.mock.calls[0]![0]!.include).not.toHaveProperty("creator");
  });

  it("snapshots the parameters array on the version when parameters exist", async () => {
    const fixture = buildTestCaseFixture({
      parameters: [
        {
          id: 101,
          name: "username",
          description: "the user",
          type: "STRING",
          defaultValue: "alice",
          order: 0,
          required: true,
          sensitive: false,
          allowedValuesJson: null,
          lookupDataSetId: null,
        },
        {
          id: 102,
          name: "env",
          description: null,
          type: "SELECT",
          defaultValue: null,
          order: 1,
          required: false,
          sensitive: false,
          allowedValuesJson: ["dev", "prod"],
          lookupDataSetId: null,
        },
      ],
    });
    const { tx, create, findUnique } = buildTx(fixture);

    await createTestCaseVersionInTransaction(tx, 1, AUTHOR);

    // The findUnique include must request parameters with the canonical filter/order/select.
    const includeArg = findUnique.mock.calls[0]![0]!.include;
    expect(includeArg.parameters).toEqual(
      expect.objectContaining({
        where: { isDeleted: false },
        orderBy: { order: "asc" },
      })
    );

    // The version data must include a parameters array of the right shape.
    const data = create.mock.calls[0]![0]!.data as Record<string, unknown>;
    expect(data.parameters).toEqual([
      {
        id: 101,
        name: "username",
        description: "the user",
        type: "STRING",
        defaultValue: "alice",
        order: 0,
        required: true,
        sensitive: false,
        allowedValuesJson: null,
        lookupDataSetId: null,
      },
      {
        id: 102,
        name: "env",
        description: null,
        type: "SELECT",
        defaultValue: null,
        order: 1,
        required: false,
        sensitive: false,
        allowedValuesJson: ["dev", "prod"],
        lookupDataSetId: null,
      },
    ]);
  });

  it("snapshots an empty parameters array when the case has none", async () => {
    const fixture = buildTestCaseFixture();
    const { tx, create } = buildTx(fixture);

    await createTestCaseVersionInTransaction(tx, 1, AUTHOR);

    const data = create.mock.calls[0]![0]!.data as Record<string, unknown>;
    expect(Array.isArray(data.parameters)).toBe(true);
    expect(data.parameters).toEqual([]);
  });

  it("relies on the include where-clause to exclude soft-deleted parameters", async () => {
    // The tx.repositoryCases.findUnique include filters with isDeleted=false.
    // Asserting the include shape (above test) is sufficient — Prisma honors the where.
    const fixture = buildTestCaseFixture({
      parameters: [
        {
          id: 200,
          name: "active",
          description: null,
          type: "STRING",
          defaultValue: null,
          order: 0,
          required: false,
          sensitive: false,
          allowedValuesJson: null,
          lookupDataSetId: null,
        },
      ],
    });
    const { tx, findUnique, create } = buildTx(fixture);

    await createTestCaseVersionInTransaction(tx, 1, AUTHOR);

    const include = findUnique.mock.calls[0]![0]!.include as {
      parameters: { where: { isDeleted: boolean } };
    };
    expect(include.parameters.where).toEqual({ isDeleted: false });
    const data = create.mock.calls[0]![0]!.data as {
      parameters: Array<{ name: string }>;
    };
    expect(data.parameters).toHaveLength(1);
    expect(data.parameters[0]!.name).toBe("active");
  });

  it("preserves all existing snapshot fields alongside the new parameters field", async () => {
    const fixture = buildTestCaseFixture();
    const { tx, create } = buildTx(fixture);

    await createTestCaseVersionInTransaction(tx, 1, AUTHOR);

    const data = create.mock.calls[0]![0]!.data as Record<string, unknown>;
    // Existing fields must remain present and unchanged.
    expect(data).toEqual(
      expect.objectContaining({
        repositoryCaseId: 1,
        staticProjectId: 10,
        staticProjectName: "Project",
        projectId: 10,
        repositoryId: 20,
        folderId: 30,
        folderName: "Folder",
        templateId: 40,
        templateName: "Template",
        name: "Test Case",
        stateId: 50,
        stateName: "Active",
        automated: false,
        isArchived: false,
        version: 2,
        steps: [{ step: "step-text", expectedResult: "expected" }],
        tags: ["smoke"],
        issues: [{ id: 7, name: "ISSUE-7", externalId: "EXT-7" }],
        attachments: [],
        links: [],
      })
    );
    // And the new field is also there.
    expect(data).toHaveProperty("parameters");
  });

  // Regression: attachments used to be hardcoded to `[]` and the relation was
  // never loaded, so every version claimed the case had none and the history
  // diff rendered them as deleted at that version.
  it("snapshots the case's attachments in the stored JSON shape", async () => {
    const fixture = buildTestCaseFixture({
      attachments: [
        {
          id: 130838,
          testCaseId: 1,
          url: "https://example.test/uploads/a",
          name: "totals.csv",
          note: "",
          isDeleted: false,
          mimeType: "text/csv",
          size: BigInt(34723),
          createdAt: new Date("2026-07-14T16:12:56.553Z"),
          createdById: "user-9",
        },
      ],
    });
    const { tx, create, findUnique } = buildTx(fixture);

    await createTestCaseVersionInTransaction(tx, 1, AUTHOR);

    // Soft-deleted attachments must not leak into the snapshot.
    const include = findUnique.mock.calls[0]![0]!.include as {
      attachments: { where: { isDeleted: boolean } };
    };
    expect(include.attachments.where).toEqual({ isDeleted: false });

    const data = create.mock.calls[0]![0]!.data as Record<string, unknown>;
    expect(data.attachments).toEqual([
      {
        id: 130838,
        testCaseId: 1,
        url: "https://example.test/uploads/a",
        name: "totals.csv",
        note: "",
        isDeleted: false,
        mimeType: "text/csv",
        // BigInt column, stored as a string — JSON cannot carry a BigInt.
        size: "34723",
        createdAt: "2026-07-14T16:12:56.553Z",
        createdById: "user-9",
      },
    ]);
  });

  // AddCase builds `versionFieldValues` from the case's dynamic fields and
  // explicitly skips the Steps field, because the version renders steps from
  // its own `steps` JSON. `copyFieldValues` has to honour the same rule — a
  // Steps-type field copied onto the version draws the steps a second time.
  it("copies field values onto the version but never a Steps-type field", async () => {
    const fixture = buildTestCaseFixture();
    const { tx, create } = buildTx(fixture);
    const createManyFieldVersionValues = vi.fn(async () => ({ count: 0 }));
    (tx as any).caseFieldValues = {
      findMany: vi.fn(async () => [
        {
          testCaseId: 1,
          value: 3,
          field: {
            displayName: "Priority",
            systemName: "priority",
            type: { type: "Dropdown" },
          },
        },
        {
          testCaseId: 1,
          value: "step blob",
          field: {
            displayName: "Steps",
            systemName: "steps",
            type: { type: "Steps" },
          },
        },
      ]),
    };
    (tx as any).caseFieldVersionValues = {
      createMany: createManyFieldVersionValues,
    };

    await createTestCaseVersionInTransaction(tx as any, 1, {
      ...AUTHOR,
      copyFieldValues: true,
    });

    const versionId = (await create.mock.results[0]!.value).id;
    expect(createManyFieldVersionValues).toHaveBeenCalledWith({
      data: [{ versionId, field: "Priority", value: 3 }],
    });
  });

  it("writes no field version values when the only field is a Steps field", async () => {
    const fixture = buildTestCaseFixture();
    const { tx } = buildTx(fixture);
    const createManyFieldVersionValues = vi.fn(async () => ({ count: 0 }));
    (tx as any).caseFieldValues = {
      findMany: vi.fn(async () => [
        {
          testCaseId: 1,
          value: "step blob",
          field: {
            displayName: "Steps",
            systemName: "steps",
            type: { type: "Steps" },
          },
        },
      ]),
    };
    (tx as any).caseFieldVersionValues = {
      createMany: createManyFieldVersionValues,
    };

    await createTestCaseVersionInTransaction(tx as any, 1, {
      ...AUTHOR,
      copyFieldValues: true,
    });

    expect(createManyFieldVersionValues).not.toHaveBeenCalled();
  });

  it("still honours an explicit attachments override", async () => {
    const fixture = buildTestCaseFixture({
      attachments: [
        {
          id: 1,
          testCaseId: 1,
          url: "https://example.test/uploads/ignored",
          name: "ignored.csv",
          note: null,
          isDeleted: false,
          mimeType: "text/csv",
          size: BigInt(1),
          createdAt: new Date("2026-07-14T00:00:00.000Z"),
          createdById: "user-9",
        },
      ],
    });
    const { tx, create } = buildTx(fixture);

    await createTestCaseVersionInTransaction(tx, 1, {
      ...AUTHOR,
      overrides: { attachments: [] },
    });

    const data = create.mock.calls[0]![0]!.data as Record<string, unknown>;
    expect(data.attachments).toEqual([]);
  });

  it("propagates a unique-constraint error without re-querying the aborted transaction", async () => {
    const fixture = buildTestCaseFixture();
    const { tx, create, findUnique } = buildTx(fixture);

    // Simulate the version insert hitting the (repositoryCaseId, version)
    // unique constraint. This runs inside the caller's interactive
    // transaction, so the violation poisons the whole transaction. The helper
    // must surface this original error directly — it must NOT swallow it and
    // run a follow-up findUnique/create on the now-aborted transaction (which
    // would only yield the confusing "current transaction is aborted" 25P02).
    const uniqueErr = Object.assign(new Error("Unique constraint failed"), {
      code: "P2002",
    });
    create.mockRejectedValueOnce(uniqueErr);

    await expect(
      createTestCaseVersionInTransaction(tx, 1, { ...AUTHOR, version: 1 })
    ).rejects.toBe(uniqueErr);

    // Exactly one fetch (the initial snapshot read) and one insert attempt —
    // no second findUnique refetch, no retried create on the aborted tx.
    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
  });
});
