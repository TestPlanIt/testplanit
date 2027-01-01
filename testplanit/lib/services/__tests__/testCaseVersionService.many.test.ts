import { describe, expect, it, vi } from "vitest";

vi.mock("~/lib/appUrl", () => ({ getAppUrl: () => "http://localhost" }));

import {
  createTestCaseVersionInTransaction,
  createTestCaseVersionsInTransaction,
} from "~/lib/services/testCaseVersionService";

/** A case as the version writers read it. */
const sourceCase = (id: number) => ({
  id,
  projectId: 7,
  repositoryId: 3,
  folderId: 40,
  templateId: 5,
  stateId: 11,
  name: `Case ${id}`,
  estimate: 120,
  forecastManual: null,
  forecastAutomated: null,
  order: id,
  automated: false,
  isArchived: false,
  currentVersion: 4,
  creatorId: "author-1",
  project: { name: "Project" },
  folder: { name: "Folder" },
  template: { templateName: "Template" },
  state: { name: "Draft" },
  creator: { name: "Ada Author" },
  caseTags: [{ tag: { name: "smoke" } }],
  caseIssues: [{ issue: { id: 9, name: "BUG-9", externalId: "9" } }],
  steps: [{ step: { type: "doc" }, expectedResult: { type: "doc" } }],
  parameters: [],
  attachments: [
    {
      id: 77,
      testCaseId: id,
      url: "s3://file",
      name: "file.png",
      note: null,
      isDeleted: false,
      mimeType: "image/png",
      size: BigInt(1024),
      createdAt: new Date("2026-01-02T03:04:05Z"),
      createdById: "author-1",
    },
  ],
});

const fieldValue = (
  testCaseId: number,
  displayName: string,
  type: string,
  value: unknown
) => ({
  testCaseId,
  value,
  field: { displayName, systemName: displayName.toLowerCase(), type: { type } },
});

function makeTx(caseIds: number[]) {
  let nextVersionId = 500;
  const tx = {
    repositoryCases: {
      findUnique: vi.fn(async ({ where: { id } }: any) =>
        caseIds.includes(id) ? sourceCase(id) : null
      ),
      findMany: vi.fn(async ({ where }: any) =>
        (where.id.in as number[])
          .filter((id) => caseIds.includes(id))
          .map(sourceCase)
      ),
    },
    repositoryCaseVersions: {
      create: vi.fn(async ({ data }: any) => ({
        id: ++nextVersionId,
        ...data,
      })),
      // Returned in reverse, as a database is free to do.
      createManyAndReturn: vi.fn(async ({ data }: any) =>
        data
          .map((row: any) => ({
            id: ++nextVersionId,
            repositoryCaseId: row.repositoryCaseId,
          }))
          .reverse()
      ),
    },
    caseFieldValues: {
      findMany: vi.fn(async ({ where }: any) => {
        const ids: number[] =
          typeof where.testCaseId === "number"
            ? [where.testCaseId]
            : where.testCaseId.in;
        return ids.flatMap((id) => [
          fieldValue(id, "Priority", "Dropdown", 2),
          fieldValue(id, "Steps", "Steps", [{ step: "x" }]),
          fieldValue(id, "Description", "Text Long", null),
        ]);
      }),
    },
    caseFieldVersionValues: { createMany: vi.fn(async () => ({ count: 0 })) },
    user: {
      findUnique: vi.fn(async ({ where: { id } }: any) =>
        id === "copier-1"
          ? { name: "Cora Copier", email: "cora@example.com" }
          : null
      ),
    },
  };
  return tx;
}

const createdAt = new Date("2026-06-01T00:00:00Z");

