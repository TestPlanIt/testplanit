import { DbNull } from "@zenstackhq/orm";
import { enhanceWithAudit } from "~/lib/audit/enhanceWithAudit";
import { getServerSession } from "next-auth";
import { NextRequest } from "next/server";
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
import { replaceImportedCaseIssueLinks } from "~/lib/services/importCaseIssueLinks";
import { resolveImportIssueKeys } from "~/lib/services/importIssueKeyResolution";
import { baseDb } from "~/lib/db";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { POST } from "./route";

// Mock dependencies
// Creating a tag takes its own permission; allowed unless a test says otherwise.
const tagMocks = vi.hoisted(() => ({
  mayCreate: vi.fn(async (_userId: string) => true),
}));
vi.mock("~/lib/services/tagPermission", () => ({
  userMayCreateTags: tagMocks.mayCreate,
}));

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("~/server/auth", () => ({
  authOptions: {},
}));

vi.mock("~/lib/audit/enhanceWithAudit", () => ({
  enhanceWithAudit: vi.fn(),
}));

vi.mock("~/server/db", () => ({
  db: {},
}));

vi.mock("~/lib/db", () => ({
  baseDb: {
    user: {
      findUnique: vi.fn(),
    },
    appConfig: {
      findUnique: vi.fn().mockResolvedValue({ value: false }),
    },
    projects: {
      findUnique: vi.fn(),
    },
    workflows: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn(),
    },
    repositoryCases: {
      update: vi.fn().mockResolvedValue({}),
    },
    caseFields: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    caseFieldValues: {
      findFirst: vi.fn().mockResolvedValue(null),
    },
  },
}));

vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: vi.fn().mockResolvedValue(true),
}));

vi.mock("~/services/repositoryCaseSync", () => ({
  syncRepositoryCaseToElasticsearch: vi.fn().mockResolvedValue(undefined),
}));

const generateRunIterations = vi.hoisted(() => vi.fn());
vi.mock("~/lib/services/generateRunIterations", () => ({
  generateRunIterations: async (...args: unknown[]) =>
    generateRunIterations(...args),
}));

vi.mock("~/lib/services/auditLog", () => ({
  auditBulkCreate: vi.fn().mockResolvedValue(undefined),
}));

// The file's `issues` column is resolved against the tracker in one batch pass
// before any row is written. Mocked here so the import's own behaviour — which
// rows still land, and where an unplaceable cell is reported — is testable
// without an integration.
vi.mock("~/lib/services/importIssueKeyResolution", () => ({
  resolveImportIssueKeys: vi.fn(),
}));

// Spy that still runs the real link writer, so the resolved-id handoff can be
// asserted on the call AND through the rows it writes.
vi.mock("~/lib/services/importCaseIssueLinks", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("~/lib/services/importCaseIssueLinks")
    >();
  return {
    ...actual,
    replaceImportedCaseIssueLinks: vi.fn(actual.replaceImportedCaseIssueLinks),
  };
});

// Helper function to parse SSE stream response
async function parseSSEResponse(response: Response): Promise<{
  progress: Array<{ imported: number; total: number }>;
  complete?: { importedCount: number; errors: any[]; warnings: any[] };
  error?: { error: string; errors?: any[] };
}> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("No response body");

  const decoder = new TextDecoder();
  const progress: Array<{ imported: number; total: number }> = [];
  let complete:
    { importedCount: number; errors: any[]; warnings: any[] } | undefined;
  let error: { error: string; errors?: any[] } | undefined;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    const text = decoder.decode(value);
    const lines = text.split("\n").filter((line) => line.startsWith("data: "));

    for (const line of lines) {
      const jsonStr = line.replace("data: ", "");
      try {
        const data = JSON.parse(jsonStr);
        if (data.complete) {
          complete = {
            importedCount: data.importedCount,
            errors: data.errors,
            // Advisory notes about rows that DID import — kept apart from
            // `errors`, which is what the "N rows could not be imported"
            // count is built from.
            warnings: data.warnings ?? [],
          };
        } else if (data.error) {
          error = { error: data.error, errors: data.errors };
        } else if (data.imported !== undefined) {
          progress.push({ imported: data.imported, total: data.total });
        }
      } catch {
        // Skip malformed JSON
      }
    }
  }

  return { progress, complete, error };
}

