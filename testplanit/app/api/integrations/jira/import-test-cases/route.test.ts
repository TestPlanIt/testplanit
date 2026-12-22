import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Jira panel imports generated cases for the TestPlanIt user the Jira
 * account maps to. That user must be allowed to add test cases to the project
 * and to link them to the issue, and tags named on the cases are created only
 * when that user may create tags.
 */

const mocks = vi.hoisted(() => ({
  authenticateForgeWrite: vi.fn(),
  persistGeneratedTestCases: vi.fn(),
  userMayCreateTags: vi.fn(),
  userMayEditIssues: vi.fn(),
  userHasAreaPermission: vi.fn(),
}));

vi.mock("@/lib/services/forge-jira-auth", () => ({
  authenticateForgeWrite: mocks.authenticateForgeWrite,
  FORGE_CORS_HEADERS: {},
}));
vi.mock("@/lib/services/jira-panel-generation", () => ({
  templateBelongsToProject: vi.fn(async () => true),
  loadTemplateData: vi.fn(async () => ({
    template: { name: "Default" },
    fieldMappings: [],
  })),
  resolveImportTarget: vi.fn(async () => ({
    projectName: "Project",
    repositoryId: 1,
    folderId: 2,
    folderName: "Folder",
    stateId: 3,
    stateName: "Draft",
    maxOrder: 0,
  })),
  toImportCases: vi.fn((_template: unknown, cases: unknown) => cases),
}));
vi.mock("@/lib/services/testCaseImport", () => ({
  persistGeneratedTestCases: mocks.persistGeneratedTestCases,
}));
vi.mock("~/lib/services/tagPermission", () => ({
  userMayCreateTags: mocks.userMayCreateTags,
}));
vi.mock("~/lib/services/issueAccess", () => ({
  userMayEditIssues: mocks.userMayEditIssues,
}));
vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: mocks.userHasAreaPermission,
}));
vi.mock("@/lib/auditContext", () => ({
  runWithAuditContext: (_context: unknown, fn: () => unknown) => fn(),
}));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));

import { POST } from "./route";

const call = () =>
  POST(
    new NextRequest(
      "http://localhost/api/integrations/jira/import-test-cases",
      {
        method: "POST",
        body: JSON.stringify({
          projectId: 42,
          templateId: 7,
          issueKey: "ABC-1",
          autoGenerateTags: true,
          testCases: [{ id: "1", name: "Signs in", tags: ["login"] }],
        }),
      }
    )
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.userHasAreaPermission.mockResolvedValue(true);
  mocks.authenticateForgeWrite.mockResolvedValue({
    ok: true,
    integrationId: 9,
    user: { id: "user-1", name: "Ada", email: "ada@example.com" },
  });
  mocks.persistGeneratedTestCases.mockResolvedValue({ status: "success" });
  mocks.userMayEditIssues.mockResolvedValue(true);
});

describe("POST /api/integrations/jira/import-test-cases", () => {
  it("tells the import that the mapped user may not create tags", async () => {
    mocks.userMayCreateTags.mockResolvedValue(false);

    const res = await call();

    expect(res.status).toBe(200);
    expect(mocks.userMayCreateTags).toHaveBeenCalledWith("user-1");
    expect(mocks.persistGeneratedTestCases).toHaveBeenCalledWith(
      expect.objectContaining({ autoGenerateTags: true }),
      expect.objectContaining({ userId: "user-1", mayCreateTags: false })
    );
  });

  it("lets a user with the permission create the tags the cases name", async () => {
    mocks.userMayCreateTags.mockResolvedValue(true);

    await call();

    expect(mocks.persistGeneratedTestCases).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ mayCreateTags: true })
    );
  });

  it("tells the import whether the mapped user may link issues", async () => {
    mocks.userMayCreateTags.mockResolvedValue(true);
    mocks.userMayEditIssues.mockResolvedValue(false);

    await call();

    expect(mocks.userMayEditIssues).toHaveBeenCalledWith("user-1", 42);
    expect(mocks.persistGeneratedTestCases).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ mayEditIssues: false })
    );
  });

  it("tells the import whether the mapped user may edit restricted fields", async () => {
    mocks.userMayCreateTags.mockResolvedValue(true);
    mocks.userMayEditIssues.mockResolvedValue(true);
    mocks.userHasAreaPermission.mockResolvedValue(false);

    await call();

    expect(mocks.userHasAreaPermission).toHaveBeenCalledWith(
      "user-1",
      42,
      "TestCaseRestrictedFields",
      "canAddEdit"
    );
    expect(mocks.persistGeneratedTestCases).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ canEditRestrictedFields: false })
    );
  });

  it("asks whether the mapped user may generate cases for the issue", async () => {
    mocks.userMayCreateTags.mockResolvedValue(true);

    await call();

    expect(mocks.authenticateForgeWrite).toHaveBeenCalledWith(
      expect.anything(),
      {
        projectId: 42,
        generatesCasesFor: { issueId: undefined, issueKey: "ABC-1" },
      }
    );
  });

  it("imports nothing for a user who may not", async () => {
    mocks.authenticateForgeWrite.mockResolvedValue({
      ok: false,
      status: 403,
      error:
        "You don't have permission to add test cases and link issues in the selected TestPlanIt project.",
    });

    const res = await call();

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error:
        "You don't have permission to add test cases and link issues in the selected TestPlanIt project.",
    });
    expect(mocks.persistGeneratedTestCases).not.toHaveBeenCalled();
  });

  it("imports nothing for a caller the panel could not authenticate", async () => {
    mocks.authenticateForgeWrite.mockResolvedValue({
      ok: false,
      status: 403,
      error: "You don't have access to the selected TestPlanIt project.",
    });

    const res = await call();

    expect(res.status).toBe(403);
    expect(mocks.persistGeneratedTestCases).not.toHaveBeenCalled();
  });
});
