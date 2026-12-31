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

// The projects the caller can open; null opens every project.
const viewerScope = vi.hoisted(() => ({ ids: null as number[] | null }));
vi.mock("~/lib/authContext", () => ({
  resolveViewerProjectScope: async () => viewerScope.ids,
}));
beforeEach(() => {
  viewerScope.ids = null;
});

// Pass-through the audit wrapper so POST keeps its (request, { params }) shape.
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (h: any) => h,
  enrichFromApiAuth: vi.fn(),
}));

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("~/server/auth", () => ({
  authOptions: {},
}));

vi.mock("~/lib/api-token-auth", () => ({
  extractBearerToken: vi.fn(),
  authenticateApiTokenForMethod: vi.fn(),
}));

vi.mock("~/lib/db", () => ({
  baseDb: {
    user: { findUnique: vi.fn() },
    projects: { findFirst: vi.fn() },
    templates: { findFirst: vi.fn() },
    repositoryFolders: { findFirst: vi.fn() },
    workflows: { findFirst: vi.fn() },
    repositoryCases: { findFirst: vi.fn() },
    tags: { findMany: vi.fn() },
    issue: { findMany: vi.fn() },
  },
}));

vi.mock("~/lib/services/jira-panel-generation", () => ({
  loadTemplateData: vi.fn(),
}));

vi.mock("~/lib/defaultTemplate", () => ({
  findProjectDefaultTemplateId: vi.fn(),
}));

vi.mock("~/lib/services/tagResolution", () => ({
  resolveTagByName: vi.fn(),
}));

vi.mock("~/lib/services/projectPermissions", () => ({
  userCanAddEditArea: vi.fn(),
}));

vi.mock("~/lib/services/testCaseImport", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  persistGeneratedTestCases: vi.fn(),
}));

// Declared inside the factory: vi.mock is hoisted above any top-level binding
// this file could otherwise close over.
vi.mock("~/lib/services/resolveIssueKeys", () => ({
  resolveIssueKeys: vi.fn(),
  IssueKeyResolutionError: class extends Error {
    readonly status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  },
}));

import { getServerSession } from "next-auth";
import { userCanAddEditArea } from "~/lib/services/projectPermissions";
import { resolveTagByName } from "~/lib/services/tagResolution";
import {
  authenticateApiTokenForMethod,
  extractBearerToken,
} from "~/lib/api-token-auth";
import { enrichFromApiAuth } from "~/lib/auditContextWrappers";
import { baseDb } from "~/lib/db";
import { findProjectDefaultTemplateId } from "~/lib/defaultTemplate";
import { loadTemplateData } from "~/lib/services/jira-panel-generation";
import {
  IssueKeyResolutionError,
  resolveIssueKeys,
} from "~/lib/services/resolveIssueKeys";
import { persistGeneratedTestCases } from "~/lib/services/testCaseImport";
import { POST } from "./route";

const mockSession = {
  user: {
    id: "user-123",
    name: "Test User",
    email: "test@example.com",
    access: "ADMIN",
  },
};

function createRequest(
  body: any,
  projectId = "1",
  headers: Record<string, string> = {}
): [NextRequest, { params: Promise<{ projectId: string }> }] {
  const request = {
    json: async () => body,
    headers: new Headers(headers),
    method: "POST",
  } as unknown as NextRequest;
  return [request, { params: Promise.resolve({ projectId }) }];
}