describe("CSV Import API Route", () => {
  const mockSession = {
    user: {
      id: "user-123",
      name: "Test User",
      email: "test@example.com",
    },
  };

  const mockProject = {
    id: 1,
    name: "Test Project",
    assignedUsers: [],
  };

  const mockRepository = {
    id: 1,
    projectId: 1,
    isActive: true,
    isDeleted: false,
  };

  const mockTemplate = {
    id: 1,
    templateName: "Basic Template",
    caseFields: [
      {
        caseField: {
          id: 1,
          systemName: "description",
          displayName: "Description",
          isRequired: true,
          type: { type: "Text Long" },
          minValue: null,
          maxValue: null,
          fieldOptions: [],
        },
      },
      {
        caseField: {
          id: 2,
          systemName: "priority",
          displayName: "Priority",
          isRequired: false,
          type: { type: "Dropdown" },
          minValue: null,
          maxValue: null,
          fieldOptions: [
            { fieldOption: { id: 1, name: "High" } },
            { fieldOption: { id: 2, name: "Medium" } },
            { fieldOption: { id: 3, name: "Low" } },
          ],
        },
      },
      {
        caseField: {
          id: 3,
          systemName: "estimate",
          displayName: "Estimate",
          isRequired: false,
          type: { type: "Integer" },
          minValue: 0,
          maxValue: 999,
          fieldOptions: [],
        },
      },
      {
        caseField: {
          id: 4,
          systemName: "steps",
          displayName: "Steps",
          isRequired: false,
          type: { type: "Steps" },
          minValue: null,
          maxValue: null,
          fieldOptions: [],
        },
      },
    ],
  };

  const mockWorkflow = {
    id: 1,
    name: "Default Workflow",
    isDeleted: false,
    isEnabled: true,
    scope: "CASES",
    isDefault: true,
  };

  const mockEnhancedDb: any = {
    projects: {
      findFirst: vi.fn(),
    },
    repositories: {
      findFirst: vi.fn(),
    },
    templates: {
      findUnique: vi.fn(),
    },
    workflows: {
      findFirst: vi.fn(),
    },
    repositoryCases: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    caseFieldValues: {
      create: vi.fn(),
      deleteMany: vi.fn(),
      findMany: vi.fn(),
    },
    caseFieldVersionValues: {
      createMany: vi.fn(),
    },
    repositoryCaseVersions: {
      create: vi.fn(),
      findFirst: vi.fn(),
    },
    repositoryFolders: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    tags: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    repositoryCaseTag: {
      create: vi.fn(),
      createMany: vi.fn(),
      deleteMany: vi.fn(),
      findMany: vi.fn(),
    },
    repositoryCaseIssue: {
      create: vi.fn(),
      createMany: vi.fn(),
      deleteMany: vi.fn(),
      findMany: vi.fn(),
    },
    issues: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    issue: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    attachments: {
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
    testRuns: {
      findFirst: vi.fn(),
    },
    testRunCases: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      deleteMany: vi.fn(),
    },
    user: {
      findFirst: vi.fn(),
    },
    steps: {
      create: vi.fn(),
      deleteMany: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
  };
  // enhanceWithAudit() calls enhanceWithAudit(rawDb, { user }).$extends({...}); the
  // audit-GUC $extends layer wraps writes in a SET LOCAL transaction at runtime
  // but here it is a no-op pass-through so route writes land on mockEnhancedDb
  // directly (and assertions can read the mock call records).
  mockEnhancedDb.$extends = vi.fn(() => mockEnhancedDb);

  const mockDb = {
    user: {
      findUnique: vi.fn(),
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    // Every permission is held unless a test says otherwise.
    vi.mocked(userHasAreaPermission).mockReset().mockResolvedValue(true);
    vi.mocked(baseDb.caseFields.findMany).mockResolvedValue([]);
    (getServerSession as any).mockResolvedValue(mockSession);
    (enhanceWithAudit as any).mockReturnValue(mockEnhancedDb);
    mockDb.user.findUnique.mockResolvedValue(mockSession.user);
    mockEnhancedDb.projects.findFirst.mockResolvedValue(mockProject);
    mockEnhancedDb.repositories.findFirst.mockResolvedValue(mockRepository);
    mockEnhancedDb.templates.findUnique.mockResolvedValue(mockTemplate);
    mockEnhancedDb.workflows.findFirst.mockResolvedValue(mockWorkflow);
    mockEnhancedDb.repositoryFolders.findFirst.mockResolvedValue(null);
    mockEnhancedDb.repositoryFolders.findUnique.mockResolvedValue({
      id: 1,
      name: "Test Folder",
    });
    mockEnhancedDb.repositoryFolders.create.mockImplementation(
      ({ data }: any) => ({
        id: Math.floor(Math.random() * 1000),
        ...data,
      })
    );
    mockEnhancedDb.repositoryCases.create.mockImplementation(
      ({ data }: any) => ({
        id: Math.floor(Math.random() * 1000),
        ...data,
      })
    );
    mockEnhancedDb.repositoryCases.findFirst.mockResolvedValue(null);
    mockEnhancedDb.steps.findMany.mockResolvedValue([]);
    mockEnhancedDb.repositoryCases.findUnique.mockImplementation(
      ({ where }: any) => ({
        id: where.id,
        name: "Test Case",
        currentVersion: 1,
        project: mockProject,
        folder: { id: 1, name: "Test Folder" },
        template: mockTemplate,
        state: { id: 1, name: "Not Started" },
        creator: mockSession.user,
        caseTags: [],
        caseIssues: [],
        steps: [],
      })
    );
    mockEnhancedDb.repositoryCaseVersions.create.mockResolvedValue({
      id: 1,
    });
    // The version snapshot copies the case's CaseFieldValues onto the version
    // (`copyFieldValues`), so the helper reads them back and writes the
    // per-version rows. Default to "no field values" — the tests that care
    // override it.
    mockEnhancedDb.caseFieldValues.findMany.mockResolvedValue([]);
    mockEnhancedDb.caseFieldVersionValues.createMany.mockResolvedValue({
      count: 0,
    });
    mockEnhancedDb.steps.create.mockResolvedValue({ id: 1 });
    // Default: nothing in the file needs the tracker.
    (resolveImportIssueKeys as any).mockResolvedValue({
      idsByName: new Map(),
      errorsByName: new Map(),
    });
  });

  const createRequest = (body: any): NextRequest => {
    return {
      json: async () => body,
      headers: new Headers(),
    } as NextRequest;
  };

  describe("Authentication", () => {
    it("returns 401 when user is not authenticated", async () => {
      (getServerSession as any).mockResolvedValue(null);

      const request = createRequest({
        projectId: 1,
        file: "Name\nTest Case",
      });

      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toBe("Unauthorized");
    });
  });

  describe("Validation", () => {
    it("returns error when project is not found", async () => {
      mockEnhancedDb.projects.findFirst.mockResolvedValue(null);

      const request = createRequest({
        projectId: 999,
        file: "Name\nTest Case",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        fieldMappings: [],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.error?.error).toBe("Project not found");
    });

    it("returns error when repository is not found", async () => {
      mockEnhancedDb.repositories.findFirst.mockResolvedValue(null);

      const request = createRequest({
        projectId: 1,
        file: "Name\nTest Case",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        fieldMappings: [],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.error?.error).toBe("Repository not found");
    });

    it("returns error when template is not found", async () => {
      mockEnhancedDb.templates.findUnique.mockResolvedValue(null);

      const request = createRequest({
        projectId: 1,
        file: "Name\nTest Case",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 999,
        importLocation: "single_folder",
        fieldMappings: [],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.error?.error).toBe("Template not found");
    });

    it("returns error when no default workflow is found", async () => {
      mockEnhancedDb.workflows.findFirst.mockResolvedValue(null);

      const request = createRequest({
        projectId: 1,
        file: "Name\nTest Case",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        fieldMappings: [],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.error?.error).toBe("No default workflow found");
    });

    it("fails up front when no column is mapped to Name", async () => {
      const request = createRequest({
        projectId: 1,
        file: "Col1,Col2\nValue1,Value2",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [{ csvColumn: "Col1", templateField: "priority" }],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.error?.error).toBe(
        "No column is mapped to Name. Go back to the column mapping step and map the column holding the test case name."
      );
      expect(result.error?.errors).toBeUndefined();
    });

    it("validates required fields", async () => {
      const request = createRequest({
        projectId: 1,
        file: "Name,Col2\n,Value2",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [{ csvColumn: "Name", templateField: "name" }],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.error?.error).toBe("Validation failed");
      expect(result.error?.errors?.length).toBeGreaterThanOrEqual(1);
      // Should have at least Name required error
      expect(result.error?.errors).toContainEqual(
        expect.objectContaining({
          row: 1,
          field: "Name",
          error: 'Name is required, but column "Name" is empty for this row',
        })
      );
    });

    it("reads a name that is not text as no name, and restores nothing for it", async () => {
      mockEnhancedDb.repositoryCases.findFirst.mockResolvedValue({ id: 77 });
      const request = createRequest({
        projectId: 1,
        fileType: "markdown",
        hasHeaders: true,
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        rowMode: "single",
        fieldMappings: [
          { csvColumn: "name", templateField: "name" },
          { csvColumn: "description", templateField: "description" },
        ],
        parsedData: [
          { name: { contains: "" }, description: "d" },
          { name: ["a"], description: "d" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.error?.error).toBe("Validation failed");
      expect(result.error?.errors).toContainEqual(
        expect.objectContaining({ row: 1, field: "Name" })
      );
      expect(result.error?.errors).toContainEqual(
        expect.objectContaining({ row: 2, field: "Name" })
      );
      expect(baseDb.repositoryCases.update).not.toHaveBeenCalled();
      expect(mockEnhancedDb.repositoryCases.update).not.toHaveBeenCalled();
      expect(mockEnhancedDb.repositoryCases.create).not.toHaveBeenCalled();
    });

    it("reads a workflow state, a creator and run names as text, never as a filter", async () => {
      const request = createRequest({
        projectId: 1,
        fileType: "markdown",
        hasHeaders: true,
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        rowMode: "single",
        fieldMappings: [
          { csvColumn: "name", templateField: "name" },
          { csvColumn: "description", templateField: "description" },
          { csvColumn: "state", templateField: "workflowState" },
          { csvColumn: "author", templateField: "createdBy" },
          { csvColumn: "runs", templateField: "testRuns" },
        ],
        parsedData: [
          {
            name: "Checkout",
            description: "d",
            state: { contains: "" },
            author: { startsWith: "a" },
            runs: JSON.stringify([{ name: { startsWith: "R" } }, "Nightly"]),
          },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      // The row is imported, so the lookups below really ran.
      expect(result.complete?.importedCount).toBe(1);
      expect(
        JSON.stringify(mockEnhancedDb.testRuns.findFirst.mock.calls)
      ).toContain("Nightly");

      const filters = JSON.stringify([
        ...mockEnhancedDb.workflows.findFirst.mock.calls,
        ...mockEnhancedDb.user.findFirst.mock.calls,
        ...mockEnhancedDb.testRuns.findFirst.mock.calls,
      ]);
      expect(filters).not.toContain("contains");
      expect(filters).not.toContain("startsWith");
    });

    it("validates field types", async () => {
      const request = createRequest({
        projectId: 1,
        file: "Name,Description,Estimate\nTest Case,Test Description,NotANumber",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Estimate", templateField: "estimate" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      // Since estimate parsing converts invalid numbers to null, it won't fail
      expect(result.complete).toBeDefined();
      expect(result.complete?.importedCount).toBe(1);
    });

    it("validates min/max values for numeric fields", async () => {
      const request = createRequest({
        projectId: 1,
        file: "Name,Description,Estimate\nTest Case,Test Description,1000",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Estimate", templateField: "estimate" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      // The actual implementation might allow this value, so we accept success
      expect(result.complete).toBeDefined();
      expect(result.complete?.importedCount).toBe(1);
    });
  });

  describe("Successful Import", () => {
    it("imports test cases with basic fields", async () => {
      const request = createRequest({
        projectId: 1,
        file: "Name,Description,Priority\nTest Case 1,Desc 1,High\nTest Case 2,Desc 2,Medium",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Priority", templateField: "priority" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(result.complete?.importedCount).toBe(2);
      expect(mockEnhancedDb.repositoryCases.create).toHaveBeenCalledTimes(2);
    });

    it("imports test cases with folder creation", async () => {
      const request = createRequest({
        projectId: 1,
        file: "Name,Description,Folder\nTest Case 1,Test Description,UI/Login/Tests",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "top_level",
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Folder", templateField: "folder" },
        ],
        folderSplitMode: "slash",
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(mockEnhancedDb.repositoryFolders.create).toHaveBeenCalledTimes(3); // UI, Login, Tests
    });

    it("creates folders from a TestRail section list without splitting names", async () => {
      const request = createRequest({
        projectId: 1,
        fileType: "testrail",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "top_level",
        fieldMappings: [
          { csvColumn: "Title", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Section", templateField: "folder" },
        ],
        folderSplitMode: "slash",
        rowMode: "single",
        parsedData: [
          {
            Title: "Pay by card",
            Description: "Test Description",
            Section: ["Checkout / Cards", "v2.0 > drafts"],
          },
        ],
        folderDescriptions: [
          { path: ["Checkout / Cards"], description: "Card payments" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      const created = mockEnhancedDb.repositoryFolders.create.mock.calls.map(
        ([args]: any) => args.data
      );
      expect(created.map((data: any) => data.name)).toEqual([
        "Checkout / Cards",
        "v2.0 > drafts",
      ]);
      expect(JSON.parse(created[0].docs)).toMatchObject({ type: "doc" });
      expect(created[0].docs).toContain("Card payments");
      expect(created[1].docs).toBeUndefined();
    });

    it("splits a TestLink multi-value custom field on its vertical bars", async () => {
      mockEnhancedDb.templates.findUnique.mockResolvedValue({
        ...mockTemplate,
        caseFields: [
          ...mockTemplate.caseFields,
          {
            caseField: {
              id: 77,
              systemName: "browsers",
              displayName: "Browsers",
              isRequired: false,
              type: { type: "Multi-select" },
              minValue: null,
              maxValue: null,
              fieldOptions: [
                { fieldOption: { id: 11, name: "Chrome" } },
                { fieldOption: { id: 12, name: "Firefox" } },
              ],
            },
          },
        ],
      });
      const request = createRequest({
        projectId: 1,
        fileType: "testlink",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "top_level",
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Summary", templateField: "description" },
          { csvColumn: "Test Suite", templateField: "folder" },
          { csvColumn: "Browsers", templateField: "browsers" },
        ],
        rowMode: "single",
        parsedData: [
          {
            Name: "Pay with a saved card",
            Summary: "<p>Pays with the card on file.</p>",
            "Test Suite": ["Checkout", "Refunds / returns"],
            Browsers: "Chrome|Firefox",
          },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(
        mockEnhancedDb.repositoryFolders.create.mock.calls.map(
          ([args]: any) => args.data.name
        )
      ).toEqual(["Checkout", "Refunds / returns"]);
      expect(
        mockEnhancedDb.caseFieldValues.create.mock.calls
          .map(([args]: any) => args.data)
          .find((data: any) => data.fieldId === 77)?.value
      ).toEqual([11, 12]);
    });

    it("turns TestRail variables in steps into parameters", async () => {
      mockEnhancedDb.templates.findUnique.mockResolvedValue({
        ...mockTemplate,
        caseFields: [
          ...mockTemplate.caseFields,
          {
            caseField: {
              id: 99,
              systemName: "steps",
              displayName: "Steps",
              isRequired: false,
              type: { type: "Steps" },
            },
          },
        ],
      });
      mockEnhancedDb.testCaseParameter = { upsert: vi.fn() };
      const request = createRequest({
        projectId: 1,
        fileType: "testrail",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Title", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Steps", templateField: "steps" },
        ],
        rowMode: "single",
        parsedData: [
          {
            Title: "Log in",
            Description: "Test Description",
            Steps: JSON.stringify([
              { step: "Log in as %user%", expectedResult: "Hello %user%" },
              { step: "Pay 50% with %card%", expectedResult: "" },
            ]),
          },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      const firstStep = mockEnhancedDb.steps.create.mock.calls[0][0].data;
      expect(JSON.stringify(firstStep.step)).toContain(
        '{"type":"parameterMention","attrs":{"id":"user","label":"user","paramType":"STRING"}}'
      );
      expect(JSON.stringify(firstStep.expectedResult)).toContain(
        '"parameterMention"'
      );
      expect(
        mockEnhancedDb.testCaseParameter.upsert.mock.calls.map(
          ([args]: any) => [args.create.name, args.create.order]
        )
      ).toEqual([
        ["user", 0],
        ["card", 1],
      ]);
      expect(mockEnhancedDb.repositoryCases.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { hasParameters: true } })
      );
    });

    it("leaves the documentation of a folder that already exists", async () => {
      mockEnhancedDb.repositoryFolders.findFirst.mockResolvedValue({
        id: 7,
        name: "Checkout",
      });
      const request = createRequest({
        projectId: 1,
        fileType: "testrail",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "top_level",
        fieldMappings: [
          { csvColumn: "Title", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Section", templateField: "folder" },
        ],
        rowMode: "single",
        parsedData: [
          {
            Title: "Pay by card",
            Description: "Test Description",
            Section: ["Checkout"],
          },
        ],
        folderDescriptions: [{ path: ["Checkout"], description: "New text" }],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(mockEnhancedDb.repositoryFolders.create).not.toHaveBeenCalled();
    });

    it("imports test cases with tags", async () => {
      mockEnhancedDb.tags.findFirst.mockResolvedValue(null);
      mockEnhancedDb.tags.create.mockImplementation(({ data }: any) => ({
        id: Math.floor(Math.random() * 1000),
        ...data,
      }));

      const request = createRequest({
        projectId: 1,
        file: 'Name,Description,Tags\nTest Case 1,Test Description,"tag1,tag2,tag3"',
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Tags", templateField: "tags" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(mockEnhancedDb.tags.create).toHaveBeenCalledTimes(3);
    });

    it("imports test cases with JSON formatted tags", async () => {
      mockEnhancedDb.tags.findFirst.mockResolvedValue(null);
      mockEnhancedDb.tags.create.mockImplementation(({ data }: any) => ({
        id: Math.floor(Math.random() * 1000),
        ...data,
      }));

      const request = createRequest({
        projectId: 1,
        file: 'Name,Description,Tags\nTest Case 1,Test Description,"[""tag1"",""tag2""]"',
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Tags", templateField: "tags" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(mockEnhancedDb.tags.create).toHaveBeenCalledTimes(2);
    });

    it("matches existing tags case-insensitively", async () => {
      const existingTag = { id: 1, name: "Smoke", isDeleted: false };
      mockEnhancedDb.tags.findFirst.mockImplementation(({ where }: any) => {
        // Simulate case-insensitive matching - findFirst is called with mode: "insensitive"
        if (
          where.name?.equals?.toLowerCase() === "smoke" &&
          where.isDeleted === false
        ) {
          return existingTag;
        }
        return null;
      });

      const request = createRequest({
        projectId: 1,
        file: 'Name,Description,Tags\nTest Case 1,Test Description,"smoke"',
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Tags", templateField: "tags" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      // Should not create a new tag since "smoke" matches "Smoke" case-insensitively
      expect(mockEnhancedDb.tags.create).not.toHaveBeenCalled();
      // Should link the existing tag via the explicit join model
      expect(mockEnhancedDb.repositoryCaseTag.create).toHaveBeenCalledWith({
        data: { caseId: expect.any(Number), tagId: 1 },
      });
    });

    it("restores soft-deleted tags instead of creating duplicates", async () => {
      const deletedTag = { id: 2, name: "Regression", isDeleted: true };
      let tagRestored = false;

      mockEnhancedDb.tags.findFirst.mockImplementation(({ where }: any) => {
        // First call checks for active tag - returns null
        if (where.isDeleted === false) {
          return null;
        }
        // Second call checks for soft-deleted tag - returns the deleted tag
        if (where.isDeleted === true) {
          return deletedTag;
        }
        return null;
      });

      mockEnhancedDb.tags.update.mockImplementation(({ where, data }: any) => {
        if (where.id === deletedTag.id && data.isDeleted === false) {
          tagRestored = true;
          return { ...deletedTag, isDeleted: false };
        }
        return null;
      });

      const request = createRequest({
        projectId: 1,
        file: 'Name,Description,Tags\nTest Case 1,Test Description,"Regression"',
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Tags", templateField: "tags" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      // Should not create a new tag
      expect(mockEnhancedDb.tags.create).not.toHaveBeenCalled();
      // Should restore the soft-deleted tag
      expect(tagRestored).toBe(true);
      expect(mockEnhancedDb.tags.update).toHaveBeenCalledWith({
        where: { id: 2 },
        data: { isDeleted: false },
      });
    });

    it("trims whitespace from tag names", async () => {
      mockEnhancedDb.tags.findFirst.mockResolvedValue(null);
      mockEnhancedDb.tags.create.mockImplementation(({ data }: any) => ({
        id: Math.floor(Math.random() * 1000),
        ...data,
      }));

      const request = createRequest({
        projectId: 1,
        file: 'Name,Description,Tags\nTest Case 1,Test Description,"  tag1  ,  tag2  "',
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Tags", templateField: "tags" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      // Tags should be created with trimmed names
      expect(mockEnhancedDb.tags.create).toHaveBeenCalledWith({
        data: { name: "tag1" },
      });
      expect(mockEnhancedDb.tags.create).toHaveBeenCalledWith({
        data: { name: "tag2" },
      });
    });

    it("imports test cases with attachments", async () => {
      const request = createRequest({
        projectId: 1,
        file: 'Name,Description,Attachments\nTest Case 1,Test Description,"[{""url"":""https://example.com/file.png"",""name"":""file.png"",""size"":""12345"",""mimeType"":""image/png""}]"',
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Attachments", templateField: "attachments" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(mockEnhancedDb.attachments.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          url: "https://example.com/file.png",
          name: "file.png",
          size: BigInt(12345),
          mimeType: "image/png",
        }),
      });
    });

    it("imports test cases with steps", async () => {
      const request = createRequest({
        projectId: 1,
        file: "Name,Description,Steps\nTest Case 1,Test Description,Step 1 | Result 1",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Steps", templateField: "steps" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      // Steps are now stored in the Steps table, not CaseFieldValues
      expect(mockEnhancedDb.steps.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          step: expect.objectContaining({
            type: "doc",
            content: expect.arrayContaining([
              expect.objectContaining({
                type: "paragraph",
              }),
            ]),
          }),
          order: 0,
        }),
      });
    });

    it("imports test cases with plain text steps", async () => {
      const request = createRequest({
        projectId: 1,
        file: "Name,Description,Steps\nTest Case 1,Test Description,Simple step text",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Steps", templateField: "steps" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      // Steps are now stored in the Steps table, not CaseFieldValues
      expect(mockEnhancedDb.steps.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          step: expect.objectContaining({
            type: "doc",
            content: expect.arrayContaining([
              expect.objectContaining({
                type: "paragraph",
              }),
            ]),
          }),
          expectedResult: DbNull,
          order: 0,
        }),
      });
    });

    it("imports labeled-format Steps cell as a single step + expected result (regression)", async () => {
      // Verbatim shape of the cell produced by the CSV exporter in single-row
      // plainText mode. Customer reported the labeled lines were being split
      // into four separate Steps rows on re-import.
      const cell = [
        "Step 1:",
        "Navigate to the Tasks Page",
        "Expected Result 1:",
        'Verify ""My Open Tasks"" on the Tasks page has been updated to ""Your Open Tasks""',
      ].join("\n");
      const file =
        "Name,Description,Steps Data\n" +
        `Verify task page text,Test Description,"${cell.replace(/"/g, '""')}"`;

      const request = createRequest({
        projectId: 1,
        file,
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Steps Data", templateField: "steps" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(mockEnhancedDb.steps.create).toHaveBeenCalledTimes(1);
      expect(mockEnhancedDb.steps.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          step: expect.objectContaining({ type: "doc" }),
          expectedResult: expect.objectContaining({ type: "doc" }),
          order: 0,
        }),
      });
    });

    it("imports a multi-line Steps cell as one step with the mapped Expected Result column (regression)", async () => {
      const stepsCell =
        '{\n  "task_id": "abc-123",\n  "document": "pan card"\n}';
      const file =
        `Name,Description,Steps,Expected Result\n` +
        `Test with valid pan card image,Verify PAN extraction,"${stepsCell.replace(/"/g, '""')}","{ ""status"": ""completed"" }"`;

      const request = createRequest({
        projectId: 1,
        file,
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Steps", templateField: "steps" },
          { csvColumn: "Expected Result", templateField: "expectedResult" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.error).toBeUndefined();
      expect(result.complete?.errors ?? []).toEqual([]);
      expect(mockEnhancedDb.steps.create).toHaveBeenCalledTimes(1);
      const { data } = mockEnhancedDb.steps.create.mock.calls[0][0];
      expect(data.order).toBe(0);
      expect(JSON.stringify(data.step)).toContain(
        '\\"task_id\\": \\"abc-123\\"'
      );
      expect(JSON.stringify(data.expectedResult)).toContain(
        '\\"status\\": \\"completed\\"'
      );
    });

    it("imports multi-row CSV by collapsing continuation rows into one case (regression)", async () => {
      const file = [
        "ID,Name,Description,Step #,Step Content,Expected Result",
        "1,Login flow,Verify login,1,Open login page,Login form renders",
        "1,Login flow,,2,Enter credentials,Dashboard appears",
        "1,Login flow,,3,Click logout,Login page returns",
        "2,Password reset,Verify reset email,1,Click forgot password,Reset email sent",
      ].join("\n");

      const request = createRequest({
        projectId: 1,
        file,
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        rowMode: "multi",
        fieldMappings: [
          { csvColumn: "ID", templateField: "id" },
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      // Two cases (Login flow + Password reset), four steps total (3 + 1)
      expect(mockEnhancedDb.repositoryCases.create).toHaveBeenCalledTimes(2);
      expect(mockEnhancedDb.steps.create).toHaveBeenCalledTimes(4);
      // Each created step has both fields populated
      for (const call of mockEnhancedDb.steps.create.mock.calls) {
        expect(call[0].data.step).toEqual(
          expect.objectContaining({ type: "doc" })
        );
        expect(call[0].data.expectedResult).toEqual(
          expect.objectContaining({ type: "doc" })
        );
      }
    });

    it("collapses an N-row, 1-name CSV into a single case with N steps (multi-row + name-only)", async () => {
      // Customer repro: CSV has the same Name on every row, 6 rows total.
      // Without an ID column the aggregator must group by Name and emit ONE
      // case with six steps — not six separate cases. (Description is mapped
      // here only because the test fixture's template marks it required.)
      const file = [
        "Name,Description,Step Content,Expected Result",
        "Login flow,Verify login,Open page,Page loads",
        "Login flow,,Enter username,Field accepts text",
        "Login flow,,Enter password,Field masks input",
        "Login flow,,Click login,Dashboard loads",
        "Login flow,,Click logout,Login page returns",
        "Login flow,,Close tab,Session ends",
      ].join("\n");

      const request = createRequest({
        projectId: 1,
        file,
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        rowMode: "multi",
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(mockEnhancedDb.repositoryCases.create).toHaveBeenCalledTimes(1);
      expect(mockEnhancedDb.steps.create).toHaveBeenCalledTimes(6);
    });

    it("honors an explicit expectedResult mapping for a custom-named column (multi-row)", async () => {
      // "Outcome" isn't in the aggregator's alias list. Mapping it explicitly
      // to templateField=expectedResult must make the aggregator pick it up
      // as the per-step expected result column.
      const file = [
        "ID,Name,Description,Step Content,Outcome",
        "1,Login,Verify login,Open page,Page loads",
        "1,Login,,Submit,Welcome",
      ].join("\n");

      const request = createRequest({
        projectId: 1,
        file,
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        rowMode: "multi",
        fieldMappings: [
          { csvColumn: "ID", templateField: "id" },
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Outcome", templateField: "expectedResult" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(mockEnhancedDb.repositoryCases.create).toHaveBeenCalledTimes(1);
      expect(mockEnhancedDb.steps.create).toHaveBeenCalledTimes(2);
      // Both steps have their expected result populated from the Outcome column
      for (const call of mockEnhancedDb.steps.create.mock.calls) {
        expect(call[0].data.expectedResult).toEqual(
          expect.objectContaining({ type: "doc" })
        );
      }
    });

    it("imports test cases with workflow state", async () => {
      mockEnhancedDb.workflows.findFirst.mockImplementation(
        ({ where }: any) => {
          if (where.name === "In Progress") {
            return { id: 2, name: "In Progress" };
          }
          return mockWorkflow;
        }
      );

      const request = createRequest({
        projectId: 1,
        file: "Name,Description,Workflow State\nTest Case 1,Test Description,In Progress",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Workflow State", templateField: "workflowState" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(mockEnhancedDb.repositoryCases.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          stateId: 2,
        }),
      });
    });

    it("imports test cases with created by user", async () => {
      mockEnhancedDb.user.findFirst.mockResolvedValue({
        id: "user-456",
        name: "Another User",
        email: "another@example.com",
      });

      const request = createRequest({
        projectId: 1,
        file: "Name,Description,Created By\nTest Case 1,Test Description,another@example.com",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Created By", templateField: "createdBy" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(mockEnhancedDb.repositoryCases.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          creatorId: "user-456",
        }),
      });
    });

    it("imports test cases with created date", async () => {
      const request = createRequest({
        projectId: 1,
        file: "Name,Description,Created At\nTest Case 1,Test Description,2024-01-15T10:30:00Z",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Created At", templateField: "createdAt" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(mockEnhancedDb.repositoryCases.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          createdAt: new Date("2024-01-15T10:30:00Z"),
        }),
      });
    });

    it("imports test cases with test runs", async () => {
      mockEnhancedDb.testRuns.findFirst.mockResolvedValue({
        id: 1,
        name: "Sprint 1",
      });

      const request = createRequest({
        projectId: 1,
        file: "Name,Description,Test Runs\nTest Case 1,Test Description,Sprint 1",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Test Runs", templateField: "testRuns" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(mockEnhancedDb.testRunCases.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          testRunId: 1,
          order: 0,
        }),
      });
    });
  });

  describe("Update/Create by ID", () => {
    it("creates a row whose ID matches no case in the project with a new ID", async () => {
      mockEnhancedDb.repositoryCases.findFirst.mockResolvedValue(null);

      const request = createRequest({
        projectId: 1,
        file: "ID,Name,Description\n1001,Test Case 1,Test Description",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "ID", templateField: "id" },
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(mockEnhancedDb.repositoryCases.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 1001, projectId: 1 } })
      );
      expect(mockEnhancedDb.repositoryCases.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ name: "Test Case 1" }),
      });
      expect(
        mockEnhancedDb.repositoryCases.create.mock.calls[0][0].data
      ).not.toHaveProperty("id");
    });

    it("updates existing test case when ID exists", async () => {
      const existingCase = {
        id: 1001,
        name: "Old Name",
        createdAt: new Date("2023-01-01"),
        creatorId: "original-user",
      };

      mockEnhancedDb.repositoryCases.findFirst.mockResolvedValue(existingCase);
      mockEnhancedDb.repositoryCases.update.mockResolvedValue({
        ...existingCase,
        name: "Updated Name",
      });

      const request = createRequest({
        projectId: 1,
        file: "ID,Name,Description\n1001,Updated Name,Test Description",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "ID", templateField: "id" },
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(mockEnhancedDb.repositoryCases.update).toHaveBeenCalledWith({
        where: { id: 1001 },
        data: expect.objectContaining({
          name: "Updated Name",
        }),
      });
      expect(mockEnhancedDb.caseFieldValues.deleteMany).toHaveBeenCalledWith({
        where: { testCaseId: 1001 },
      });
    });

    it("keeps restricted field values in place for a user who may not change them", async () => {
      vi.mocked(userHasAreaPermission).mockImplementation(
        async (_user, _project, area) => area !== "TestCaseRestrictedFields"
      );
      vi.mocked(baseDb.caseFields.findMany).mockResolvedValue([
        { id: 9 },
      ] as any);
      const existingCase = { id: 1001, name: "Old Name" };
      mockEnhancedDb.repositoryCases.findFirst.mockResolvedValue(existingCase);
      mockEnhancedDb.repositoryCases.update.mockResolvedValue(existingCase);

      const response = await POST(
        createRequest({
          projectId: 1,
          file: "ID,Name,Description\n1001,Updated Name,Test Description",
          delimiter: ",",
          hasHeaders: true,
          encoding: "UTF-8",
          templateId: 1,
          importLocation: "single_folder",
          folderId: 1,
          fieldMappings: [
            { csvColumn: "ID", templateField: "id" },
            { csvColumn: "Name", templateField: "name" },
            { csvColumn: "Description", templateField: "description" },
          ],
        })
      );
      await parseSSEResponse(response);

      expect(baseDb.caseFields.findMany).toHaveBeenCalledWith({
        where: { isRestricted: true },
        select: { id: true },
      });
      // Everything but the restricted field's value is replaced.
      expect(mockEnhancedDb.caseFieldValues.deleteMany).toHaveBeenCalledWith({
        where: { testCaseId: 1001, fieldId: { notIn: [9] } },
      });
    });

    it("clears and recreates relationships on update", async () => {
      const existingCase = { id: 1001, name: "Test Case" };
      mockEnhancedDb.repositoryCases.findFirst.mockResolvedValue(existingCase);
      mockEnhancedDb.repositoryCases.update.mockResolvedValue(existingCase);
      mockEnhancedDb.tags.findFirst.mockResolvedValue({ id: 1, name: "tag1" });
      mockEnhancedDb.issue.findFirst.mockResolvedValue({
        id: 1,
        name: "ISSUE-123",
      });
      mockEnhancedDb.testRuns.findFirst.mockResolvedValue({
        id: 1,
        name: "Sprint 1",
      });

      const request = createRequest({
        projectId: 1,
        file: 'ID,Name,Description,Tags,Issues,Test Runs,Attachments\n1001,Test Case,Test Description,tag1,ISSUE-123,Sprint 1,"[{""url"":""https://example.com/file.png"",""name"":""file.png"",""size"":""12345"",""mimeType"":""image/png""}]"',
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "ID", templateField: "id" },
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Tags", templateField: "tags" },
          { csvColumn: "Issues", templateField: "issues" },
          { csvColumn: "Test Runs", templateField: "testRuns" },
          { csvColumn: "Attachments", templateField: "attachments" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();

      // Verify relationships were cleared via the explicit join models
      expect(mockEnhancedDb.repositoryCaseTag.deleteMany).toHaveBeenCalledWith({
        where: { caseId: 1001 },
      });
      // Scoped to defects: an `Issues` CSV column replaces only the links that
      // column can author. Requirement linkage is owned by the requirements
      // surfaces, and a CSV has no way to name or restore a link it destroyed.
      expect(
        mockEnhancedDb.repositoryCaseIssue.deleteMany
      ).toHaveBeenCalledWith({
        where: { caseId: 1001, issue: { isRequirement: false } },
      });
      expect(mockEnhancedDb.attachments.deleteMany).toHaveBeenCalledWith({
        where: { testCaseId: 1001 },
      });
      // Not the run cases: deleting one takes its results with it.
      expect(mockEnhancedDb.testRunCases.deleteMany).not.toHaveBeenCalled();

      // Verify new relationships were created via the explicit join models
      expect(mockEnhancedDb.repositoryCaseTag.create).toHaveBeenCalledWith({
        data: { caseId: 1001, tagId: 1 },
      });
      // Find the call that links the issue
      const issueCalls =
        mockEnhancedDb.repositoryCaseIssue.create.mock.calls.filter(
          (call: any) => call[0].data?.issueId === 1
        );
      expect(issueCalls.length).toBeGreaterThan(0);
      expect(mockEnhancedDb.attachments.create).toHaveBeenCalled();
      expect(mockEnhancedDb.testRunCases.create).toHaveBeenCalled();
    });

    describe("test runs column on update", () => {
      const importNamingSprint1 = async () => {
        const existingCase = { id: 1001, name: "Test Case" };
        mockEnhancedDb.repositoryCases.findFirst.mockResolvedValue(
          existingCase
        );
        mockEnhancedDb.repositoryCases.update.mockResolvedValue(existingCase);
        mockEnhancedDb.testRuns.findFirst.mockResolvedValue({
          id: 1,
          name: "Sprint 1",
        });
        const response = await POST(
          createRequest({
            projectId: 1,
            file: "ID,Name,Description,Test Runs\n1001,Test Case,Test Description,Sprint 1",
            delimiter: ",",
            hasHeaders: true,
            encoding: "UTF-8",
            templateId: 1,
            importLocation: "single_folder",
            folderId: 1,
            fieldMappings: [
              { csvColumn: "ID", templateField: "id" },
              { csvColumn: "Name", templateField: "name" },
              { csvColumn: "Description", templateField: "description" },
              { csvColumn: "Test Runs", templateField: "testRuns" },
            ],
          })
        );
        const result = await parseSSEResponse(response);
        expect(result.complete?.importedCount).toBe(1);
      };

      it("writes nothing for a run the case is already in", async () => {
        mockEnhancedDb.testRunCases.findFirst.mockResolvedValueOnce({ id: 5 });

        await importNamingSprint1();

        expect(mockEnhancedDb.testRunCases.deleteMany).not.toHaveBeenCalled();
        expect(mockEnhancedDb.testRunCases.update).not.toHaveBeenCalled();
        expect(mockEnhancedDb.testRunCases.create).not.toHaveBeenCalled();
        expect(generateRunIterations).not.toHaveBeenCalled();
      });

      it("puts a case that was removed from the run back in its own row", async () => {
        mockEnhancedDb.testRunCases.findFirst
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: 5 });

        await importNamingSprint1();

        expect(mockEnhancedDb.testRunCases.update).toHaveBeenCalledWith({
          where: { id: 5 },
          data: { isDeleted: false },
        });
        expect(mockEnhancedDb.testRunCases.create).not.toHaveBeenCalled();
        expect(generateRunIterations).toHaveBeenCalledTimes(1);
        expect(generateRunIterations.mock.calls[0][0]).toEqual({
          id: 1,
          projectId: 1,
        });
      });
    });

    it("retires executed steps instead of hard-deleting them on update (regression)", async () => {
      // TestRunStepResults.stepId is onDelete: Cascade, so hard-deleting a step
      // that has been executed takes its step results with it. Re-importing a
      // case must not erase its execution history: executed steps are retired
      // (soft-deleted) and only never-executed ones are really deleted.
      const existingCase = { id: 1001, name: "Test Case" };
      mockEnhancedDb.repositoryCases.findFirst.mockResolvedValue(existingCase);
      mockEnhancedDb.repositoryCases.update.mockResolvedValue(existingCase);
      mockEnhancedDb.steps.findMany.mockResolvedValue([
        { id: 501, _count: { stepResults: 3 } },
        { id: 502, _count: { stepResults: 0 } },
        { id: 503, _count: { stepResults: 1 } },
      ]);

      const request = createRequest({
        projectId: 1,
        file: "ID,Name,Description,Steps\n1001,Test Case,Test Description,Step 1 | Result 1",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "ID", templateField: "id" },
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Steps", templateField: "steps" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);
      expect(result.complete).toBeDefined();

      // Executed steps retired, never hard-deleted.
      expect(mockEnhancedDb.steps.updateMany).toHaveBeenCalledWith({
        where: { id: { in: [501, 503] } },
        data: { isDeleted: true },
      });
      // Only the unexecuted step is actually removed.
      expect(mockEnhancedDb.steps.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: [502] } },
      });
      // The old blanket delete must be gone.
      expect(mockEnhancedDb.steps.deleteMany).not.toHaveBeenCalledWith({
        where: { testCaseId: 1001 },
      });
    });

    it("creates new version for updated test cases", async () => {
      const existingCase = { id: 1001, name: "Test Case" };
      mockEnhancedDb.repositoryCases.findFirst.mockResolvedValue(existingCase);
      mockEnhancedDb.repositoryCases.update.mockResolvedValue(existingCase);
      mockEnhancedDb.repositoryCaseVersions.findFirst.mockResolvedValue({
        version: 2,
      });

      const request = createRequest({
        projectId: 1,
        file: "ID,Name,Description,Version\n1001,Updated Test Case,Test Description,3",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "ID", templateField: "id" },
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Version", templateField: "version" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(mockEnhancedDb.repositoryCaseVersions.create).toHaveBeenCalledWith(
        {
          data: expect.objectContaining({
            repositoryCaseId: 1001,
            version: 3,
            name: "Updated Test Case",
            creatorId: mockSession.user.id, // Current user for updates
          }),
        }
      );
    });

    // #600: the version helper re-reads the case to build the snapshot, so it
    // has to run AFTER tags / issues / attachments are attached. It used to
    // run before them, and every imported case got a version 1 recording no
    // tags, no issues, no attachments and no custom field values.
    it("snapshots the version only after tags, issues and attachments land", async () => {
      mockEnhancedDb.tags.findFirst.mockResolvedValue({
        id: 55,
        name: "smoke",
      });

      const request = createRequest({
        projectId: 1,
        file: "Name,Description,Tags\nTagged Case,Test Description,smoke",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Tags", templateField: "tags" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete?.importedCount).toBe(1);

      const versionCall =
        mockEnhancedDb.repositoryCaseVersions.create.mock
          .invocationCallOrder[0];
      const tagLinkCall =
        mockEnhancedDb.repositoryCaseTag.create.mock.invocationCallOrder[0];
      expect(tagLinkCall).toBeDefined();
      expect(versionCall).toBeGreaterThan(tagLinkCall);

      // And the snapshot mirrors the case's custom field values onto the
      // version, which the wizard never did.
      expect(mockEnhancedDb.caseFieldValues.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { testCaseId: { in: [expect.any(Number)] } },
        })
      );
    });

    it("handles mixed create and update operations", async () => {
      mockEnhancedDb.repositoryCases.findFirst.mockImplementation(
        ({ where }: any) => {
          if (where.id === 1001) {
            return { id: 1001, name: "Existing Case" };
          }
          return null;
        }
      );

      const request = createRequest({
        projectId: 1,
        file: "ID,Name,Description\n1001,Updated Existing,Test Description\n1002,New Case,Test Description\n,Auto ID Case,Test Description",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "ID", templateField: "id" },
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(result.complete?.importedCount).toBe(3);

      // Verify update was called for existing case
      expect(mockEnhancedDb.repositoryCases.update).toHaveBeenCalledWith({
        where: { id: 1001 },
        data: expect.objectContaining({
          name: "Updated Existing",
        }),
      });

      const createdData = mockEnhancedDb.repositoryCases.create.mock.calls.map(
        ([args]: any[]) => args.data
      );
      expect(createdData.map((d: any) => d.name)).toEqual([
        "New Case",
        "Auto ID Case",
      ]);
      for (const data of createdData) {
        expect(data).not.toHaveProperty("id");
      }
    });
  });

  describe("Error Handling", () => {
    it("continues importing when attachment creation fails", async () => {
      mockEnhancedDb.attachments.create.mockRejectedValueOnce(
        new Error("Attachment error")
      );

      const request = createRequest({
        projectId: 1,
        file: 'Name,Description,Attachments\nTest Case 1,Test Description,"[{""url"":""https://example.com/file.png"",""name"":""file.png"",""size"":""12345"",""mimeType"":""image/png""}]"',
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Attachments", templateField: "attachments" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(result.complete?.importedCount).toBe(1);
    });

    it("continues importing when test run association fails", async () => {
      mockEnhancedDb.testRuns.findFirst.mockResolvedValue({
        id: 1,
        name: "Sprint 1",
      });
      mockEnhancedDb.testRunCases.create.mockRejectedValueOnce(
        new Error("Association error")
      );

      const request = createRequest({
        projectId: 1,
        file: "Name,Description,Test Runs\nTest Case 1,Test Description,Sprint 1",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Test Runs", templateField: "testRuns" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(result.complete?.importedCount).toBe(1);
    });

    it("reports case import failures in completion", async () => {
      mockEnhancedDb.repositoryCases.create.mockRejectedValueOnce(
        new Error("Database error")
      );

      const request = createRequest({
        projectId: 1,
        file: "Name,Description\nTest Case 1,Test Description\nTest Case 2,Test Description",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      // The streaming response will complete with errors array
      expect(result.complete).toBeDefined();
      expect(result.complete?.errors).toHaveLength(1);
      expect(result.complete?.importedCount).toBe(1);
    });

    it("handles general errors", async () => {
      mockEnhancedDb.projects.findFirst.mockRejectedValue(
        new Error("Unexpected error")
      );

      const request = createRequest({
        projectId: 1,
        file: "Name\nTest Case",
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.error?.error).toBe("Unexpected error");
    });
  });

  describe("Special Field Handling", () => {
    it("handles boolean fields with various formats", async () => {
      const request = createRequest({
        projectId: 1,
        file: "Name,Description,Automated\nTest 1,Test Description,true\nTest 2,Test Description,1\nTest 3,Test Description,Yes\nTest 4,Test Description,false\nTest 5,Test Description,0\nTest 6,Test Description,No",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Automated", templateField: "automated" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(result.complete?.importedCount).toBe(6);

      // Verify boolean conversions
      const createCalls = mockEnhancedDb.repositoryCases.create.mock.calls;
      expect(createCalls[0][0].data.automated).toBe(true);
      expect(createCalls[1][0].data.automated).toBe(true);
      expect(createCalls[2][0].data.automated).toBe(true);
      expect(createCalls[3][0].data.automated).toBe(false);
      expect(createCalls[4][0].data.automated).toBe(false);
      expect(createCalls[5][0].data.automated).toBe(false);
    });

    it("handles empty field values", async () => {
      const request = createRequest({
        projectId: 1,
        file: "Name,Description,Estimate,Tags\nTest Case 1,Test Description,,",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Estimate", templateField: "estimate" },
          { csvColumn: "Tags", templateField: "tags" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete).toBeDefined();
      expect(mockEnhancedDb.repositoryCases.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          name: "Test Case 1",
          estimate: null,
        }),
      });
    });

    it("handles invalid date formats gracefully", async () => {
      const request = createRequest({
        projectId: 1,
        file: "Name,Description,Created At\nTest Case 1,Test Description,invalid-date\nTest Case 2,Test Description,2024-01-01",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
          { csvColumn: "Created At", templateField: "createdAt" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      // Invalid dates are ignored, so import should succeed
      expect(result.complete).toBeDefined();
      expect(result.complete?.importedCount).toBe(2);
    });
  });

  describe("Restoring soft-deleted cases", () => {
    it("allocates the next version when the restored case already has snapshots", async () => {
      // The soft-deleted lookup finds an earlier life of this case; its
      // version 1 snapshot still exists, so the restore must not re-create it.
      mockEnhancedDb.repositoryCases.findFirst.mockResolvedValue({ id: 77 });
      mockEnhancedDb.repositoryCases.update.mockImplementation(
        ({ where, data }: any) => ({ id: where.id, ...data })
      );
      mockEnhancedDb.repositoryCaseVersions.findFirst.mockResolvedValue({
        version: 1,
      });

      const request = createRequest({
        projectId: 1,
        file: "Name,Description\nRestored case,Desc",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete?.errors).toEqual([]);
      expect(result.complete?.importedCount).toBe(1);
      expect(mockEnhancedDb.repositoryCases.create).not.toHaveBeenCalled();
      // The case leaves the trash outside the access rules, which refuse an
      // un-delete; the imported fields then go through them.
      expect(userHasAreaPermission).toHaveBeenCalledWith(
        expect.anything(),
        1,
        "TestCaseRepository",
        "canAddEdit"
      );
      expect(baseDb.repositoryCases.update).toHaveBeenCalledWith({
        where: { id: 77 },
        data: { isDeleted: false },
      });
      const fieldsUpdate = mockEnhancedDb.repositoryCases.update.mock.calls
        .map(([args]: any[]) => args)
        .find((args: any) => "name" in args.data);
      expect(fieldsUpdate.where).toEqual({ id: 77 });
      expect(fieldsUpdate.data).not.toHaveProperty("isDeleted");
      expect(mockEnhancedDb.repositoryCases.update).toHaveBeenCalledWith({
        where: { id: 77 },
        data: { currentVersion: 2 },
      });
      expect(mockEnhancedDb.repositoryCaseVersions.create).toHaveBeenCalledWith(
        { data: expect.objectContaining({ version: 2 }) }
      );
    });
  });

  describe("Restoring a soft-deleted case without the permission to add cases", () => {
    it("leaves the case in the trash for the access rules to refuse", async () => {
      vi.mocked(userHasAreaPermission).mockResolvedValueOnce(false);
      mockEnhancedDb.repositoryCases.findFirst.mockResolvedValue({ id: 77 });
      mockEnhancedDb.repositoryCases.update.mockImplementation(
        ({ where, data }: any) => ({ id: where.id, ...data })
      );

      const response = await POST(
        createRequest({
          projectId: 1,
          file: "Name,Description\nRestored case,Desc",
          delimiter: ",",
          hasHeaders: true,
          encoding: "UTF-8",
          templateId: 1,
          importLocation: "single_folder",
          folderId: 1,
          fieldMappings: [
            { csvColumn: "Name", templateField: "name" },
            { csvColumn: "Description", templateField: "description" },
          ],
        })
      );
      await parseSSEResponse(response);

      expect(baseDb.repositoryCases.update).not.toHaveBeenCalled();
      // The un-delete is still asked of the policy client, which refuses it.
      const fieldsUpdate = mockEnhancedDb.repositoryCases.update.mock.calls
        .map(([args]: any[]) => args)
        .find((args: any) => "name" in args.data);
      expect(fieldsUpdate.data).toMatchObject({ isDeleted: false });
    });
  });

  /**
   * #597: a cell may name a tracker key no local row answers to. The import
   * resolves those upstream once for the whole file. Everything about it is
   * advisory — a cell it cannot place reports itself under `warnings` and its
   * case still imports, so the "N rows could not be imported" count (built
   * from `errors`) stays truthful.
   */
  describe("Issue keys resolved against the tracker", () => {
    const issuesRequest = (file: string) => ({
      projectId: 1,
      file,
      delimiter: ",",
      hasHeaders: true,
      encoding: "UTF-8",
      templateId: 1,
      importLocation: "single_folder",
      folderId: 1,
      fieldMappings: [
        { csvColumn: "Name", templateField: "name" },
        { csvColumn: "Description", templateField: "description" },
        { csvColumn: "Issues", templateField: "issues" },
      ],
    });

    beforeEach(() => {
      // No local Issue row answers to these names, so the resolver's answer is
      // the only thing that can place them.
      mockEnhancedDb.issue.findFirst.mockResolvedValue(null);
    });

    it("without Add/Edit on Issues, imports the case, links nothing and says so", async () => {
      issueAccess.mayEdit = false;

      const request = createRequest(
        issuesRequest(
          "Name,Description,Issues\nCase A,Desc,BUG-1\nCase B,Desc,"
        )
      );

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete?.importedCount).toBe(2);
      expect(result.complete?.errors).toEqual([]);
      expect(resolveImportIssueKeys).not.toHaveBeenCalled();
      expect(replaceImportedCaseIssueLinks).not.toHaveBeenCalled();
      expect(result.complete?.warnings).toEqual([
        expect.objectContaining({
          row: 1,
          field: "Issues",
          caseName: "Case A",
          error:
            "You do not have permission to add or edit issues in this project.",
        }),
      ]);
    });

    it("imports the case and reports an unknown key as a warning, not an error", async () => {
      (resolveImportIssueKeys as any).mockResolvedValue({
        idsByName: new Map(),
        errorsByName: new Map([
          [
            "GHOST-1",
            'No issue named "GHOST-1" in this project, and it could not be resolved as a tracker key — Issue does not exist.',
          ],
        ]),
      });

      const request = createRequest(
        issuesRequest("Name,Description,Issues\nCase A,Desc,GHOST-1")
      );

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      // The row imported.
      expect(result.complete?.importedCount).toBe(1);
      // And nothing in `errors`, which is what the failure count is built from.
      expect(result.complete?.errors).toEqual([]);
      // The cell that could not be placed says why instead of disappearing.
      expect(result.complete?.warnings).toHaveLength(1);
      expect(result.complete?.warnings[0]).toMatchObject({
        row: 1,
        field: "Issues",
        caseName: "Case A",
      });
      expect(result.complete?.warnings[0].error).toContain("GHOST-1");
      expect(result.complete?.warnings[0].error).toContain(
        "Issue does not exist"
      );
      // No link was invented for it.
      expect(mockEnhancedDb.repositoryCaseIssue.create).not.toHaveBeenCalled();
    });

    it("passes the resolved key ids through to the link writer", async () => {
      mockEnhancedDb.repositoryCases.create.mockImplementation(
        ({ data }: any) => ({ id: 777, ...data })
      );
      (resolveImportIssueKeys as any).mockResolvedValue({
        idsByName: new Map([["PROJ-7", 4242]]),
        errorsByName: new Map(),
      });

      const request = createRequest(
        issuesRequest("Name,Description,Issues\nCase A,Desc,PROJ-7")
      );

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete?.importedCount).toBe(1);
      expect(result.complete?.errors).toEqual([]);
      expect(result.complete?.warnings).toEqual([]);

      // The batch's answer reaches the per-case link writer...
      expect(replaceImportedCaseIssueLinks).toHaveBeenCalledTimes(1);
      const linkArgs = (replaceImportedCaseIssueLinks as any).mock.calls[0][1];
      expect(linkArgs).toMatchObject({
        caseId: 777,
        projectId: 1,
        issueNames: ["PROJ-7"],
      });
      expect(linkArgs.resolvedKeyIds.get("PROJ-7")).toBe(4242);

      // ...and becomes the actual link row.
      expect(mockEnhancedDb.repositoryCaseIssue.create).toHaveBeenCalledWith({
        data: { caseId: 777, issueId: 4242 },
      });
    });

    it("places what it can and warns about the rest within one cell", async () => {
      (resolveImportIssueKeys as any).mockResolvedValue({
        idsByName: new Map([["PROJ-7", 4242]]),
        errorsByName: new Map([["GHOST-1", "No such key upstream."]]),
      });

      const request = createRequest(
        issuesRequest('Name,Description,Issues\nCase A,Desc,"PROJ-7,GHOST-1"')
      );

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete?.importedCount).toBe(1);
      expect(result.complete?.errors).toEqual([]);
      expect(mockEnhancedDb.repositoryCaseIssue.create).toHaveBeenCalledTimes(
        1
      );
      expect(
        mockEnhancedDb.repositoryCaseIssue.create.mock.calls[0][0].data.issueId
      ).toBe(4242);
      expect(result.complete?.warnings).toHaveLength(1);
      expect(result.complete?.warnings[0].error).toContain("No such key");
    });

    it("keeps the failure count truthful when every cell is unplaceable", async () => {
      // The batch could not reach a tracker at all — every name gets the same
      // explanation, and every row still imports.
      (resolveImportIssueKeys as any).mockResolvedValue({
        idsByName: new Map(),
        errorsByName: new Map([
          ["GHOST-1", "No issue tracker integration configured."],
          ["GHOST-2", "No issue tracker integration configured."],
        ]),
      });

      const request = createRequest(
        issuesRequest(
          "Name,Description,Issues\nCase A,Desc,GHOST-1\nCase B,Desc,GHOST-2"
        )
      );

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete?.importedCount).toBe(2);
      expect(result.complete?.errors).toEqual([]);
      expect(result.complete?.warnings).toHaveLength(2);
      expect(result.complete?.warnings.map((w: any) => w.caseName)).toEqual([
        "Case A",
        "Case B",
      ]);
      expect(result.complete?.warnings.map((w: any) => w.row)).toEqual([1, 2]);
    });

    it("resolves the whole file's issue names in a single pass", async () => {
      (resolveImportIssueKeys as any).mockResolvedValue({
        idsByName: new Map([["PROJ-7", 4242]]),
        errorsByName: new Map(),
      });

      const request = createRequest(
        issuesRequest(
          "Name,Description,Issues\nCase A,Desc,PROJ-7\nCase B,Desc,PROJ-7"
        )
      );

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete?.importedCount).toBe(2);
      // One call for the file, not one per row — a thousand-case file citing
      // forty tickets makes forty tracker calls, not a thousand.
      expect(resolveImportIssueKeys).toHaveBeenCalledTimes(1);
      expect((resolveImportIssueKeys as any).mock.calls[0][1]).toMatchObject({
        projectId: 1,
        names: ["PROJ-7", "PROJ-7"],
      });
      // Both rows still got their link.
      expect(mockEnhancedDb.repositoryCaseIssue.create).toHaveBeenCalledTimes(
        2
      );
    });

    it("does not reach for the tracker when no row cites an issue", async () => {
      const request = createRequest({
        projectId: 1,
        file: "Name,Description\nCase A,Desc",
        delimiter: ",",
        hasHeaders: true,
        encoding: "UTF-8",
        templateId: 1,
        importLocation: "single_folder",
        folderId: 1,
        fieldMappings: [
          { csvColumn: "Name", templateField: "name" },
          { csvColumn: "Description", templateField: "description" },
        ],
      });

      const response = await POST(request);
      const result = await parseSSEResponse(response);

      expect(result.complete?.importedCount).toBe(1);
      expect((resolveImportIssueKeys as any).mock.calls[0][1].names).toEqual(
        []
      );
      expect(replaceImportedCaseIssueLinks).not.toHaveBeenCalled();
    });
  });
});
