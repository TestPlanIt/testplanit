import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  bulkUpdateFolder: vi.fn(),
  bulkIndex: vi.fn(),
  indexCase: vi.fn(),
  deleteCase: vi.fn(),
  folderFindUnique: vi.fn(),
  caseFindUnique: vi.fn(),
}));

vi.mock("../lib/rawDb", () => ({ rawDb: {} }));
vi.mock("./elasticsearchIndexing", () => ({
  bulkIndexRepositoryCases: mocks.bulkIndex,
  bulkUpdateRepositoryCaseFolder: mocks.bulkUpdateFolder,
  deleteRepositoryCase: mocks.deleteCase,
  indexRepositoryCase: mocks.indexCase,
}));
vi.mock("./elasticsearchService", () => ({
  createRepositoryCaseIndex: vi.fn(),
}));
vi.mock("./unifiedElasticsearchService", () => ({
  buildCustomFieldDocuments: vi.fn(() => []),
}));
vi.mock("./searchTenant", () => ({
  resolveSearchDb: (client: unknown) => client,
}));

import {
  syncMovedRepositoryCasesToElasticsearch,
  syncRepositoryCasesInChunks,
} from "./repositoryCaseSync";

/** Folder 50 "Archive" sits under folder 5 "Suites". */
const db = {
  repositoryFolders: { findUnique: mocks.folderFindUnique },
  repositoryCases: { findUnique: mocks.caseFindUnique },
} as never;

describe("syncMovedRepositoryCasesToElasticsearch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.folderFindUnique.mockImplementation(
      async ({ where: { id } }: { where: { id: number } }) =>
        id === 50
          ? { id: 50, name: "Archive", parent: { id: 5, name: "Suites" } }
          : { id: 5, name: "Suites", parent: null }
    );
    mocks.bulkUpdateFolder.mockResolvedValue([]);
    mocks.caseFindUnique.mockResolvedValue(null);
  });

  it("writes the new folder and its path into the moved cases' documents", async () => {
    const ok = await syncMovedRepositoryCasesToElasticsearch(
      [1, 2, 3],
      50,
      "tenant-a",
      db
    );

    expect(ok).toBe(true);
    expect(mocks.bulkUpdateFolder).toHaveBeenCalledTimes(1);
    expect(mocks.bulkUpdateFolder).toHaveBeenCalledWith(
      [1, 2, 3],
      { folderId: 50, folderPath: "/Suites/Archive" },
      "tenant-a"
    );
    expect(mocks.caseFindUnique).not.toHaveBeenCalled();
  });

  it("works out the folder path once and sends 1,000 cases per request", async () => {
    const caseIds = Array.from({ length: 2500 }, (_, index) => index + 1);

    await syncMovedRepositoryCasesToElasticsearch(caseIds, 50, undefined, db);

    expect(
      mocks.bulkUpdateFolder.mock.calls.map(([ids]) => (ids as number[]).length)
    ).toEqual([1000, 1000, 500]);
    // Folder 50 and its parent: one walk, whatever the number of cases.
    expect(mocks.folderFindUnique).toHaveBeenCalledTimes(2);
  });

  it("indexes in full, in one request, the cases that have no document yet", async () => {
    mocks.bulkUpdateFolder.mockResolvedValue([2, 3, 4]);
    mocks.bulkIndex.mockResolvedValue(true);
    const fullCase = (id: number, isArchived = false) => ({
      id,
      projectId: 7,
      repositoryId: 1,
      folderId: 50,
      templateId: 1,
      stateId: 1,
      name: `Case ${id}`,
      isArchived,
      isDeleted: false,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      creatorId: "user-1",
      project: { name: "Project" },
      folder: { name: "Archive" },
      template: { templateName: "Default" },
      state: {
        name: "Draft",
        icon: { name: "circle" },
        color: { value: "#888888" },
      },
      creator: { name: "Dana" },
      caseTags: [],
      caseFieldValues: [],
      steps: [],
    });
    mocks.caseFindUnique.mockImplementation(
      async ({ where: { id } }: { where: { id: number } }) =>
        // Case 3 is archived; case 4 is gone.
        id === 4 ? null : fullCase(id, id === 3)
    );

    const ok = await syncMovedRepositoryCasesToElasticsearch(
      [1, 2, 3, 4],
      50,
      "tenant-a",
      db
    );

    expect(ok).toBe(true);
    expect(mocks.bulkIndex).toHaveBeenCalledTimes(1);
    const [documents, tenantId] = mocks.bulkIndex.mock.calls[0];
    expect((documents as Array<{ id: number }>).map((doc) => doc.id)).toEqual([
      2,
    ]);
    expect(tenantId).toBe("tenant-a");
    expect(mocks.deleteCase).not.toHaveBeenCalled();
  });

  it("stops and reports failure when the index cannot be reached", async () => {
    mocks.bulkUpdateFolder.mockResolvedValue(null);
    const caseIds = Array.from({ length: 2500 }, (_, index) => index + 1);

    expect(
      await syncMovedRepositoryCasesToElasticsearch(caseIds, 50, undefined, db)
    ).toBe(false);
    expect(mocks.bulkUpdateFolder).toHaveBeenCalledTimes(1);
  });

  it("does nothing for an empty list", async () => {
    expect(await syncMovedRepositoryCasesToElasticsearch([], 50)).toBe(true);
    expect(mocks.bulkUpdateFolder).not.toHaveBeenCalled();
    expect(mocks.folderFindUnique).not.toHaveBeenCalled();
  });
});

