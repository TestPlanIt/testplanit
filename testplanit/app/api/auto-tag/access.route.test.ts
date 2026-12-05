// Permission checks on the auto-tag routes: submit and apply refuse items the
// user cannot edit before anything is queued or written, and only the user
// who started a job sees it.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  checkAutoTagAccess: vi.fn(),
  queueAdd: vi.fn(),
  getJob: vi.fn(),
  tagsFindMany: vi.fn(),
  runFindMany: vi.fn(),
  auditedTransaction: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: unknown) => handler,
}));
vi.mock("~/lib/auditContext", () => ({ updateAuditContext: vi.fn() }));
vi.mock("@/lib/multiTenantDb", () => ({
  getCurrentTenantId: () => null,
  isMultiTenantMode: () => false,
}));
vi.mock("~/lib/queues", () => ({
  getAutoTagQueue: () => ({ add: mocks.queueAdd, getJob: mocks.getJob }),
}));
vi.mock("~/lib/services/autoTagAccess", () => ({
  checkAutoTagAccess: mocks.checkAutoTagAccess,
}));
vi.mock("~/lib/db", () => ({
  baseDb: {
    tags: { findMany: mocks.tagsFindMany },
    testRuns: { findMany: mocks.runFindMany },
  },
}));
vi.mock("~/lib/audit/auditedTransaction", () => ({
  auditedTransaction: mocks.auditedTransaction,
}));

import { POST as apply } from "./apply/route";
import { GET as status } from "./status/[jobId]/route";
import { POST as submit } from "./submit/route";

const post = (body: unknown) =>
  new NextRequest("http://localhost/api/auto-tag", {
    method: "POST",
    body: JSON.stringify(body),
  });

describe("auto-tag route permissions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerSession.mockResolvedValue({ user: { id: "u1" } });
    mocks.queueAdd.mockResolvedValue({ id: "job-1" });
  });

  describe("submit", () => {
    const body = {
      entityIds: [4, 5],
      entityType: "session",
      projectId: 3,
    };

    it("checks every item against the named project", async () => {
      mocks.checkAutoTagAccess.mockResolvedValue("ok");
      const response = await submit(post(body));
      expect(response.status).toBe(200);
      expect(mocks.checkAutoTagAccess).toHaveBeenCalledWith(
        "u1",
        [
          { entityType: "session", entityId: 4 },
          { entityType: "session", entityId: 5 },
        ],
        3
      );
    });

    it.each([
      ["not_found", 404],
      ["forbidden", 403],
    ])("answers %s with %s and queues nothing", async (answer, code) => {
      mocks.checkAutoTagAccess.mockResolvedValue(answer);
      const response = await submit(post(body));
      expect(response.status).toBe(code);
      expect(mocks.queueAdd).not.toHaveBeenCalled();
    });

    it("still validates the body first", async () => {
      const response = await submit(post({ entityType: "session" }));
      expect(response.status).toBe(400);
      expect(mocks.checkAutoTagAccess).not.toHaveBeenCalled();
    });
  });

  describe("apply", () => {
    const suggestions = [
      { entityId: 1, entityType: "repositoryCase", tagName: "smoke" },
      { entityId: 2, entityType: "testRun", tagName: "smoke" },
    ];

    it.each([
      ["not_found", 400],
      ["forbidden", 403],
    ])(
      "answers %s with %s before any tag is looked up or created",
      async (answer, code) => {
        mocks.checkAutoTagAccess.mockResolvedValue(answer);
        const response = await apply(post({ suggestions }));
        expect(response.status).toBe(code);
        expect(mocks.checkAutoTagAccess).toHaveBeenCalledWith(
          "u1",
          suggestions
        );
        expect(mocks.tagsFindMany).not.toHaveBeenCalled();
      }
    );
  });

  // The route writes through the unrestricted client, so the completed-run
  // lock in the access rules does not reach it.
  describe("apply, to a completed test run", () => {
    const sessionSuggestion = {
      entityId: 4,
      entityType: "session",
      tagName: "smoke",
    };
    const completedRunSuggestion = {
      entityId: 9,
      entityType: "testRun",
      tagName: "smoke",
    };

    beforeEach(() => {
      mocks.checkAutoTagAccess.mockResolvedValue("ok");
      mocks.runFindMany.mockResolvedValue([{ id: 9 }]);
      mocks.tagsFindMany.mockResolvedValue([{ id: 31, name: "smoke" }]);
    });

    it("leaves the run out and applies the rest", async () => {
      const sessionUpdate = vi.fn();
      const runUpdate = vi.fn();
      mocks.auditedTransaction.mockImplementation(async (work) =>
        work({
          sessions: { update: sessionUpdate },
          testRuns: { update: runUpdate },
        })
      );

      const response = await apply(
        post({ suggestions: [completedRunSuggestion, sessionSuggestion] })
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        applied: 1,
        tagsCreated: 0,
        tagsReused: 1,
      });
      expect(mocks.runFindMany).toHaveBeenCalledWith({
        where: { id: { in: [9] }, isCompleted: true },
        select: { id: true },
      });
      expect(runUpdate).not.toHaveBeenCalled();
      expect(sessionUpdate).toHaveBeenCalledWith({
        where: { id: 4 },
        data: { tags: { connect: [{ id: 31 }] } },
      });
    });

    it("creates no tag when nothing but completed runs was sent", async () => {
      const response = await apply(
        post({ suggestions: [completedRunSuggestion] })
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        applied: 0,
        tagsCreated: 0,
        tagsReused: 0,
      });
      expect(mocks.tagsFindMany).not.toHaveBeenCalled();
      expect(mocks.auditedTransaction).not.toHaveBeenCalled();
    });
  });

  describe("status", () => {
    const params = { params: Promise.resolve({ jobId: "job-1" }) };

    it("hides another user's job", async () => {
      mocks.getJob.mockResolvedValue({
        id: "job-1",
        data: { userId: "someone-else" },
        getState: vi.fn(async () => "completed"),
        returnvalue: { suggestions: [{ entityName: "Secret case" }] },
      });
      const response = await status(new Request("http://x"), params);
      expect(response.status).toBe(404);
    });

    it("shows the job to the user who started it", async () => {
      mocks.getJob.mockResolvedValue({
        id: "job-1",
        data: { userId: "u1" },
        getState: vi.fn(async () => "active"),
        progress: { analyzed: 1, total: 2 },
      });
      const response = await status(new Request("http://x"), params);
      expect(response.status).toBe(200);
      expect((await response.json()).state).toBe("active");
    });
  });
});