describe("createTestCaseVersionsInTransaction", () => {
  it("records for each case the snapshot the single writer records", async () => {
    const options = {
      version: 1,
      creatorId: "copier-1",
      creatorName: "Cora Copier",
      createdAt,
      copyFieldValues: true,
    };

    const single = makeTx([1, 2]);
    await createTestCaseVersionInTransaction(single as never, 1, options);
    await createTestCaseVersionInTransaction(single as never, 2, options);

    const many = makeTx([1, 2]);
    await createTestCaseVersionsInTransaction(many as never, [1, 2], options);

    const singleRows = single.repositoryCaseVersions.create.mock.calls.map(
      ([args]) => args.data
    );
    const [bulkCall] =
      many.repositoryCaseVersions.createManyAndReturn.mock.calls;
    expect(bulkCall[0].data).toEqual(singleRows);
    expect(singleRows[0]).toMatchObject({
      repositoryCaseId: 1,
      version: 1,
      creatorId: "copier-1",
      creatorName: "Cora Copier",
      createdAt,
      name: "Case 1",
      stateName: "Draft",
      tags: ["smoke"],
    });
  });

  it("credits every version to the one author, whose name it reads once", async () => {
    const tx = makeTx([1, 2, 3]);

    await createTestCaseVersionsInTransaction(tx as never, [1, 2, 3], {
      creatorId: "copier-1",
    });

    const [[{ data }]] = tx.repositoryCaseVersions.createManyAndReturn.mock
      .calls as unknown as [
      [{ data: Array<{ creatorId: string; creatorName: string }> }],
    ];
    expect(data.map((row) => [row.creatorId, row.creatorName])).toEqual(
      Array.from({ length: 3 }, () => ["copier-1", "Cora Copier"])
    );
    expect(tx.user.findUnique).toHaveBeenCalledTimes(1);
  });

  it("writes the versions and their field values with one statement each", async () => {
    const tx = makeTx([1, 2, 3]);

    const versionIds = await createTestCaseVersionsInTransaction(
      tx as never,
      [1, 2, 3],
      { version: 1, creatorId: "copier-1", copyFieldValues: true }
    );

    expect(tx.repositoryCases.findMany).toHaveBeenCalledTimes(1);
    expect(tx.repositoryCaseVersions.createManyAndReturn).toHaveBeenCalledTimes(
      1
    );
    expect(tx.caseFieldValues.findMany).toHaveBeenCalledTimes(1);
    expect(tx.caseFieldVersionValues.createMany).toHaveBeenCalledTimes(1);

    // Each case's values land on that case's version, whatever order the
    // versions came back in; a Steps field is never a version field value.
    const [[{ data: rows }]] = tx.caseFieldVersionValues.createMany.mock
      .calls as unknown as [[{ data: any[] }]];
    expect(rows).toHaveLength(6);
    for (const caseId of [1, 2, 3]) {
      expect(
        rows
          .filter((row) => row.versionId === versionIds.get(caseId))
          .map((row) => row.field)
      ).toEqual(["Priority", "Description"]);
    }
    expect(new Set(versionIds.values()).size).toBe(3);
  });

  it("gives the versions of one call the same time", async () => {
    const tx = makeTx([1, 2]);

    await createTestCaseVersionsInTransaction(tx as never, [1, 2], {
      version: 1,
      creatorId: "copier-1",
    });

    const [[{ data }]] = tx.repositoryCaseVersions.createManyAndReturn.mock
      .calls as unknown as [[{ data: Array<{ createdAt: Date }> }]];
    expect(data[0].createdAt).toBeInstanceOf(Date);
    expect(data[1].createdAt).toBe(data[0].createdAt);
  });

  it("leaves the field values alone unless asked to copy them", async () => {
    const tx = makeTx([1]);

    await createTestCaseVersionsInTransaction(tx as never, [1], {
      version: 1,
      creatorId: "copier-1",
    });

    expect(tx.caseFieldValues.findMany).not.toHaveBeenCalled();
    expect(tx.caseFieldVersionValues.createMany).not.toHaveBeenCalled();
  });

  it("works through a long list 200 cases at a time", async () => {
    const caseIds = Array.from({ length: 450 }, (_, index) => index + 1);
    const tx = makeTx(caseIds);

    const versionIds = await createTestCaseVersionsInTransaction(
      tx as never,
      caseIds,
      { version: 1, creatorId: "copier-1" }
    );

    expect(versionIds.size).toBe(450);
    expect(
      tx.repositoryCaseVersions.createManyAndReturn.mock.calls.map(
        ([args]) => args.data.length
      )
    ).toEqual([200, 200, 50]);
  });

  it("refuses a case that does not exist, before writing", async () => {
    const tx = makeTx([1]);

    await expect(
      createTestCaseVersionsInTransaction(tx as never, [1, 99], {
        version: 1,
        creatorId: "copier-1",
      })
    ).rejects.toThrow("Test case 99 not found");
    expect(
      tx.repositoryCaseVersions.createManyAndReturn
    ).not.toHaveBeenCalled();
  });

  it("does nothing for an empty list", async () => {
    const tx = makeTx([]);

    expect(
      (
        await createTestCaseVersionsInTransaction(tx as never, [], {
          creatorId: "copier-1",
        })
      ).size
    ).toBe(0);
    expect(tx.repositoryCases.findMany).not.toHaveBeenCalled();
    expect(tx.user.findUnique).not.toHaveBeenCalled();
  });
});
