import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  resolveViewerProjectScope: vi.fn(),
  userCanAddEditArea: vi.fn(),
  userMayLinkIssues: vi.fn(),
  issuesOfOtherProjects: vi.fn(),
  projectFindFirst: vi.fn(),
  caseFieldsFindMany: vi.fn(),
  auditedTransaction: vi.fn(),
  applyBulkCaseEdit: vi.fn(),
  auditBulkUpdate: vi.fn(),
  syncCases: vi.fn(),
  syncIssue: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: unknown) => handler,
}));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));
vi.mock("~/lib/db", () => ({
  baseDb: {
    projects: { findFirst: mocks.projectFindFirst },
    caseFields: { findMany: mocks.caseFieldsFindMany },
  },
}));
// The projects the caller can open: null for a system admin, else their ids.
vi.mock("~/lib/authContext", () => ({
  resolveViewerProjectScope: mocks.resolveViewerProjectScope,
}));
vi.mock("~/lib/services/projectPermissions", () => ({
  userCanAddEditArea: mocks.userCanAddEditArea,
}));
vi.mock("~/lib/services/issueAccess", () => ({
  userMayLinkIssues: mocks.userMayLinkIssues,
  issuesOfOtherProjects: mocks.issuesOfOtherProjects,
}));
vi.mock("~/lib/audit/auditedTransaction", () => ({
  auditedTransaction: mocks.auditedTransaction,
}));
vi.mock("~/lib/services/bulkCaseEdit", () => {
  class BulkEditCasesNotFoundError extends Error {
    constructor() {
      super("Some cases not found or do not belong to this project");
    }
  }
  return {
    applyBulkCaseEdit: mocks.applyBulkCaseEdit,
    BulkEditCasesNotFoundError,
  };
});
vi.mock("~/lib/services/auditLog", () => ({
  auditBulkUpdate: mocks.auditBulkUpdate,
}));
vi.mock("~/lib/multiTenantDb", () => ({
  getCurrentTenantId: () => "tenant-a",
}));
vi.mock("~/services/repositoryCaseSync", () => ({
  syncRepositoryCasesInChunks: mocks.syncCases,
}));
vi.mock("~/services/issueSearch", () => ({
  syncIssueToElasticsearch: mocks.syncIssue,
}));

import { BulkEditCasesNotFoundError } from "~/lib/services/bulkCaseEdit";
import { AlreadyPendingError, ReviewGateError } from "~/lib/utils/errors";
import { ApplicationArea } from "~/zenstack/models";
import { POST } from "./route";

const post = (body: unknown, projectId = "7") =>
  (POST as any)(
    new NextRequest(
      `http://localhost/api/projects/${projectId}/cases/bulk-edit`,
      {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
      }
    ),
    { params: Promise.resolve({ projectId }) }
  );

const TX = { name: "transaction client" };
const result = {
  casesUpdated: 2,
  versionsCreated: 2,
  customFieldsUpdated: 0,
  stepsUpdated: 0,
};