describe("syncRepositoryCasesInChunks", () => {
  const fullCase = (id: number, isArchived = false) => ({
    id,
    projectId: 7,
    repositoryId: 1,
    folderId: 50,
    templateId: 1,
    stateId: 1,
    name: `Case ${id}`,
    isArchived,
    isDeleted: false,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    creatorId: "user-1",
    project: { name: "Project" },
    folder: { name: "Archive" },
    template: { templateName: "Default" },
    state: {
      name: "Draft",
      icon: { name: "circle" },
      color: { value: "#888888" },
    },
    creator: { name: "Dana" },
    caseTags: [],
    caseFieldValues: [],
    steps: [],
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.folderFindUnique.mockResolvedValue({
      id: 50,
      name: "Archive",
      parent: null,
    });
    mocks.caseFindUnique.mockImplementation(
      async ({ where: { id } }: { where: { id: number } }) => fullCase(id)
    );
    mocks.bulkIndex.mockResolvedValue(true);
    mocks.deleteCase.mockResolvedValue(true);
  });

  it("indexes a long list 200 cases per request", async () => {
    const caseIds = Array.from({ length: 450 }, (_, index) => index + 1);

    expect(await syncRepositoryCasesInChunks(caseIds, "tenant-a", db)).toBe(
      true
    );

    expect(
      mocks.bulkIndex.mock.calls.map(
        ([documents]) => (documents as unknown[]).length
      )
    ).toEqual([200, 200, 50]);
    expect(mocks.bulkIndex.mock.calls[0][1]).toBe("tenant-a");
    expect(mocks.deleteCase).not.toHaveBeenCalled();
  });

  it("removes the document of an archived case and of one whose row is gone", async () => {
    mocks.caseFindUnique.mockImplementation(
      async ({ where: { id } }: { where: { id: number } }) =>
        id === 3 ? null : fullCase(id, id === 2)
    );

    await syncRepositoryCasesInChunks([1, 2, 3], "tenant-a", db);

    const [documents] = mocks.bulkIndex.mock.calls[0];
    expect((documents as Array<{ id: number }>).map((doc) => doc.id)).toEqual([
      1,
    ]);
    expect(mocks.deleteCase.mock.calls).toEqual([
      [2, "tenant-a"],
      [3, "tenant-a"],
    ]);
  });

  it("reports a failed request and still sends the rest", async () => {
    mocks.bulkIndex.mockResolvedValueOnce(false).mockResolvedValue(true);
    const caseIds = Array.from({ length: 450 }, (_, index) => index + 1);

    expect(await syncRepositoryCasesInChunks(caseIds, undefined, db)).toBe(
      false
    );
    expect(mocks.bulkIndex).toHaveBeenCalledTimes(3);
  });

  it("does nothing for an empty list", async () => {
    expect(await syncRepositoryCasesInChunks([])).toBe(true);
    expect(mocks.bulkIndex).not.toHaveBeenCalled();
  });
});