// Importer mock that echoes each input case as a success result so per-case
// id → result mapping (and grouping) is exercised naturally.
function importerEchoSuccess() {
  (persistGeneratedTestCases as any).mockImplementation(async (input: any) => ({
    status: "success",
    importedCount: input.testCases.length,
    importedIds: input.testCases.map((_: any, i: number) => 1000 + i),
    errors: [],
    results: input.testCases.map((tc: any, i: number) => ({
      id: tc.id,
      name: tc.name,
      status: "success",
      caseId: 1000 + i,
    })),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  (getServerSession as any).mockResolvedValue(mockSession);
  (extractBearerToken as any).mockReturnValue(null);
  (baseDb.projects.findFirst as any).mockResolvedValue({
    id: 1,
    name: "Test Project",
  });
  (baseDb.templates.findFirst as any).mockResolvedValue({ id: 22 });
  // Default template resolution (no explicit templateId → default lookup).
  (findProjectDefaultTemplateId as any).mockResolvedValue(22);
  (userCanAddEditArea as any).mockResolvedValue(true);
  (loadTemplateData as any).mockResolvedValue({
    template: { id: 22, name: "Default", fields: [] },
    fieldMappings: [
      {
        fieldName: "Priority",
        caseFieldId: 1,
        fieldType: "Dropdown",
        fieldOptions: [],
      },
    ],
  });
  (baseDb.repositoryFolders.findFirst as any).mockResolvedValue({
    id: 12,
    name: "Root",
    repositoryId: 5,
  });
  (baseDb.workflows.findFirst as any).mockResolvedValue({
    id: 3,
    name: "Draft",
  });
  (baseDb.repositoryCases.findFirst as any).mockResolvedValue({ order: 4 });
  (resolveTagByName as any).mockImplementation(async (name: string) => ({
    id: name === "Regression" ? 50 : 51,
    name,
    created: false,
  }));
  (baseDb.tags.findMany as any).mockImplementation(async ({ where }: any) =>
    where.id.in.filter((id: number) => id !== 999).map((id: number) => ({ id }))
  );
  (resolveIssueKeys as any).mockResolvedValue(new Map());
  (baseDb.issue.findMany as any).mockImplementation(async ({ where }: any) =>
    where.id.in.filter((id: number) => id !== 999).map((id: number) => ({ id }))
  );
  importerEchoSuccess();
});

describe("Bulk Create API Route", () => {
  describe("Authentication", () => {
    it("returns 401 when no session and no bearer token", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (extractBearerToken as any).mockReturnValue(null);

      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [{ name: "A" }],
      });
      const res = await POST(req, ctx);
      expect(res.status).toBe(401);
    });

    it("returns 403 with READ_ONLY_TOKEN code for a read-only token", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (extractBearerToken as any).mockReturnValue("tpi_readonly");
      (authenticateApiTokenForMethod as any).mockResolvedValue({
        authenticated: false,
        error: "Token is read-only; write operations are not permitted.",
        errorCode: "READ_ONLY_TOKEN",
      });

      const [req, ctx] = createRequest(
        { folderId: 12, cases: [{ name: "A" }] },
        "1",
        { authorization: "Bearer tpi_readonly" }
      );
      const res = await POST(req, ctx);
      const data = await res.json();
      expect(res.status).toBe(403);
      expect(data.code).toBe("READ_ONLY_TOKEN");
    });

    it("authenticates via bearer token and attributes the actor", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (extractBearerToken as any).mockReturnValue("tpi_valid");
      (authenticateApiTokenForMethod as any).mockResolvedValue({
        authenticated: true,
        userId: "token-user",
        access: "ADMIN",
        scopes: ["client:mcp"],
      });
      (baseDb.user.findUnique as any).mockResolvedValue({
        name: "Agent",
        email: "agent@example.com",
      });

      const [req, ctx] = createRequest(
        { folderId: 12, cases: [{ name: "A" }] },
        "1",
        { authorization: "Bearer tpi_valid" }
      );
      const res = await POST(req, ctx);
      expect(res.status).toBe(200);

      expect(enrichFromApiAuth).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: "token-user",
          userName: "Agent",
          userEmail: "agent@example.com",
        })
      );
      // The importer is attributed to the token user.
      const author = (persistGeneratedTestCases as any).mock.calls[0][1];
      expect(author).toMatchObject({ userId: "token-user", userName: "Agent" });
    });
  });

  describe("Validation / access", () => {
    it("returns 404 when project not found or access denied", async () => {
      (baseDb.projects.findFirst as any).mockResolvedValue(null);

      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [{ name: "A" }],
      });
      const res = await POST(req, ctx);
      const data = await res.json();
      expect(res.status).toBe(404);
      expect(data.error).toBe("Project not found or access denied");
    });

    it("returns 404 without reading the project when the caller cannot open it", async () => {
      viewerScope.ids = [2];

      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [{ name: "A" }],
      });
      const res = await POST(req, ctx);
      const data = await res.json();
      expect(res.status).toBe(404);
      expect(data.error).toBe("Project not found or access denied");
      expect(baseDb.projects.findFirst).not.toHaveBeenCalled();
      expect(persistGeneratedTestCases).not.toHaveBeenCalled();
    });

    it("goes on when the project is among those the caller can open", async () => {
      viewerScope.ids = [1];
      (userCanAddEditArea as any).mockResolvedValue(false);

      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [{ name: "A" }],
      });
      const res = await POST(req, ctx);

      expect(res.status).toBe(403);
      expect(baseDb.projects.findFirst).toHaveBeenCalled();
    });

    it("returns 403 when the user cannot add or edit repository cases", async () => {
      (userCanAddEditArea as any).mockResolvedValue(false);

      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [{ name: "A" }],
      });
      const res = await POST(req, ctx);

      expect(res.status).toBe(403);
      expect(userCanAddEditArea).toHaveBeenCalledWith(
        "user-123",
        1,
        "TestCaseRepository",
        "ADMIN"
      );
      expect(persistGeneratedTestCases).not.toHaveBeenCalled();
    });

    it("returns 400 for an invalid body (no cases)", async () => {
      const [req, ctx] = createRequest({ folderId: 12, cases: [] });
      const res = await POST(req, ctx);
      expect(res.status).toBe(400);
    });

    it("returns 400 when an explicit templateId is not assigned/enabled", async () => {
      (baseDb.templates.findFirst as any).mockResolvedValue(null);

      const [req, ctx] = createRequest({
        templateId: 99,
        folderId: 12,
        cases: [{ name: "A" }],
      });
      const res = await POST(req, ctx);
      const data = await res.json();
      expect(res.status).toBe(400);
      expect(data.error).toContain("Template 99");
    });

    it("returns 422 when no default template is assigned", async () => {
      (findProjectDefaultTemplateId as any).mockResolvedValue(null);

      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [{ name: "A" }],
      });
      const res = await POST(req, ctx);
      const data = await res.json();
      expect(res.status).toBe(422);
      expect(data.error).toContain("No enabled template");
    });

    it("prefers the CASES state marked Default when stateName is omitted", async () => {
      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [{ name: "A" }],
      });
      await POST(req, ctx);

      expect(baseDb.workflows.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [{ isDefault: "desc" }, { order: "asc" }],
        })
      );
    });

    it("uses the project's default template when templateId is omitted", async () => {
      (findProjectDefaultTemplateId as any).mockResolvedValue(31);
      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [{ name: "A" }],
      });
      await POST(req, ctx);

      expect(findProjectDefaultTemplateId).toHaveBeenCalledWith(baseDb, 1);
      expect(baseDb.templates.findFirst).not.toHaveBeenCalled();
      expect(loadTemplateData).toHaveBeenCalledWith(31);
    });
  });

  describe("Happy path", () => {
    it("creates a single-folder/state batch in one importer transaction", async () => {
      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [{ name: "A" }, { name: "B" }],
      });
      const res = await POST(req, ctx);
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.importedCount).toBe(2);
      expect(data.failedCount).toBe(0);
      expect(data.results).toEqual([
        { id: "0", name: "A", status: "success", caseId: 1000 },
        { id: "1", name: "B", status: "success", caseId: 1001 },
      ]);

      // One group → one importer call.
      expect(persistGeneratedTestCases).toHaveBeenCalledTimes(1);
      const importInput = (persistGeneratedTestCases as any).mock.calls[0][0];
      expect(importInput).toMatchObject({
        projectId: 1,
        repositoryId: 5,
        folderId: 12,
        templateId: 22,
        stateId: 3,
        maxOrder: 4,
        source: "MANUAL",
      });
      expect(importInput.testCases.map((c: any) => c.id)).toEqual(["0", "1"]);
    });

    it("maps step text → step and splits tags (names + ids) into numeric tagIds", async () => {
      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [
          {
            name: "A",
            steps: [{ text: "do x", expectedResult: "y" }],
            tags: [4, "Regression"],
          },
        ],
      });
      const res = await POST(req, ctx);
      expect(res.status).toBe(200);

      // "Regression" resolved to id 50; combined with explicit id 4.
      const importInput = (persistGeneratedTestCases as any).mock.calls[0][0];
      const tc = importInput.testCases[0];
      expect(tc.steps).toEqual([{ step: "do x", expectedResult: "y" }]);
      expect(tc.tagIds).toEqual([4, 50]);
      expect(importInput.autoGenerateTags).toBe(false);
    });

    it("asks the importer to validate field values the way the UI does", async () => {
      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [{ name: "A" }],
      });
      await POST(req, ctx);

      const [input, author] = (persistGeneratedTestCases as any).mock.calls[0];
      expect(input.strictFieldValues).toBe(true);
      // No restricted field on the template, so no permission lookup.
      expect(author.canEditRestrictedFields).toBe(true);
    });

    it("checks restricted-field permission when the template has one", async () => {
      (loadTemplateData as any).mockResolvedValue({
        template: { id: 22, name: "Default", fields: [] },
        fieldMappings: [
          {
            fieldName: "Secret",
            caseFieldId: 9,
            fieldType: "Text String",
            isRestricted: true,
          },
        ],
      });
      (userCanAddEditArea as any).mockImplementation(
        async (_u: string, _p: number, area: string) =>
          area === "TestCaseRepository"
      );
      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [{ name: "A" }],
      });
      await POST(req, ctx);

      const [, author] = (persistGeneratedTestCases as any).mock.calls[0];
      expect(author.canEditRestrictedFields).toBe(false);
    });

    it("keeps steps in their given order", async () => {
      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [
          {
            name: "A",
            steps: [
              { text: "third", order: 2 },
              { text: "first", order: 0 },
              { text: "second", order: 1 },
            ],
          },
        ],
      });
      await POST(req, ctx);

      const tc = (persistGeneratedTestCases as any).mock.calls[0][0]
        .testCases[0];
      expect(tc.steps.map((s: any) => s.step)).toEqual([
        "first",
        "second",
        "third",
      ]);
    });

    it("fails a case whose name is longer than 255 characters instead of cutting it", async () => {
      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [{ name: "x".repeat(256) }, { name: "B" }],
      });
      const res = await POST(req, ctx);
      const data = await res.json();

      expect(data.results[0]).toMatchObject({
        status: "error",
        error: "Name is 256 characters; the limit is 255.",
      });
      const imported = (persistGeneratedTestCases as any).mock.calls[0][0]
        .testCases;
      expect(imported.map((c: any) => c.name)).toEqual(["B"]);
    });

    it("links a tag named twice, by id and by name, once", async () => {
      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [{ name: "A", tags: [50, "Regression", " Regression "] }],
      });
      await POST(req, ctx);

      const tc = (persistGeneratedTestCases as any).mock.calls[0][0]
        .testCases[0];
      expect(tc.tagIds).toEqual([50]);
    });

    it("fails only the case citing a tag id that does not exist", async () => {
      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [
          { name: "A", tags: [999] },
          { name: "B", tags: [4] },
        ],
      });
      const res = await POST(req, ctx);
      const data = await res.json();

      expect(data.results[0]).toMatchObject({
        name: "A",
        status: "error",
        error: "Tag id(s) not found: 999.",
      });
      const imported = (persistGeneratedTestCases as any).mock.calls[0][0]
        .testCases;
      expect(imported.map((c: any) => c.name)).toEqual(["B"]);
    });

    it("groups consecutive cases by (folderId, stateName) so entry order survives", async () => {
      (baseDb.repositoryFolders.findFirst as any).mockImplementation(
        async ({ where }: any) => ({
          id: where.id,
          name: `Folder ${where.id}`,
          repositoryId: 5,
        })
      );

      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [
          { name: "A" }, // → folder 12
          { name: "B", folderId: 77 }, // → folder 77
          { name: "C" }, // → folder 12 again: a new run, not merged with A
        ],
      });
      const res = await POST(req, ctx);
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.importedCount).toBe(3);
      // Three runs → three importer transactions, each in input order, so
      // C is written after B and keeps its place in the folder.
      expect(persistGeneratedTestCases).toHaveBeenCalledTimes(3);
      const callNames = (persistGeneratedTestCases as any).mock.calls.map(
        (c: any) => c[0].testCases.map((tc: any) => tc.name)
      );
      expect(callNames).toEqual([["A"], ["B"], ["C"]]);
      // Every input case is represented in the results, in input order.
      expect(data.results.map((r: any) => r.name)).toEqual(["A", "B", "C"]);
    });

    it("merges adjacent cases that share a folder and state into one transaction", async () => {
      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [
          { name: "A" },
          { name: "B" },
          { name: "C", stateName: "Ready" },
        ],
      });
      const res = await POST(req, ctx);
      expect(res.status).toBe(200);
      expect(persistGeneratedTestCases).toHaveBeenCalledTimes(2);
      const first = (persistGeneratedTestCases as any).mock.calls[0][0];
      expect(first.testCases.map((tc: any) => tc.name)).toEqual(["A", "B"]);
    });

    it("passes automated and estimate through to the importer", async () => {
      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [{ name: "A", automated: true, estimate: 5400 }, { name: "B" }],
      });
      const res = await POST(req, ctx);
      expect(res.status).toBe(200);
      const input = (persistGeneratedTestCases as any).mock.calls[0][0];
      expect(input.testCases[0]).toMatchObject({
        automated: true,
        estimate: 5400,
      });
      expect(input.testCases[1]).not.toHaveProperty("automated");
      expect(input.testCases[1]).not.toHaveProperty("estimate");
    });

    it("hands the actor's access to the importer so admins keep a gated state", async () => {
      const [req, ctx] = createRequest({
        folderId: 12,
        stateName: "Done",
        cases: [{ name: "A" }],
      });
      const res = await POST(req, ctx);
      expect(res.status).toBe(200);
      const author = (persistGeneratedTestCases as any).mock.calls[0][1];
      expect(author.access).toBe("ADMIN");
    });

    it("rejects a negative or fractional estimate", async () => {
      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [{ name: "A", estimate: -1 }],
      });
      const res = await POST(req, ctx);
      expect(res.status).toBe(400);
    });
  });

  describe("Partial failure", () => {
    it("reports a per-case error when the importer marks one case failed", async () => {
      (persistGeneratedTestCases as any).mockImplementation(
        async (input: any) => ({
          status: "success",
          importedCount: 1,
          importedIds: [1000],
          errors: ['Failed to import "B": boom'],
          results: [
            {
              id: input.testCases[0].id,
              name: "A",
              status: "success",
              caseId: 1000,
            },
            {
              id: input.testCases[1].id,
              name: "B",
              status: "error",
              error: "boom",
            },
          ],
        })
      );

      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [{ name: "A" }, { name: "B" }],
      });
      const res = await POST(req, ctx);
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.importedCount).toBe(1);
      expect(data.failedCount).toBe(1);
      expect(data.results[1]).toMatchObject({ status: "error", error: "boom" });
    });

    it("fails the whole group when the importer transaction rolls back", async () => {
      (persistGeneratedTestCases as any).mockResolvedValue({
        status: "error",
        message: "Import failed: deadlock",
        importedCount: 0,
        importedIds: [],
        errors: [],
        results: [],
      });

      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [{ name: "A" }, { name: "B" }],
      });
      const res = await POST(req, ctx);
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.importedCount).toBe(0);
      expect(data.failedCount).toBe(2);
      expect(data.results.every((r: any) => r.status === "error")).toBe(true);
      expect(data.results[0].error).toContain("deadlock");
    });

    it("fails a group whose folder doesn't belong to the project", async () => {
      (baseDb.repositoryFolders.findFirst as any).mockResolvedValue(null);

      const [req, ctx] = createRequest({
        folderId: 999,
        cases: [{ name: "A" }],
      });
      const res = await POST(req, ctx);
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.importedCount).toBe(0);
      expect(data.results[0]).toMatchObject({ status: "error" });
      expect(data.results[0].error).toContain("Folder 999");
      // No importer call — the group failed pre-import.
      expect(persistGeneratedTestCases).not.toHaveBeenCalled();
    });
  });

  describe("Custom field validation", () => {
    it("rejects a case whose customField isn't on the template (per-case error, not silently dropped)", async () => {
      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [
          { name: "ok", customFields: { Priority: "High" } }, // Priority is on the template
          { name: "bad", customFields: { Phantom: "x" } }, // Phantom is not
        ],
      });
      const res = await POST(req, ctx);
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.importedCount).toBe(1);
      expect(data.failedCount).toBe(1);

      const bad = data.results.find((r: any) => r.name === "bad");
      expect(bad.status).toBe("error");
      expect(bad.error).toContain("Phantom");
      expect(bad.error).toContain("template");

      // Only the valid case reached the importer.
      const importInput = (persistGeneratedTestCases as any).mock.calls[0][0];
      expect(importInput.testCases).toHaveLength(1);
      expect(importInput.testCases[0].name).toBe("ok");
    });
  });

  /**
   * Issue keys are the point of #596: an agent attaches a ticket in the same
   * request that creates the case, and the server does the tracker lookup that
   * previously only the web UI could do.
   */
  describe("Issue keys", () => {
    it("resolves keys once for the batch and links the resulting ids", async () => {
      (resolveIssueKeys as any).mockResolvedValue(
        new Map([
          ["PROJ-1", { key: "PROJ-1", issueId: 900 }],
          ["PROJ-2", { key: "PROJ-2", issueId: 901, created: true }],
        ])
      );

      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [
          { name: "A", issues: ["PROJ-1"] },
          { name: "B", issues: ["PROJ-1", "PROJ-2"] },
        ],
      });
      const res = await POST(req, ctx);
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.importedCount).toBe(2);

      // One resolve call for the whole batch, carrying every citation.
      expect(resolveIssueKeys).toHaveBeenCalledTimes(1);
      expect((resolveIssueKeys as any).mock.calls[0][0]).toMatchObject({
        projectId: 1,
        keys: ["PROJ-1", "PROJ-1", "PROJ-2"],
      });

      const importInput = (persistGeneratedTestCases as any).mock.calls[0][0];
      expect(importInput.testCases[0].issueIds).toEqual([900]);
      expect(importInput.testCases[1].issueIds).toEqual([900, 901]);
    });

    it("without Add/Edit on Issues, fails the cases that name an issue and looks nothing up", async () => {
      issueAccess.mayEdit = false;

      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [
          { name: "plain" },
          { name: "by key", issues: ["PROJ-1"] },
          { name: "by id", issueIds: [900] },
        ],
      });
      const res = await POST(req, ctx);
      const data = await res.json();

      expect(resolveIssueKeys).not.toHaveBeenCalled();
      expect(data.importedCount).toBe(1);
      expect(data.failedCount).toBe(2);
      for (const name of ["by key", "by id"]) {
        expect(data.results.find((r: any) => r.name === name)).toMatchObject({
          status: "error",
          error:
            "You do not have permission to add or edit issues in this project.",
        });
      }
      const importInput = (persistGeneratedTestCases as any).mock.calls[0][0];
      expect(importInput.testCases.map((c: any) => c.name)).toEqual(["plain"]);
    });

    it("fails only the cases citing an unresolvable key", async () => {
      (resolveIssueKeys as any).mockResolvedValue(
        new Map([
          ["PROJ-1", { key: "PROJ-1", issueId: 900 }],
          ["TYPO-9", { key: "TYPO-9", error: "Issue does not exist" }],
        ])
      );

      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [
          { name: "good", issues: ["PROJ-1"] },
          { name: "bad", issues: ["TYPO-9"] },
          { name: "none" },
        ],
      });
      const res = await POST(req, ctx);
      const data = await res.json();

      expect(data.importedCount).toBe(2);
      expect(data.failedCount).toBe(1);
      const bad = data.results.find((r: any) => r.name === "bad");
      expect(bad.status).toBe("error");
      expect(bad.error).toContain("TYPO-9");
      expect(bad.error).toContain("Issue does not exist");

      // The unaffected cases still reached the importer.
      const importInput = (persistGeneratedTestCases as any).mock.calls[0][0];
      expect(importInput.testCases.map((c: any) => c.name)).toEqual([
        "good",
        "none",
      ]);
    });

    it("reports a missing integration on the citing cases only", async () => {
      (resolveIssueKeys as any).mockRejectedValue(
        new IssueKeyResolutionError("no tracker configured", 400)
      );

      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [{ name: "cites", issues: ["PROJ-1"] }, { name: "quiet" }],
      });
      const res = await POST(req, ctx);
      const data = await res.json();

      expect(data.importedCount).toBe(1);
      expect(data.failedCount).toBe(1);
      expect(data.results.find((r: any) => r.name === "cites").error).toContain(
        "no tracker configured"
      );
      expect(data.results.find((r: any) => r.name === "quiet").status).toBe(
        "success"
      );
    });

    it("forwards integrationId when the caller disambiguates", async () => {
      const [req, ctx] = createRequest({
        folderId: 12,
        integrationId: 9,
        cases: [{ name: "A", issues: ["PROJ-1"] }],
      });
      await POST(req, ctx);

      expect((resolveIssueKeys as any).mock.calls[0][0].integrationId).toBe(9);
    });

    it("links issue ids of this project and fails a case citing a foreign one", async () => {
      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [
          { name: "A", issueIds: [5, 6] },
          { name: "B", issueIds: [999] },
        ],
      });
      const res = await POST(req, ctx);
      const data = await res.json();
      expect(res.status).toBe(200);
      expect(data.results[0].status).toBe("success");
      expect(data.results[1].status).toBe("error");
      expect(data.results[1].error).toContain("999");
      const input = (persistGeneratedTestCases as any).mock.calls[0][0];
      expect(input.testCases[0].issueIds).toEqual([5, 6]);
      expect(resolveIssueKeys).not.toHaveBeenCalled();
    });

    it("does not reach for the tracker when no case cites an issue", async () => {
      const [req, ctx] = createRequest({
        folderId: 12,
        cases: [{ name: "A" }],
      });
      await POST(req, ctx);

      expect(resolveIssueKeys).not.toHaveBeenCalled();
    });
  });
});