describe("POST /api/projects/[projectId]/cases/bulk-edit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerSession.mockResolvedValue({
      user: { id: "user-1", access: "USER" },
    });
    mocks.resolveViewerProjectScope.mockResolvedValue([7]);
    mocks.projectFindFirst.mockResolvedValue({ id: 7 });
    mocks.caseFieldsFindMany.mockResolvedValue([]);
    mocks.userCanAddEditArea.mockResolvedValue(true);
    mocks.userMayLinkIssues.mockResolvedValue(true);
    mocks.issuesOfOtherProjects.mockResolvedValue([]);
    mocks.auditedTransaction.mockImplementation(
      async (fn: (tx: unknown) => unknown) => fn(TX)
    );
    mocks.applyBulkCaseEdit.mockResolvedValue({
      result,
      caseIds: [1, 2],
      issueIds: [],
    });
    mocks.auditBulkUpdate.mockResolvedValue(undefined);
    mocks.syncCases.mockResolvedValue(true);
    mocks.syncIssue.mockResolvedValue(true);
  });

  describe("who may edit", () => {
    it("refuses a caller with no session", async () => {
      mocks.getServerSession.mockResolvedValue(null);

      const response = await post({ caseIds: [1], updates: { state: 2 } });

      expect(response.status).toBe(401);
      expect((await response.json()).error).toBe("Unauthorized");
      expect(mocks.applyBulkCaseEdit).not.toHaveBeenCalled();
    });

    it("refuses a session with no user", async () => {
      mocks.getServerSession.mockResolvedValue({});

      expect((await post({ caseIds: [1], updates: {} })).status).toBe(401);
    });

    it("answers 404 for a project the caller cannot reach", async () => {
      mocks.projectFindFirst.mockResolvedValue(null);

      const response = await post({ caseIds: [1], updates: { state: 2 } });

      expect(response.status).toBe(404);
      expect((await response.json()).error).toBe(
        "Project not found or access denied"
      );
      expect(mocks.applyBulkCaseEdit).not.toHaveBeenCalled();
    });

    it("looks a project up by id alone for an administrator", async () => {
      mocks.getServerSession.mockResolvedValue({
        user: { id: "admin-1", access: "ADMIN" },
      });
      mocks.resolveViewerProjectScope.mockResolvedValue(null);

      await post({ caseIds: [1], updates: { state: 2 } });

      expect(mocks.projectFindFirst).toHaveBeenCalledWith({
        where: { id: 7, isDeleted: false },
      });
    });

    it("lets in a caller whose scope holds the project", async () => {
      const response = await post({ caseIds: [1], updates: { state: 2 } });

      expect(response.status).toBe(200);
      expect(mocks.resolveViewerProjectScope).toHaveBeenCalledWith("user-1");
      expect(mocks.projectFindFirst).toHaveBeenCalledWith({
        where: { id: 7, isDeleted: false },
      });
    });

    it("answers 404 for a project the caller cannot open", async () => {
      mocks.resolveViewerProjectScope.mockResolvedValue([8]);

      const response = await post({ caseIds: [1], updates: { state: 2 } });

      expect(response.status).toBe(404);
      expect((await response.json()).error).toBe(
        "Project not found or access denied"
      );
      expect(mocks.projectFindFirst).not.toHaveBeenCalled();
      expect(mocks.applyBulkCaseEdit).not.toHaveBeenCalled();
    });

    it("refuses a caller without add/edit on the repository", async () => {
      mocks.userCanAddEditArea.mockResolvedValue(false);

      const response = await post({ caseIds: [1], updates: { name: "New" } });

      expect(response.status).toBe(403);
      expect(mocks.userCanAddEditArea).toHaveBeenCalledWith(
        "user-1",
        7,
        ApplicationArea.TestCaseRepository,
        "USER"
      );
      expect(mocks.applyBulkCaseEdit).not.toHaveBeenCalled();
    });

    it("refuses a restricted field to a caller without the restricted-fields permission, naming it", async () => {
      mocks.caseFieldsFindMany.mockResolvedValue([{ displayName: "Secret" }]);
      mocks.userCanAddEditArea.mockImplementation(
        async (_user: string, _project: number, area: string) =>
          area === ApplicationArea.TestCaseRepository
      );

      const response = await post({
        caseIds: [1],
        updates: {},
        customFieldUpdates: [{ fieldId: 9, value: "x", operation: "update" }],
      });

      expect(response.status).toBe(403);
      expect((await response.json()).error).toContain("Secret");
      expect(mocks.caseFieldsFindMany).toHaveBeenCalledWith({
        where: { id: { in: [9] }, isRestricted: true },
        select: { displayName: true },
      });
      expect(mocks.applyBulkCaseEdit).not.toHaveBeenCalled();
    });

    it("refuses an issue link change to a caller who may not edit issues", async () => {
      mocks.userMayLinkIssues.mockResolvedValue(false);

      const response = await post({
        caseIds: [1],
        updates: {
          issues: { connect: [{ id: 5 }], disconnect: [{ id: 6 }] },
        },
      });

      expect(response.status).toBe(403);
      expect(mocks.userMayLinkIssues).toHaveBeenCalledWith("user-1", 7, [5, 6]);
      expect(mocks.applyBulkCaseEdit).not.toHaveBeenCalled();
    });

    it("refuses to attach an issue written for another project", async () => {
      mocks.issuesOfOtherProjects.mockResolvedValue([5]);

      const response = await post({
        caseIds: [1],
        updates: {
          issues: { connect: [{ id: 5 }], disconnect: [{ id: 6 }] },
        },
      });

      expect(response.status).toBe(403);
      expect(mocks.issuesOfOtherProjects).toHaveBeenCalledWith(7, [5]);
      expect(mocks.applyBulkCaseEdit).not.toHaveBeenCalled();
    });

    it("does not ask that of an administrator", async () => {
      mocks.getServerSession.mockResolvedValue({
        user: { id: "admin-1", access: "ADMIN" },
      });
      mocks.resolveViewerProjectScope.mockResolvedValue(null);
      mocks.issuesOfOtherProjects.mockResolvedValue([5]);

      const response = await post({
        caseIds: [1],
        updates: { issues: { connect: [{ id: 5 }] } },
      });

      expect(response.status).toBe(200);
      expect(mocks.issuesOfOtherProjects).not.toHaveBeenCalled();
    });
  });

  describe("what it accepts", () => {
    it("rejects a project id that is not a number", async () => {
      const response = await post({ caseIds: [1], updates: {} }, "abc");

      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("Invalid project ID");
    });

    it.each([
      ["case ids that are not a list", { caseIds: "1,2", updates: {} }],
      ["a case id that is not a number", { caseIds: [1, "2"], updates: {} }],
      ["a case id that is not whole", { caseIds: [1.5], updates: {} }],
      ["an empty name", { caseIds: [1], updates: { name: "" } }],
      ["a missing updates object", { caseIds: [1] }],
      [
        "an unknown field operation",
        {
          caseIds: [1],
          updates: {},
          customFieldUpdates: [{ fieldId: 9, operation: "upsert" }],
        },
      ],
    ])("rejects %s", async (_label, body) => {
      const response = await post(body);

      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("Invalid request data");
      expect(mocks.applyBulkCaseEdit).not.toHaveBeenCalled();
    });

    it("rejects more than 50,000 cases", async () => {
      const response = await post({
        caseIds: Array.from({ length: 50001 }, (_, i) => i + 1),
        updates: { estimate: 5 },
      });

      expect(response.status).toBe(400);
      expect(mocks.applyBulkCaseEdit).not.toHaveBeenCalled();
    });

    it("accepts a field update that carries no value", async () => {
      const response = await post({
        caseIds: [1],
        updates: {},
        customFieldUpdates: [{ fieldId: 9, operation: "delete" }],
      });

      expect(response.status).toBe(200);
    });
  });

  describe("the edit", () => {
    it("applies the whole request in one transaction, as the acting user", async () => {
      const body = {
        caseIds: [1, 2],
        updates: {
          state: 14,
          tags: { connect: [{ id: 30 }] },
        },
        customFieldUpdates: [{ fieldId: 9, value: 145, operation: "update" }],
        stepsUpdates: {
          operation: "search-replace",
          searchPattern: "a",
          replacePattern: "b",
        },
        createVersions: false,
      };

      const response = await post(body);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ success: true, result });
      expect(mocks.auditedTransaction).toHaveBeenCalledTimes(1);
      expect(mocks.applyBulkCaseEdit).toHaveBeenCalledTimes(1);
      expect(mocks.applyBulkCaseEdit).toHaveBeenCalledWith(TX, {
        projectId: 7,
        ...body,
        userId: "user-1",
        userAccess: "USER",
      });
    });

    it("writes versions unless the request switches them off", async () => {
      await post({ caseIds: [1], updates: { estimate: 5 } });

      expect(mocks.applyBulkCaseEdit.mock.calls[0][1].createVersions).toBe(
        true
      );
    });

    it("answers 400 when a named case is not a live case of the project", async () => {
      mocks.applyBulkCaseEdit.mockRejectedValue(
        new BulkEditCasesNotFoundError()
      );

      const response = await post({ caseIds: [1, 99], updates: { state: 2 } });

      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe(
        "Some cases not found or do not belong to this project"
      );
      expect(mocks.auditBulkUpdate).not.toHaveBeenCalled();
      expect(mocks.syncCases).not.toHaveBeenCalled();
    });

    it("answers 403 with the blocked transition when a review is required", async () => {
      mocks.applyBulkCaseEdit.mockRejectedValue(
        new ReviewGateError("REVIEW_REQUIRED", "CASE", 2, 14, 12)
      );

      const response = await post({ caseIds: [1, 2], updates: { state: 14 } });

      expect(response.status).toBe(403);
      expect((await response.json()).error).toEqual({
        code: "REVIEW_REQUIRED",
        entityType: "CASE",
        entityId: 2,
        toStateId: 14,
      });
    });

    it("answers 409 when a review is already pending", async () => {
      mocks.applyBulkCaseEdit.mockRejectedValue(
        new AlreadyPendingError("CASE", 1, "existing-request-id")
      );

      const response = await post({ caseIds: [1], updates: { state: 14 } });

      expect(response.status).toBe(409);
      expect((await response.json()).error).toEqual({
        code: "PENDING_REVIEW_EXISTS",
      });
    });

    it("answers 500 when the transaction fails for any other reason", async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      mocks.applyBulkCaseEdit.mockRejectedValue(new Error("deadlock"));

      const response = await post({ caseIds: [1], updates: { state: 14 } });

      expect(response.status).toBe(500);
      expect((await response.json()).error).toBe("Failed to perform bulk edit");
      logged.mockRestore();
    });
  });

  describe("after the edit commits", () => {
    it("records one audit entry for the edit", async () => {
      await post({ caseIds: [1, 2], updates: { estimate: 5 } });

      expect(mocks.auditBulkUpdate).toHaveBeenCalledWith(
        "RepositoryCases",
        2,
        { caseIds: [1, 2] },
        7
      );
    });

    it("records no audit entry when no case changed", async () => {
      mocks.applyBulkCaseEdit.mockResolvedValue({
        result: { ...result, casesUpdated: 0 },
        caseIds: [],
        issueIds: [],
      });

      await post({ caseIds: [], updates: { estimate: 5 } });

      expect(mocks.auditBulkUpdate).not.toHaveBeenCalled();
      expect(mocks.syncCases).not.toHaveBeenCalled();
    });

    it("brings the search documents of the cases and of the linked issues up to date", async () => {
      mocks.applyBulkCaseEdit.mockResolvedValue({
        result,
        caseIds: [1, 2],
        issueIds: [5, 6],
      });

      await post({
        caseIds: [1, 2],
        updates: { issues: { connect: [{ id: 5 }], disconnect: [{ id: 6 }] } },
      });

      expect(mocks.syncCases).toHaveBeenCalledTimes(1);
      expect(mocks.syncCases).toHaveBeenCalledWith([1, 2], "tenant-a");
      expect(mocks.syncIssue.mock.calls).toEqual([
        [5, undefined, "tenant-a"],
        [6, undefined, "tenant-a"],
      ]);
    });

    it("answers without waiting for the search index, and survives its failure", async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      mocks.syncCases.mockRejectedValue(new Error("search is down"));

      const response = await post({
        caseIds: [1, 2],
        updates: { estimate: 5 },
      });

      expect(response.status).toBe(200);
      await Promise.resolve();
      expect(logged).toHaveBeenCalled();
      logged.mockRestore();
    });
  });
});
