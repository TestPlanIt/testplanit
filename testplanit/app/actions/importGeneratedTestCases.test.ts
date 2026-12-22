import { beforeEach, describe, expect, it, vi } from "vitest";

// Add/Edit on Issues, which is asked for before an issue is created or a
// link to one is written. `mayEdit` is what the user is taken to have.
const issueAccess = vi.hoisted(() => ({ mayEdit: true }));
vi.mock("~/lib/services/issueAccess", () => ({
  userMayEditIssues: async () => issueAccess.mayEdit,
  userMayLinkIssues: async (
    _userId: string,
    _projectId: number,
    issueIds: readonly number[]
  ) => issueIds.length === 0 || issueAccess.mayEdit,
  resolveIssueProjects: async () => new Set<number>(),
}));
beforeEach(() => {
  issueAccess.mayEdit = true;
});

const mocks = vi.hoisted(() => ({
  getServerAuthSession: vi.fn(),
  userHasAreaPermission: vi.fn(),
  persistGeneratedTestCases: vi.fn(),
  repositoriesFindFirst: vi.fn(),
  foldersCount: vi.fn(),
  projectIntegrationFindFirst: vi.fn(),
}));

// Creating a tag takes its own permission; allowed unless a test says otherwise.
const tagMocks = vi.hoisted(() => ({
  mayCreate: vi.fn(async (_userId: string) => true),
}));
vi.mock("~/lib/services/tagPermission", () => ({
  userMayCreateTags: tagMocks.mayCreate,
}));

vi.mock("~/server/auth", () => ({
  getServerAuthSession: mocks.getServerAuthSession,
}));
vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: mocks.userHasAreaPermission,
}));
vi.mock("~/lib/services/testCaseImport", () => ({
  persistGeneratedTestCases: mocks.persistGeneratedTestCases,
}));
vi.mock("~/lib/auditContext", () => ({
  runWithAuditContext: (_ctx: unknown, fn: () => unknown) => fn(),
}));
vi.mock("~/lib/db", () => ({
  baseDb: {
    repositories: { findFirst: mocks.repositoriesFindFirst },
    repositoryFolders: { count: mocks.foldersCount },
    projectIntegration: { findFirst: mocks.projectIntegrationFindFirst },
  },
}));

import { importGeneratedTestCases } from "./importGeneratedTestCases";

const baseInput = {
  projectId: 1,
  projectName: "P",
  repositoryId: 10,
  folderId: 100,
  folderName: "F",
  templateId: 5,
  templateName: "T",
  stateId: 6,
  stateName: "S",
  maxOrder: 0,
  autoGenerateTags: false,
  testCases: [{ id: "a", name: "Case" }],
  fieldMappings: [],
} as any;

const success = {
  status: "success",
  importedCount: 1,
  importedIds: [42],
  errors: [],
  results: [],
};

