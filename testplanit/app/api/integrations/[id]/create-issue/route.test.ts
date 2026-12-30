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

// Mock dependencies before importing route handler
vi.mock("next-auth/next", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("~/server/auth", () => ({
  authOptions: {},
}));

vi.mock("@/lib/db", () => ({
  baseDb: {
    userIntegrationAuth: {
      findFirst: vi.fn(),
    },
    integration: {
      findUnique: vi.fn(),
    },
    repositoryCases: {
      findFirst: vi.fn(),
    },
    testRuns: {
      findFirst: vi.fn(),
    },
    sessions: {
      findFirst: vi.fn(),
    },
    testRunResults: {
      findFirst: vi.fn(),
    },
    testRunStepResults: {
      findFirst: vi.fn(),
    },
    projectIntegration: {
      findFirst: vi.fn(),
    },
    issue: {
      upsert: vi.fn(),
    },
    repositoryCaseIssue: {
      upsert: vi.fn(),
    },
    failureSignatureIssue: {
      upsert: vi.fn(),
    },
    attachments: {
      findMany: vi.fn(),
    },
  },
}));

vi.mock("@/lib/integrations/IntegrationManager", () => ({
  IntegrationManager: {
    getInstance: vi.fn(),
  },
}));

vi.mock("@/lib/integrations/editorMediaAttachments", () => ({
  discardFormUploads: vi.fn(),
  resolveEditorMediaAttachments: vi.fn(),
  resolveFormAttachments: vi.fn(),
}));

const mocks = vi.hoisted(() => ({
  failureSignatureFindFirst: vi.fn(),
}));

vi.mock("~/lib/auth/utils", () => ({
  getEnhancedDb: vi.fn(async () => ({
    failureSignature: { findFirst: mocks.failureSignatureFindFirst },
  })),
}));

vi.mock("~/lib/services/areaPermission", () => ({
  isProjectAdminFor: vi.fn(),
  userHasAreaPermission: vi.fn(),
}));

vi.mock("~/lib/services/projectAccess", () => ({
  linkedExternalProjectNames: vi.fn(),
  userHasProjectAccess: vi.fn(),
}));

import {
  discardFormUploads,
  resolveEditorMediaAttachments,
  resolveFormAttachments,
} from "@/lib/integrations/editorMediaAttachments";
import { IntegrationManager } from "@/lib/integrations/IntegrationManager";
import { baseDb } from "@/lib/db";
import { getEnhancedDb } from "~/lib/auth/utils";
import {
  isProjectAdminFor,
  userHasAreaPermission,
} from "~/lib/services/areaPermission";
import {
  linkedExternalProjectNames,
  userHasProjectAccess,
} from "~/lib/services/projectAccess";
import { getServerSession } from "next-auth/next";
import {
  integrationErrorFromStatus,
  RefreshTokenRevokedError,
} from "~/lib/integrations/errors";

import { POST } from "./route";

// Every UI caller names the TestPlanIt project; failure-pattern requests
// decide it themselves.
const createRequest = (payload: Record<string, any> = {}): NextRequest => {
  const body =
    "testplanitProjectId" in payload || "failureSignatureId" in payload
      ? payload
      : { testplanitProjectId: 100, ...payload };
  return new NextRequest("http://localhost/api/integrations/1/create-issue", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
};

const params = { params: Promise.resolve({ id: "1" }) };

/** Whether a stored row satisfies an equality-only `where`. */
const matches = (row: any, where: any): boolean =>
  Object.entries(where).every(([key, wanted]) =>
    wanted !== null && typeof wanted === "object"
      ? row[key] != null && matches(row[key], wanted)
      : row[key] === wanted
  );

const mockSession = {
  user: { id: "user-1", name: "Test User", email: "test@example.com" },
};

const mockAdapter = {
  createIssue: vi.fn(),
  searchUsers: vi.fn(),
};

describe("POST /api/integrations/[id]/create-issue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (IntegrationManager.getInstance as any).mockReturnValue({
      getAdapter: vi.fn().mockResolvedValue(mockAdapter),
    });
    mockAdapter.createIssue.mockResolvedValue({
      id: "ext-123",
      key: "PROJ-1",
      title: "Test Issue",
      url: "https://example.com/issues/PROJ-1",
      status: "Open",
    });
    mockAdapter.searchUsers.mockResolvedValue([]);
    (userHasProjectAccess as any).mockResolvedValue(true);
    (linkedExternalProjectNames as any).mockImplementation(
      async (_projectId: number, _integrationId: number, names: string[]) =>
        names
    );
    (userHasAreaPermission as any).mockResolvedValue(true);
    (baseDb.projectIntegration.findFirst as any).mockResolvedValue({ id: 5 });
  });

  describe("Authentication", () => {
    it("returns 401 when no session", async () => {
      (getServerSession as any).mockResolvedValue(null);

      const response = await POST(
        createRequest({ title: "Test", projectId: "PROJ" }),
        params
      );
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toBe("Unauthorized");
    });

    it("returns 401 when session has no user id", async () => {
      (getServerSession as any).mockResolvedValue({ user: {} });

      const response = await POST(
        createRequest({ title: "Test", projectId: "PROJ" }),
        params
      );
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toBe("Unauthorized");
    });
  });

  describe("Validation", () => {
    it("returns 400 when title is missing", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);

      const response = await POST(createRequest({ projectId: "PROJ" }), params);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("Invalid request data");
    });

    it("returns 400 when projectId is missing", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);

      const response = await POST(
        createRequest({ title: "Test Issue" }),
        params
      );
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("Invalid request data");
    });
  });

  describe("Integration lookup", () => {
    it("returns 404 when integration not found and no user auth", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      (baseDb.userIntegrationAuth.findFirst as any).mockResolvedValue(null);
      (baseDb.integration.findUnique as any).mockResolvedValue(null);

      const response = await POST(
        createRequest({ title: "Test", projectId: "PROJ" }),
        params
      );
      const data = await response.json();

      expect(response.status).toBe(404);
      expect(data.error).toContain("not found");
    });

    it("returns 401 when OAuth integration requires user auth", async () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      (baseDb.userIntegrationAuth.findFirst as any).mockResolvedValue(null);
      (baseDb.integration.findUnique as any).mockResolvedValue({
        id: 1,
        provider: "JIRA",
        authType: "OAUTH2",
        status: "ACTIVE",
      });

      const response = await POST(
        createRequest({ title: "Test", projectId: "PROJ" }),
        params
      );
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.authType).toBe("OAUTH2");
    });
  });

  describe("Successful creation with API_KEY integration", () => {
    beforeEach(() => {
      (getServerSession as any).mockResolvedValue(mockSession);
      (baseDb.userIntegrationAuth.findFirst as any).mockResolvedValue(null);
      (baseDb.integration.findUnique as any).mockResolvedValue({
        id: 1,
        authType: "API_KEY",
        status: "ACTIVE",
        provider: "JIRA",
      });
    });

    it("returns created issue data for API_KEY integration", async () => {
      const response = await POST(
        createRequest({ title: "New Issue", projectId: "PROJ" }),
        params
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.key).toBe("PROJ-1");
      expect(data.title).toBe("Test Issue");
    });

    it("calls getAdapter without a user id so API key integrations share one adapter", async () => {
      const mockGetAdapter = vi.fn().mockResolvedValue(mockAdapter);
      (IntegrationManager.getInstance as any).mockReturnValue({
        getAdapter: mockGetAdapter,
      });

      await POST(
        createRequest({ title: "New Issue", projectId: "PROJ" }),
        params
      );

      expect(mockGetAdapter).toHaveBeenCalledWith("1", undefined, undefined);
    });
  });

  describe("Successful creation with user auth (OAuth)", () => {
    beforeEach(() => {
      (getServerSession as any).mockResolvedValue(mockSession);
      (baseDb.userIntegrationAuth.findFirst as any).mockResolvedValue({
        id: 10,
        userId: "user-1",
        integrationId: 1,
        isActive: true,
        accessToken: "oauth-token",
        integration: {
          id: 1,
          provider: "JIRA",
          authType: "OAUTH2",
          status: "ACTIVE",
        },
      });
    });

    it("creates issue and returns data when user has OAuth auth", async () => {
      const response = await POST(
        createRequest({ title: "OAuth Issue", projectId: "PROJ" }),
        params
      );
      const _data = await response.json();

      expect(response.status).toBe(200);
      expect(mockAdapter.createIssue).toHaveBeenCalledOnce();
    });

    it("passes the linked project's full external ID to the adapter", async () => {
      const response = await POST(
        createRequest({
          title: "GitHub Issue",
          projectId: "testrepo",
          externalProjectId: "testowner/testrepo",
        }),
        params
      );

      expect(response.status).toBe(200);
      expect(mockAdapter.createIssue).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: "testrepo",
          externalProjectId: "testowner/testrepo",
        })
      );
    });

    it("passes the requesting user id to getAdapter so the issue is reported as that user", async () => {
      const mockGetAdapter = vi.fn().mockResolvedValue(mockAdapter);
      (IntegrationManager.getInstance as any).mockReturnValue({
        getAdapter: mockGetAdapter,
      });

      await POST(
        createRequest({ title: "OAuth Issue", projectId: "PROJ" }),
        params
      );

      expect(mockGetAdapter).toHaveBeenCalledWith("1", undefined, "user-1");
    });
  });

  describe("Embedded description media", () => {
    const descriptionDoc = {
      type: "doc",
      content: [
        {
          type: "image",
          attrs: { src: "/api/storage/uploads/document-images/1/shot.png" },
        },
      ],
    };

    const attachmentAdapter: any = {
      createIssue: vi.fn(),
      uploadAttachment: vi.fn(),
      getCapabilities: vi.fn(),
    };

    beforeEach(() => {
      (getServerSession as any).mockResolvedValue(mockSession);
      (baseDb.userIntegrationAuth.findFirst as any).mockResolvedValue(null);
      (baseDb.integration.findUnique as any).mockResolvedValue({
        id: 1,
        authType: "API_KEY",
        status: "ACTIVE",
        provider: "JIRA",
      });
      (IntegrationManager.getInstance as any).mockReturnValue({
        getAdapter: vi.fn().mockResolvedValue(attachmentAdapter),
      });
      attachmentAdapter.createIssue.mockResolvedValue({
        id: "ext-123",
        key: "PROJ-1",
        title: "Test Issue",
        url: "https://example.com/issues/PROJ-1",
        status: "Open",
      });
      attachmentAdapter.uploadAttachment.mockResolvedValue({
        id: "att-1",
        url: "https://example.com/attachments/att-1",
      });
      attachmentAdapter.getCapabilities.mockReturnValue({ attachments: true });
      (resolveEditorMediaAttachments as any).mockResolvedValue([]);
    });

    it("uploads media resolved from the description to the created issue", async () => {
      (resolveEditorMediaAttachments as any).mockResolvedValue([
        { filename: "shot.png", buffer: Buffer.from("png-bytes") },
      ]);

      const response = await POST(
        createRequest({
          title: "With image",
          projectId: "PROJ",
          description: descriptionDoc,
        }),
        params
      );

      expect(response.status).toBe(200);
      expect(resolveEditorMediaAttachments).toHaveBeenCalledWith(
        descriptionDoc,
        { canReadKey: expect.any(Function) }
      );
      expect(attachmentAdapter.uploadAttachment).toHaveBeenCalledWith(
        "PROJ-1",
        expect.any(Buffer),
        "shot.png"
      );
    });

    it("copies only editor uploads and this project's attachment files", async () => {
      await POST(
        createRequest({
          title: "With image",
          projectId: "PROJ",
          description: descriptionDoc,
        }),
        params
      );
      const { canReadKey } = (resolveEditorMediaAttachments as any).mock
        .calls[0][1];

      expect(
        await canReadKey("uploads/document-images/100shotpng_1753651200000")
      ).toBe(true);
      for (const key of [
        "uploads/avatars/user-2.png",
        "uploads/project-icons/icon.png",
        "uploads/imports/testmo/export.json",
        "uploads/document-images/../imports/testmo/export.json",
      ]) {
        expect(await canReadKey(key)).toBe(false);
      }
      expect(baseDb.attachments.findMany).not.toHaveBeenCalled();

      (baseDb.attachments.findMany as any).mockResolvedValue([
        { url: "/api/storage/uploads/attachments/mine.png" },
      ]);
      expect(await canReadKey("uploads/attachments/mine.png")).toBe(true);
      const where = (baseDb.attachments.findMany as any).mock.calls[0][0].where;
      expect(where.url).toEqual({ contains: "mine.png" });
      expect(where.OR).toEqual(
        expect.arrayContaining([
          { testCase: { projectId: 100 } },
          { testRuns: { projectId: 100 } },
          { session: { projectId: 100 } },
          { testRunResults: { testRun: { projectId: 100 } } },
          { issue: { projectId: 100 } },
        ])
      );

      // Another project's file: no attachment of project 100 points at it.
      (baseDb.attachments.findMany as any).mockResolvedValue([]);
      expect(await canReadKey("uploads/attachments/theirs.png")).toBe(false);

      // A row of project 100 whose name only resembles the key does not count.
      (baseDb.attachments.findMany as any).mockResolvedValue([
        { url: "/api/storage/uploads/attachments/x_theirs.png" },
      ]);
      expect(await canReadKey("uploads/attachments/theirs.png")).toBe(false);
    });

    it("an attachment upload failure does not fail issue creation", async () => {
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      (resolveEditorMediaAttachments as any).mockResolvedValue([
        { filename: "a.png", buffer: Buffer.from("a") },
        { filename: "b.png", buffer: Buffer.from("b") },
      ]);
      attachmentAdapter.uploadAttachment.mockRejectedValueOnce(
        new Error("HTTP 413: attachment too large")
      );

      const response = await POST(
        createRequest({
          title: "With images",
          projectId: "PROJ",
          description: descriptionDoc,
        }),
        params
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.key).toBe("PROJ-1");
      expect(attachmentAdapter.uploadAttachment).toHaveBeenCalledTimes(2);
      consoleError.mockRestore();
    });

    it("skips media transfer when the adapter does not support attachments", async () => {
      attachmentAdapter.getCapabilities.mockReturnValue({
        attachments: false,
      });

      const response = await POST(
        createRequest({
          title: "No attachments",
          projectId: "PROJ",
          description: descriptionDoc,
        }),
        params
      );

      expect(response.status).toBe(200);
      expect(resolveEditorMediaAttachments).not.toHaveBeenCalled();
      expect(attachmentAdapter.uploadAttachment).not.toHaveBeenCalled();
    });

    describe("files added on the create form", () => {
      const formFiles = [
        {
          url: "/api/storage/uploads/attachments/issue-form7user-1_1753651200000_log.txt",
          name: "log.txt",
        },
        {
          url: "/api/storage/uploads/attachments/issue-form7user-1_1753651200001_shot.png",
          name: "shot.png",
        },
      ];

      it("uploads the caller's own files to the created issue", async () => {
        (resolveFormAttachments as any).mockResolvedValue({
          attachments: [
            { filename: "log.txt", buffer: Buffer.from("log") },
            { filename: "shot.png", buffer: Buffer.from("png") },
          ],
          unreadable: [],
        });

        const response = await POST(
          createRequest({
            title: "With files",
            projectId: "PROJ",
            testplanitProjectId: 7,
            attachments: formFiles,
          }),
          params
        );
        const data = await response.json();

        expect(response.status).toBe(200);
        expect(resolveFormAttachments).toHaveBeenCalledWith(
          formFiles,
          "uploads/attachments/issue-form7user-1_"
        );
        expect(attachmentAdapter.uploadAttachment).toHaveBeenCalledWith(
          "PROJ-1",
          expect.any(Buffer),
          "log.txt"
        );
        expect(attachmentAdapter.uploadAttachment).toHaveBeenCalledWith(
          "PROJ-1",
          expect.any(Buffer),
          "shot.png"
        );
        expect(data.attachmentFailures).toBeUndefined();
        expect(discardFormUploads).toHaveBeenCalledWith(
          formFiles,
          "uploads/attachments/issue-form7user-1_"
        );
      });

      it("removes the uploaded files from storage when the tracker refuses the issue", async () => {
        const consoleError = vi
          .spyOn(console, "error")
          .mockImplementation(() => {});
        attachmentAdapter.createIssue.mockRejectedValueOnce(
          new Error('HTTP 400: {"message":"Description not specified"}')
        );

        const response = await POST(
          createRequest({
            title: "Refused",
            projectId: "PROJ",
            testplanitProjectId: 7,
            attachments: formFiles,
          }),
          params
        );

        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(resolveFormAttachments).not.toHaveBeenCalled();
        expect(attachmentAdapter.uploadAttachment).not.toHaveBeenCalled();
        expect(discardFormUploads).toHaveBeenCalledWith(
          formFiles,
          "uploads/attachments/issue-form7user-1_"
        );
        consoleError.mockRestore();
      });

      it("still answers with the refusal when removing the uploads fails", async () => {
        const consoleError = vi
          .spyOn(console, "error")
          .mockImplementation(() => {});
        attachmentAdapter.createIssue.mockRejectedValueOnce(
          new Error('HTTP 400: {"message":{"title":["is too long"]}}')
        );
        (discardFormUploads as any).mockRejectedValueOnce(
          new Error("storage unreachable")
        );

        const response = await POST(
          createRequest({
            title: "Refused",
            projectId: "PROJ",
            testplanitProjectId: 7,
            attachments: formFiles,
          }),
          params
        );
        const data = await response.json();

        expect(response.status).toBe(400);
        expect(data.details).toBe("title: is too long");
        consoleError.mockRestore();
      });

      it("leaves storage alone when the form sent no files", async () => {
        await POST(
          createRequest({ title: "No files", projectId: "PROJ" }),
          params
        );

        expect(discardFormUploads).not.toHaveBeenCalled();
      });

      it("creates the issue and names the files that did not reach the tracker", async () => {
        const consoleError = vi
          .spyOn(console, "error")
          .mockImplementation(() => {});
        (resolveFormAttachments as any).mockResolvedValue({
          attachments: [{ filename: "shot.png", buffer: Buffer.from("png") }],
          unreadable: ["log.txt"],
        });
        attachmentAdapter.uploadAttachment.mockRejectedValueOnce(
          new Error("HTTP 413: attachment too large")
        );

        const response = await POST(
          createRequest({
            title: "With files",
            projectId: "PROJ",
            testplanitProjectId: 7,
            attachments: formFiles,
          }),
          params
        );
        const data = await response.json();

        expect(response.status).toBe(200);
        expect(data.key).toBe("PROJ-1");
        expect(data.attachmentFailures).toEqual(["log.txt", "shot.png"]);
        consoleError.mockRestore();
      });

      it("reports every file when the tracker takes no attachments", async () => {
        attachmentAdapter.getCapabilities.mockReturnValue({
          attachments: false,
        });

        const response = await POST(
          createRequest({
            title: "No attachments",
            projectId: "PROJ",
            testplanitProjectId: 7,
            attachments: formFiles,
          }),
          params
        );
        const data = await response.json();

        expect(response.status).toBe(200);
        expect(resolveFormAttachments).not.toHaveBeenCalled();
        expect(data.attachmentFailures).toEqual(["log.txt", "shot.png"]);
      });

      it("rejects more files than one request may carry", async () => {
        const response = await POST(
          createRequest({
            title: "Too many",
            projectId: "PROJ",
            attachments: Array.from({ length: 11 }, (_, index) => ({
              url: `/api/storage/uploads/attachments/issue-form7user-1_${index}`,
              name: `file-${index}.txt`,
            })),
          }),
          params
        );

        expect(response.status).toBe(400);
        expect(attachmentAdapter.createIssue).not.toHaveBeenCalled();
      });
    });
  });

  describe("Linking to entities", () => {
    beforeEach(() => {
      (getServerSession as any).mockResolvedValue(mockSession);
      (baseDb.userIntegrationAuth.findFirst as any).mockResolvedValue(null);
      (baseDb.integration.findUnique as any).mockResolvedValue({
        id: 1,
        authType: "API_KEY",
        status: "ACTIVE",
      });
      (baseDb.repositoryCases.findFirst as any).mockResolvedValue({
        projectId: 100,
      });
      (baseDb.issue.upsert as any).mockResolvedValue({
        id: 99,
        externalId: "PROJ-1",
        integrationId: 1,
      });
    });

    it("stores issue in DB when testCaseId provided", async () => {
      const response = await POST(
        createRequest({
          title: "Linked Issue",
          projectId: "PROJ",
          testCaseId: "42",
        }),
        params
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(baseDb.issue.upsert).toHaveBeenCalledOnce();
      expect(data.internalId).toBe(99);
      // The test case is linked via the explicit RepositoryCaseIssue join
      // (Issue has no `repositoryCases` relation in v3), idempotently.
      expect(baseDb.repositoryCaseIssue.upsert).toHaveBeenCalledWith({
        where: { caseId_issueId: { caseId: 42, issueId: 99 } },
        create: { caseId: 42, issueId: 99 },
        update: {},
      });
    });

    it("stores an issue of a tracker that numbers per repository under the adapter's id, not its key", async () => {
      (baseDb.integration.findUnique as any).mockResolvedValue({
        id: 1,
        authType: "API_KEY",
        status: "ACTIVE",
        provider: "GITHUB",
      });
      mockAdapter.createIssue.mockResolvedValue({
        id: "acme/app#7",
        key: "#7",
        title: "Scoped",
        status: "open",
        url: "https://github.com/acme/app/issues/7",
      });

      const response = await POST(
        createRequest({
          title: "Scoped",
          projectId: "PROJ",
          testCaseId: "42",
        }),
        params
      );
      expect(response.status).toBe(200);

      const upsertArg = (baseDb.issue.upsert as any).mock.calls[0][0];
      expect(upsertArg.where).toEqual({
        externalId_integrationId: {
          externalId: "acme/app#7",
          integrationId: 1,
        },
      });
      expect(upsertArg.create.externalId).toBe("acme/app#7");
      expect(upsertArg.create.externalKey).toBe("#7");
      expect(upsertArg.create.name).toBe("#7");
    });

    it("persists tracker columns (key in name, externalKey/Url/Status, issue type) so it renders like a synced issue", async () => {
      mockAdapter.createIssue.mockResolvedValue({
        id: "ext-123",
        key: "PROJ-7",
        title: "Render Me",
        description: "<p>body</p>",
        status: "To Do",
        priority: "High",
        url: "https://example.com/browse/PROJ-7",
        issueType: {
          id: "10001",
          name: "Bug",
          iconUrl: "https://example.com/bug.png",
        },
        labels: ["x"],
      });

      const response = await POST(
        createRequest({
          title: "Render Me",
          projectId: "PROJ",
          testCaseId: "42",
        }),
        params
      );
      expect(response.status).toBe(200);

      const upsertArg = (baseDb.issue.upsert as any).mock.calls[0][0];
      // Regression: the issue key — not the title — must land in `name`, and the
      // first-class columns the UI reads must be populated (were empty before).
      expect(upsertArg.create.name).toBe("PROJ-7");
      expect(upsertArg.create.externalKey).toBe("PROJ-7");
      expect(upsertArg.create.externalUrl).toBe(
        "https://example.com/browse/PROJ-7"
      );
      expect(upsertArg.create.externalStatus).toBe("To Do");
      expect(upsertArg.create.status).toBe("To Do");
      expect(upsertArg.create.issueTypeId).toBe("10001");
      expect(upsertArg.create.issueTypeName).toBe("Bug");
      expect(upsertArg.create.issueTypeIconUrl).toBe(
        "https://example.com/bug.png"
      );
      // The update branch refreshes the same columns.
      expect(upsertArg.update.name).toBe("PROJ-7");
      expect(upsertArg.update.externalKey).toBe("PROJ-7");
    });
  });

  describe("Linking to a failure pattern", () => {
    const patternProjectId = 12;
    const linkWrite = {
      where: { signatureId_issueId: { signatureId: 7, issueId: 99 } },
      create: { signatureId: 7, issueId: 99 },
      update: {},
    };

    beforeEach(() => {
      (getServerSession as any).mockResolvedValue(mockSession);
      (baseDb.userIntegrationAuth.findFirst as any).mockResolvedValue(null);
      (baseDb.integration.findUnique as any).mockResolvedValue({
        id: 1,
        authType: "API_KEY",
        status: "ACTIVE",
      });
      mocks.failureSignatureFindFirst.mockResolvedValue({
        projectId: patternProjectId,
      });
      (isProjectAdminFor as any).mockResolvedValue(false);
      (userHasAreaPermission as any).mockResolvedValue(false);
      (baseDb.issue.upsert as any).mockResolvedValue({
        id: 99,
        externalId: "PROJ-1",
        integrationId: 1,
      });
      (baseDb.failureSignatureIssue.upsert as any).mockResolvedValue({
        signatureId: 7,
        issueId: 99,
      });
    });

    const expectNothingCreated = () => {
      expect(mockAdapter.createIssue).not.toHaveBeenCalled();
      expect(baseDb.issue.upsert).not.toHaveBeenCalled();
      expect(baseDb.failureSignatureIssue.upsert).not.toHaveBeenCalled();
    };

    it.each(["abc", "2.5"])(
      "returns 400 when failureSignatureId is not an integer (%s)",
      async (failureSignatureId) => {
        const response = await POST(
          createRequest({
            title: "Pattern Issue",
            projectId: "PROJ",
            failureSignatureId,
          }),
          params
        );
        const data = await response.json();

        expect(response.status).toBe(400);
        expect(data.error).toBe("Invalid failure pattern id");
        expectNothingCreated();
      }
    );

    it("returns 404 when the pattern is not found or not visible to the user", async () => {
      mocks.failureSignatureFindFirst.mockResolvedValue(null);

      const response = await POST(
        createRequest({
          title: "Pattern Issue",
          projectId: "PROJ",
          failureSignatureId: "7",
        }),
        params
      );
      const data = await response.json();

      expect(response.status).toBe(404);
      expect(data.error).toBe("Failure pattern not found");
      expect(getEnhancedDb).toHaveBeenCalledWith(mockSession);
      expect(mocks.failureSignatureFindFirst).toHaveBeenCalledWith({
        where: { id: 7 },
        select: { projectId: true },
      });
      expectNothingCreated();
    });

    it("returns 400 when testplanitProjectId differs from the pattern's project", async () => {
      (isProjectAdminFor as any).mockResolvedValue(true);

      const response = await POST(
        createRequest({
          title: "Pattern Issue",
          projectId: "PROJ",
          testplanitProjectId: patternProjectId + 1,
          failureSignatureId: "7",
        }),
        params
      );
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe(
        "The failure pattern belongs to a different project"
      );
      expectNothingCreated();
    });

    it("returns 403 when the user is neither project admin nor holds the FailurePatterns add/edit grant", async () => {
      const response = await POST(
        createRequest({
          title: "Pattern Issue",
          projectId: "PROJ",
          testplanitProjectId: patternProjectId,
          failureSignatureId: "7",
        }),
        params
      );
      const data = await response.json();

      expect(response.status).toBe(403);
      expect(data.error).toBe(
        "You do not have permission to link issues to this failure pattern"
      );
      expect(isProjectAdminFor).toHaveBeenCalledWith(
        "user-1",
        patternProjectId
      );
      expect(userHasAreaPermission).toHaveBeenCalledWith(
        "user-1",
        patternProjectId,
        "FailurePatterns",
        "canAddEdit"
      );
      expectNothingCreated();
    });

    it("links the created issue to the pattern for a project admin", async () => {
      (isProjectAdminFor as any).mockResolvedValue(true);

      const response = await POST(
        createRequest({
          title: "Pattern Issue",
          projectId: "PROJ",
          testplanitProjectId: patternProjectId,
          failureSignatureId: "7",
        }),
        params
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.internalId).toBe(99);
      expect(mockAdapter.createIssue).toHaveBeenCalledOnce();
      expect(baseDb.issue.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({ projectId: patternProjectId }),
        })
      );
      expect(baseDb.failureSignatureIssue.upsert).toHaveBeenCalledWith(
        linkWrite
      );
    });

    it("links the created issue to the pattern for a user with the FailurePatterns grant", async () => {
      (userHasAreaPermission as any).mockResolvedValue(true);

      const response = await POST(
        createRequest({
          title: "Pattern Issue",
          projectId: "PROJ",
          testplanitProjectId: patternProjectId,
          failureSignatureId: "7",
        }),
        params
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.internalId).toBe(99);
      expect(userHasAreaPermission).toHaveBeenCalledWith(
        "user-1",
        patternProjectId,
        "FailurePatterns",
        "canAddEdit"
      );
      expect(mockAdapter.createIssue).toHaveBeenCalledOnce();
      expect(baseDb.failureSignatureIssue.upsert).toHaveBeenCalledWith(
        linkWrite
      );
    });

    it("creates the Issue under the pattern's project when testplanitProjectId is omitted", async () => {
      (isProjectAdminFor as any).mockResolvedValue(true);

      const response = await POST(
        createRequest({
          title: "Pattern Issue",
          projectId: "PROJ",
          failureSignatureId: "7",
        }),
        params
      );

      expect(response.status).toBe(200);
      const upsertArg = (baseDb.issue.upsert as any).mock.calls[0][0];
      expect(upsertArg.create.projectId).toBe(patternProjectId);
      expect(baseDb.failureSignatureIssue.upsert).toHaveBeenCalledWith(
        linkWrite
      );
    });
  });

  describe("Project and permission", () => {
    beforeEach(() => {
      (getServerSession as any).mockResolvedValue(mockSession);
      (baseDb.userIntegrationAuth.findFirst as any).mockResolvedValue(null);
      (baseDb.integration.findUnique as any).mockResolvedValue({
        id: 1,
        authType: "API_KEY",
        status: "ACTIVE",
      });
      (baseDb.issue.upsert as any).mockResolvedValue({ id: 99 });
    });

    const expectNothingCreated = () => {
      expect(mockAdapter.createIssue).not.toHaveBeenCalled();
      expect(baseDb.issue.upsert).not.toHaveBeenCalled();
    };

    it("refuses an external project the project does not link, before anything is created", async () => {
      (linkedExternalProjectNames as any).mockResolvedValue(null);
      const response = await POST(
        createRequest({
          title: "T",
          projectId: "repo",
          externalProjectId: "other/repo",
        }),
        params
      );
      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({
        error: "This external project is not linked to a project you can open.",
      });
      expect(linkedExternalProjectNames).toHaveBeenCalledWith(100, 1, [
        "repo",
        "other/repo",
      ]);
      expectNothingCreated();
    });

    it("creates in the linked repository when the request names it without its owner", async () => {
      (linkedExternalProjectNames as any).mockResolvedValue(["acme/repo"]);
      const response = await POST(
        createRequest({ title: "T", projectId: "repo" }),
        params
      );
      expect(response.status).toBe(200);
      expect(mockAdapter.createIssue).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: "repo",
          externalProjectId: "acme/repo",
        })
      );
    });

    it("keeps the external project id the request gives", async () => {
      (linkedExternalProjectNames as any).mockResolvedValue([
        "acme/repo",
        "partner/repo",
      ]);
      const response = await POST(
        createRequest({
          title: "T",
          projectId: "repo",
          externalProjectId: "partner/repo",
        }),
        params
      );
      expect(response.status).toBe(200);
      expect(mockAdapter.createIssue).toHaveBeenCalledWith(
        expect.objectContaining({ externalProjectId: "partner/repo" })
      );
    });

    it("does not hold a system admin to the linked external projects", async () => {
      (getServerSession as any).mockResolvedValue({
        user: { ...mockSession.user, access: "ADMIN" },
      });
      (linkedExternalProjectNames as any).mockResolvedValue(null);
      const response = await POST(
        createRequest({ title: "T", projectId: "OTHER" }),
        params
      );
      expect(response.status).toBe(200);
      expect(linkedExternalProjectNames).not.toHaveBeenCalled();
    });

    it("leaves an issue created on the user's own authorization to the tracker", async () => {
      (baseDb.userIntegrationAuth.findFirst as any).mockResolvedValue({
        id: 10,
        userId: "user-1",
        integrationId: 1,
        isActive: true,
        accessToken: "oauth-token",
        integration: {
          id: 1,
          provider: "JIRA",
          authType: "OAUTH2",
          status: "ACTIVE",
        },
      });
      (linkedExternalProjectNames as any).mockResolvedValue(null);
      const response = await POST(
        createRequest({ title: "T", projectId: "OTHER" }),
        params
      );
      expect(response.status).toBe(200);
      expect(linkedExternalProjectNames).not.toHaveBeenCalled();
    });

    it("asks for the TestPlanIt project when nothing names one", async () => {
      const response = await POST(
        createRequest({
          title: "T",
          projectId: "PROJ",
          testplanitProjectId: undefined,
        }),
        params
      );
      expect(response.status).toBe(400);
      expectNothingCreated();
    });

    it("refuses a user who cannot open the project", async () => {
      (userHasProjectAccess as any).mockResolvedValue(false);
      const response = await POST(
        createRequest({ title: "T", projectId: "PROJ" }),
        params
      );
      expect(response.status).toBe(403);
      expect(userHasProjectAccess).toHaveBeenCalledWith(mockSession.user, 100);
      expectNothingCreated();
    });

    it("refuses a user without Add/Edit on Issues, before anything reaches the tracker", async () => {
      issueAccess.mayEdit = false;
      const response = await POST(
        createRequest({ title: "T", projectId: "PROJ" }),
        params
      );
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        error:
          "You do not have permission to add or edit issues in this project.",
      });
      expectNothingCreated();
    });

    it("refuses an integration that is not the project's active tracker", async () => {
      (baseDb.projectIntegration.findFirst as any).mockResolvedValue(null);
      const response = await POST(
        createRequest({ title: "T", projectId: "PROJ" }),
        params
      );
      expect(response.status).toBe(400);
      expect(baseDb.projectIntegration.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { projectId: 100, integrationId: 1, isActive: true },
        })
      );
      expectNothingCreated();
    });

    it("refuses linked items from another project than the one named", async () => {
      (baseDb.repositoryCases.findFirst as any).mockResolvedValue({
        projectId: 200,
      });
      const response = await POST(
        createRequest({ title: "T", projectId: "PROJ", testCaseId: "42" }),
        params
      );
      expect(response.status).toBe(400);
      expectNothingCreated();
    });

    it("answers 404 for a linked item that is missing or in the trash", async () => {
      (baseDb.testRuns.findFirst as any).mockResolvedValue(null);
      const response = await POST(
        createRequest({ title: "T", projectId: "PROJ", testRunId: "7" }),
        params
      );
      expect(response.status).toBe(404);
      expect(baseDb.testRuns.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 7, isDeleted: false } })
      );
      expectNothingCreated();
    });

    it.each([
      [
        "testCaseId",
        "repositoryCases",
        "TestCaseRepository",
        { projectId: 100 },
      ],
      ["testRunId", "testRuns", "TestRuns", { projectId: 100 }],
      ["sessionId", "sessions", "Sessions", { projectId: 100 }],
      [
        "testRunResultId",
        "testRunResults",
        "TestRunResults",
        { testRun: { projectId: 100 } },
      ],
      [
        "testRunStepResultId",
        "testRunStepResults",
        "TestRunResults",
        { testRunResult: { testRun: { projectId: 100 } } },
      ],
    ])(
      "linking a %s needs Add/Edit on its area",
      async (field, model, area, row) => {
        (baseDb as any)[model].findFirst.mockResolvedValue(row);
        (userHasAreaPermission as any).mockResolvedValue(false);

        const response = await POST(
          createRequest({ title: "T", projectId: "PROJ", [field]: "3" }),
          params
        );

        expect(response.status).toBe(403);
        expect(userHasAreaPermission).toHaveBeenCalledWith(
          "user-1",
          100,
          area,
          "canAddEdit"
        );
        expectNothingCreated();
      }
    );

    it.each([
      [
        "a test run",
        "testRunId",
        "testRuns",
        (isDeleted: boolean) => ({ isDeleted, projectId: 100 }),
      ],
      [
        "a session",
        "sessionId",
        "sessions",
        (isDeleted: boolean) => ({ isDeleted, projectId: 100 }),
      ],
      [
        "a result of a test run",
        "testRunResultId",
        "testRunResults",
        (isDeleted: boolean) => ({
          isDeleted: false,
          testRun: { isDeleted, projectId: 100 },
        }),
      ],
      [
        "a step result of a test run",
        "testRunStepResultId",
        "testRunStepResults",
        (isDeleted: boolean) => ({
          isDeleted: false,
          testRunResult: {
            isDeleted: false,
            testRun: { isDeleted, projectId: 100 },
          },
        }),
      ],
    ])(
      "links %s, and answers 404 once the run or session is in the trash",
      async (_what, field, model, stored) => {
        const send = (isDeleted: boolean) => {
          const row = { id: 3, ...stored(isDeleted) };
          (baseDb as any)[model].findFirst.mockImplementation(
            async ({ where }: any) => (matches(row, where) ? row : null)
          );
          return POST(
            createRequest({ title: "T", projectId: "PROJ", [field]: "3" }),
            params
          );
        };

        const refused = await send(true);
        expect(refused.status).toBe(404);
        expect(await refused.json()).toEqual({
          error: "Linked item not found",
        });
        expectNothingCreated();

        expect((await send(false)).status).toBe(200);
      }
    );

    it("takes the project from the linked item when the request names none", async () => {
      (baseDb.sessions.findFirst as any).mockResolvedValue({ projectId: 300 });
      const response = await POST(
        createRequest({
          title: "T",
          projectId: "PROJ",
          sessionId: "3",
          testplanitProjectId: undefined,
        }),
        params
      );
      expect(response.status).toBe(200);
      expect(userHasProjectAccess).toHaveBeenCalledWith(mockSession.user, 300);
      const upsertArg = (baseDb.issue.upsert as any).mock.calls[0][0];
      expect(upsertArg.create.projectId).toBe(300);
    });
  });

  describe("Error handling", () => {
    const REAUTH_URL =
      "/api/integrations/oauth/jira/auth?integrationId=1&returnUrl=%2Fintegrations%2Fauth-complete";

    const useApiKeyIntegration = () => {
      (getServerSession as any).mockResolvedValue(mockSession);
      (baseDb.userIntegrationAuth.findFirst as any).mockResolvedValue(null);
      (baseDb.integration.findUnique as any).mockResolvedValue({
        id: 1,
        provider: "JIRA",
        authType: "API_KEY",
        status: "ACTIVE",
      });
    };

    const useOAuthIntegration = (needsReauthAt: Date | null = null) => {
      (getServerSession as any).mockResolvedValue(mockSession);
      (baseDb.userIntegrationAuth.findFirst as any).mockResolvedValue({
        id: 10,
        userId: "user-1",
        integrationId: 1,
        isActive: true,
        accessToken: "oauth-token",
        needsReauthAt,
        integration: {
          id: 1,
          provider: "JIRA",
          authType: "OAUTH2",
          status: "ACTIVE",
        },
      });
    };

    const post = () =>
      POST(
        createRequest({ title: "Failing Issue", projectId: "PROJ" }),
        params
      );

    beforeEach(() => {
      vi.spyOn(console, "error").mockImplementation(() => {});
    });

    it("returns 500 when adapter createIssue throws", async () => {
      useApiKeyIntegration();
      mockAdapter.createIssue.mockRejectedValue(
        new Error("External service error")
      );

      const response = await post();
      const data = await response.json();

      expect(response.status).toBe(500);
      expect(data.error).toContain("Failed to create issue");
      expect(data.details).toBe("External service error");
    });

    it("returns 500 when adapter cannot be initialized", async () => {
      useApiKeyIntegration();
      (IntegrationManager.getInstance as any).mockReturnValue({
        getAdapter: vi.fn().mockResolvedValue(null),
      });

      const response = await post();
      const data = await response.json();

      expect(response.status).toBe(500);
      expect(data.error).toContain("adapter");
    });

    it("prompts the caller to reconnect when their refresh token is dead", async () => {
      useOAuthIntegration();
      (IntegrationManager.getInstance as any).mockReturnValue({
        getAdapter: vi
          .fn()
          .mockRejectedValue(
            new RefreshTokenRevokedError(
              "JIRA",
              '{"error":"unauthorized_client","error_description":"refresh_token is invalid"}'
            )
          ),
      });

      const response = await post();
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.requiresAuth).toBe(true);
      expect(data.authUrl).toBe(REAUTH_URL);
      expect(data.kind).toBe("auth");
      expect(data.error).not.toContain("refresh_token is invalid");
    });

    it("prompts the caller to reconnect when the tracker rejects their OAuth token", async () => {
      useOAuthIntegration();
      mockAdapter.createIssue.mockRejectedValue(
        new Error('HTTP 401: {"message":"Unauthorized"}')
      );

      const response = await post();
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.requiresAuth).toBe(true);
      expect(data.authUrl).toBe(REAUTH_URL);
    });

    it("prompts a caller flagged for re-authorization without building the adapter", async () => {
      useOAuthIntegration(new Date());
      const getAdapter = vi.fn();
      (IntegrationManager.getInstance as any).mockReturnValue({ getAdapter });

      const response = await post();
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.requiresAuth).toBe(true);
      expect(data.authUrl).toBe(REAUTH_URL);
      expect(getAdapter).not.toHaveBeenCalled();
    });

    it("does not offer re-authorization when an API-key credential is rejected", async () => {
      useApiKeyIntegration();
      mockAdapter.createIssue.mockRejectedValue(
        new Error('HTTP 401: {"message":"Unauthorized"}')
      );

      const response = await post();
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.kind).toBe("auth");
      expect(data.error).toContain("Jira rejected the credentials");
      expect(data.authUrl).toBeUndefined();
      expect(data.requiresAuth).toBeUndefined();
    });

    it.each([
      [
        400,
        'HTTP 400: {"errors":{"customfield_10020":"Sprint is required."}}',
        "Sprint is required.",
      ],
      [
        403,
        'HTTP 403: {"errorMessages":["You do not have permission to create issues in this project."]}',
        "permission to create issues",
      ],
      [
        400,
        'HTTP 404: {"errorMessages":["No project could be found with key \'PROJ\'."]}',
        "No project could be found",
      ],
    ])(
      "keeps the tracker's own message when it refuses the issue (%i)",
      async (expectedStatus, message, detail) => {
        useApiKeyIntegration();
        mockAdapter.createIssue.mockRejectedValue(new Error(message));

        const response = await post();
        const data = await response.json();

        expect(response.status).toBe(expectedStatus);
        expect(data.error).toBe("Failed to create issue");
        expect(data.details).toContain(detail);
      }
    );

    it("gives the tracker's reason without the HTTP status and JSON around it", async () => {
      useApiKeyIntegration();
      mockAdapter.createIssue.mockRejectedValue(
        new Error(
          'HTTP 400: {"message":"Description not specified","code":11,"localized":"A necessary field \\"description\\" was empty. Please recheck your inputs."}'
        )
      );

      const response = await post();
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.details).toBe(
        'A necessary field "description" was empty. Please recheck your inputs.'
      );
    });

    it("answers with the adapter's own typed message when building it fails", async () => {
      useApiKeyIntegration();
      (IntegrationManager.getInstance as any).mockReturnValue({
        getAdapter: vi
          .fn()
          .mockRejectedValue(integrationErrorFromStatus("JIRA", 404)),
      });

      const response = await post();
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.kind).toBe("not_found");
      expect(data.error).toContain("Check the site URL");
    });

    it("reports a failing tracker as a 4xx that names it", async () => {
      useApiKeyIntegration();
      mockAdapter.createIssue.mockRejectedValue(
        new Error("HTTP 503: upstream connect error")
      );

      const response = await post();
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.kind).toBe("upstream");
      expect(data.error).toContain("Jira returned a server error (503)");
      expect(data.details).toBeUndefined();
    });
  });
});
