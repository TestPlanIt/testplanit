// Permission checks on the Magic Select routes: the count and the job both
// refuse a project the user cannot open, read only the linked issues the user
// may read, and only the user who started a job sees its result.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  userHasProjectAccess: vi.fn(),
  readableIssueIds: vi.fn(),
  queueAdd: vi.fn(),
  getJob: vi.fn(),
  caseCount: vi.fn(),
  issueFindMany: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/multiTenantDb", () => ({
  getCurrentTenantId: () => null,
  isMultiTenantMode: () => false,
}));
vi.mock("~/lib/queues", () => ({
  getMagicSelectQueue: () => ({ add: mocks.queueAdd, getJob: mocks.getJob }),
}));
vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: mocks.userHasProjectAccess,
  readableIssueIds: mocks.readableIssueIds,
}));
vi.mock("@/lib/db", () => ({
  baseDb: {
    repositoryCases: { count: mocks.caseCount },
    issue: { findMany: mocks.issueFindMany },
  },
}));
vi.mock("~/services/elasticsearchService", () => ({
  getElasticsearchClient: () => null,
  getRepositoryCaseIndexName: () => "cases",
}));

import { POST as count } from "./route";
import { GET as status } from "./status/[jobId]/route";
import { POST as submit } from "./submit/route";

const post = (body: unknown) =>
  new NextRequest("http://localhost/api/llm/magic-select-cases", {
    method: "POST",
    body: JSON.stringify(body),
  });

const body = {
  projectId: 3,
  testRunMetadata: {
    name: "Checkout regression",
    description: null,
    docs: null,
    linkedIssueIds: [11, 12],
  },
};

describe("Magic Select route permissions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerSession.mockResolvedValue({ user: { id: "u1" } });
    mocks.userHasProjectAccess.mockResolvedValue(true);
    mocks.readableIssueIds.mockResolvedValue([11]);
    mocks.queueAdd.mockResolvedValue({ id: "job-1" });
    mocks.caseCount.mockResolvedValue(4);
    mocks.issueFindMany.mockResolvedValue([]);
  });

  describe("count", () => {
    it("answers 404 and reads nothing from a project the user cannot open", async () => {
      mocks.userHasProjectAccess.mockResolvedValue(false);
      const response = await count(post({ ...body, countOnly: true }));
      expect(response.status).toBe(404);
      expect(mocks.userHasProjectAccess).toHaveBeenCalledWith({ id: "u1" }, 3);
      expect(mocks.caseCount).not.toHaveBeenCalled();
      expect(mocks.issueFindMany).not.toHaveBeenCalled();
    });

    it("reads only the linked issues the user may read", async () => {
      const response = await count(post({ ...body, countOnly: true }));
      expect(response.status).toBe(200);
      expect(mocks.readableIssueIds).toHaveBeenCalledWith(
        { id: "u1" },
        [11, 12]
      );
      expect(mocks.issueFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: { in: [11] }, isDeleted: false },
        })
      );
    });

    it("reads no issue when none of the linked ones is readable", async () => {
      mocks.readableIssueIds.mockResolvedValue([]);
      const response = await count(post({ ...body, countOnly: true }));
      expect(response.status).toBe(200);
      expect(mocks.issueFindMany).not.toHaveBeenCalled();
    });
  });

  describe("submit", () => {
    it("answers 404 and queues nothing for a project the user cannot open", async () => {
      mocks.userHasProjectAccess.mockResolvedValue(false);
      const response = await submit(post(body));
      expect(response.status).toBe(404);
      expect(mocks.userHasProjectAccess).toHaveBeenCalledWith({ id: "u1" }, 3);
      expect(mocks.readableIssueIds).not.toHaveBeenCalled();
      expect(mocks.queueAdd).not.toHaveBeenCalled();
    });

    it("queues the job with only the linked issues the user may read", async () => {
      const response = await submit(
        post({ ...body, clarification: "payments only", excludeCaseIds: [7] })
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ jobId: "job-1" });
      expect(mocks.queueAdd).toHaveBeenCalledWith("select-cases", {
        projectId: 3,
        testRunMetadata: { ...body.testRunMetadata, linkedIssueIds: [11] },
        clarification: "payments only",
        excludeCaseIds: [7],
        userId: "u1",
        tenantId: null,
      });
    });

    it("still validates the body first", async () => {
      const response = await submit(post({ projectId: 3 }));
      expect(response.status).toBe(400);
      expect(mocks.userHasProjectAccess).not.toHaveBeenCalled();
    });

    it("answers 401 without a session", async () => {
      mocks.getServerSession.mockResolvedValue(null);
      const response = await submit(post(body));
      expect(response.status).toBe(401);
      expect(mocks.userHasProjectAccess).not.toHaveBeenCalled();
    });
  });

  describe("status", () => {
    const params = { params: Promise.resolve({ jobId: "job-1" }) };

    it("hides another user's job", async () => {
      const getState = vi.fn(async () => "completed");
      mocks.getJob.mockResolvedValue({
        id: "job-1",
        data: { userId: "someone-else", projectId: 9 },
        getState,
        returnvalue: { suggestedCaseIds: [1, 2], reasoning: "Secret cases" },
      });
      const response = await status(new Request("http://x"), params);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "Job not found" });
      expect(getState).not.toHaveBeenCalled();
    });

    it("answers a missing job the same way", async () => {
      mocks.getJob.mockResolvedValue(undefined);
      const response = await status(new Request("http://x"), params);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "Job not found" });
    });

    it("shows the job to the user who started it", async () => {
      mocks.getJob.mockResolvedValue({
        id: "job-1",
        data: { userId: "u1", projectId: 3 },
        getState: vi.fn(async () => "completed"),
        returnvalue: JSON.stringify({ suggestedCaseIds: [5], reasoning: "ok" }),
      });
      const response = await status(new Request("http://x"), params);
      expect(response.status).toBe(200);
      const json = await response.json();
      expect(json.state).toBe("completed");
      expect(json.result).toEqual({ suggestedCaseIds: [5], reasoning: "ok" });
    });
  });
});
