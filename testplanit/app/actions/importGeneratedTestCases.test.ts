import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerAuthSession: vi.fn(),
  userHasAreaPermission: vi.fn(),
  persistGeneratedTestCases: vi.fn(),
  repositoriesFindFirst: vi.fn(),
  foldersCount: vi.fn(),
  projectIntegrationFindFirst: vi.fn(),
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
    });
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