describe("importGeneratedTestCases", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerAuthSession.mockResolvedValue({
      user: { id: "u1", name: "User", email: "u@example.com", access: "USER" },
    });
    mocks.userHasAreaPermission.mockResolvedValue(true);
    mocks.repositoriesFindFirst.mockResolvedValue({ id: 10 });
    mocks.foldersCount.mockImplementation(
      async ({ where }: any) => where.id.in.length
    );
    mocks.projectIntegrationFindFirst.mockResolvedValue({ id: "pi1" });
    mocks.persistGeneratedTestCases.mockResolvedValue(success);
  });

  it("refuses a caller who is not signed in", async () => {
    mocks.getServerAuthSession.mockResolvedValue(null);

    const result = await importGeneratedTestCases(baseInput);

    expect(result.status).toBe("error");
    expect(result.message).toBe("User not authenticated");
    expect(mocks.persistGeneratedTestCases).not.toHaveBeenCalled();
  });

  it("refuses a caller without add/edit on the repository", async () => {
    mocks.userHasAreaPermission.mockResolvedValue(false);

    const result = await importGeneratedTestCases(baseInput);

    expect(result.status).toBe("error");
    expect(result.importedCount).toBe(0);
    expect(mocks.userHasAreaPermission).toHaveBeenCalledWith(
      "u1",
      1,
      "TestCaseRepository",
      "canAddEdit"
    );
    expect(mocks.persistGeneratedTestCases).not.toHaveBeenCalled();
  });

  it("asks for Datasets Add/Edit only when a case comes with data rows", async () => {
    // Without rows the Datasets permission is not looked at.
    await importGeneratedTestCases(baseInput);
    expect(mocks.userHasAreaPermission).not.toHaveBeenCalledWith(
      "u1",
      1,
      "Datasets",
      "canAddEdit"
    );

    const withRows = {
      ...baseInput,
      testCases: [
        {
          id: "a",
          name: "Case",
          parameters: [{ name: "user" }],
          datasetRows: [{ rowIndex: 0, valuesJson: { user: "alice" } }],
        },
      ],
    };
    mocks.persistGeneratedTestCases.mockClear();
    mocks.userHasAreaPermission.mockImplementation(
      async (_user: string, _project: number, area: string) =>
        area !== "Datasets"
    );
    const refused = await importGeneratedTestCases(withRows);
    expect(refused.status).toBe("error");
    expect(mocks.persistGeneratedTestCases).not.toHaveBeenCalled();

    mocks.userHasAreaPermission.mockResolvedValue(true);
    expect(await importGeneratedTestCases(withRows)).toEqual(success);
  });

  it("imports for a caller with add/edit on the repository", async () => {
    const result = await importGeneratedTestCases(baseInput);

    expect(result).toEqual(success);
    expect(mocks.repositoriesFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 10, projectId: 1 } })
    );
    expect(mocks.foldersCount).toHaveBeenCalledWith({
      where: { id: { in: [100] }, projectId: 1 },
    });
    expect(mocks.persistGeneratedTestCases).toHaveBeenCalledWith(baseInput, {
      userId: "u1",
      userName: "User",
      access: "USER",
      mayCreateTags: true,
      mayEditIssues: true,
      canEditRestrictedFields: true,
    });
  });

  it("tells the import when the caller may not edit restricted fields", async () => {
    mocks.userHasAreaPermission.mockImplementation(
      async (_user: string, _project: number, area: string) =>
        area !== "TestCaseRestrictedFields"
    );

    await importGeneratedTestCases(baseInput);

    expect(mocks.userHasAreaPermission).toHaveBeenCalledWith(
      "u1",
      1,
      "TestCaseRestrictedFields",
      "canAddEdit"
    );
    expect(mocks.persistGeneratedTestCases).toHaveBeenCalledWith(
      baseInput,
      expect.objectContaining({ canEditRestrictedFields: false })
    );
  });

  it("tells the import when the caller may not add or edit issues", async () => {
    issueAccess.mayEdit = false;

    await importGeneratedTestCases(baseInput);

    expect(mocks.persistGeneratedTestCases).toHaveBeenCalledWith(
      baseInput,
      expect.objectContaining({ mayEditIssues: false })
    );
  });

  it("refuses a repository from another project", async () => {
    mocks.repositoriesFindFirst.mockResolvedValue(null);

    const result = await importGeneratedTestCases({
      ...baseInput,
      repositoryId: 99,
    });

    expect(result.status).toBe("error");
    expect(mocks.persistGeneratedTestCases).not.toHaveBeenCalled();
  });

  it("refuses a folder from another project", async () => {
    mocks.foldersCount.mockResolvedValue(0);

    const result = await importGeneratedTestCases({
      ...baseInput,
      folderId: 999,
    });

    expect(result.status).toBe("error");
    expect(mocks.persistGeneratedTestCases).not.toHaveBeenCalled();
  });

  it("checks the destination parent instead of the seeded flows' placeholder folder", async () => {
    const input = {
      ...baseInput,
      folderId: 0,
      linkIssueId: 7,
      destinationFolder: { name: "PROJ-1", parentId: null },
    };

    expect((await importGeneratedTestCases(input)).status).toBe("success");
    expect(mocks.foldersCount).not.toHaveBeenCalled();

    mocks.foldersCount.mockResolvedValue(0);
    const foreignParent = await importGeneratedTestCases({
      ...input,
      destinationFolder: { name: "PROJ-1", parentId: 555 },
    });
    expect(foreignParent.status).toBe("error");
    expect(mocks.foldersCount).toHaveBeenLastCalledWith({
      where: { id: { in: [555] }, projectId: 1 },
    });
  });

  it("refuses a source issue from an integration the project does not use", async () => {
    mocks.projectIntegrationFindFirst.mockResolvedValue(null);

    const result = await importGeneratedTestCases({
      ...baseInput,
      issue: {
        externalId: "10001",
        integrationId: 3,
        issueKey: "OTHER-1",
        title: "Overwritten",
      },
    });

    expect(result.status).toBe("error");
    expect(mocks.projectIntegrationFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { projectId: 1, integrationId: 3, isActive: true },
      })
    );
    expect(mocks.persistGeneratedTestCases).not.toHaveBeenCalled();
  });

  it("refuses ids that are not numbers", async () => {
    const result = await importGeneratedTestCases({
      ...baseInput,
      projectId: "1",
    });

    expect(result.status).toBe("error");
    expect(mocks.userHasAreaPermission).not.toHaveBeenCalled();
    expect(mocks.persistGeneratedTestCases).not.toHaveBeenCalled();
  });
});
