// Permission checks on the generate-from-URL routes: a job is started only
// in a project the user can open, and its crawled pages and generated cases
// are read, saved and deleted only by the user who started it.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  userHasProjectAccess: vi.fn(),
  userCanAddEditArea: vi.fn(),
  queueAdd: vi.fn(),
  getJob: vi.fn(),
  getJobs: vi.fn(),
  isMultiTenantMode: vi.fn(),
  getCurrentTenantId: vi.fn(),
  redisGet: vi.fn(),
  redisSet: vi.fn(),
  redisDel: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/multiTenantDb", () => ({
  getCurrentTenantId: mocks.getCurrentTenantId,
  isMultiTenantMode: mocks.isMultiTenantMode,
}));
vi.mock("~/lib/queues", () => ({
  getGenerateFromUrlQueue: () => ({
    add: mocks.queueAdd,
    getJob: mocks.getJob,
    getJobs: mocks.getJobs,
    getBackend: () => ({
      client: Promise.resolve({
        get: mocks.redisGet,
        set: mocks.redisSet,
        del: mocks.redisDel,
      }),
    }),
  }),
}));
vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: mocks.userHasProjectAccess,
}));
vi.mock("~/lib/services/projectPermissions", () => ({
  userCanAddEditArea: mocks.userCanAddEditArea,
}));

import { GET as listJobs } from "./jobs/route";
import { DELETE, GET, PUT } from "./status/[jobId]/route";
import { POST as submit } from "./submit/route";

const params = { params: Promise.resolve({ jobId: "job-1" }) };
const saveRequest = () =>
  new Request("http://x", {
    method: "PUT",
    body: JSON.stringify({ testCases: [{ name: "Planted case" }] }),
  });
const crawlJob = (data: Record<string, unknown>) => ({
  id: "job-1",
  data,
  getState: vi.fn(async () => "completed"),
  returnvalue: { crawlOnly: true, pagesProcessed: 1 },
});

describe("generate-from-URL route permissions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerSession.mockResolvedValue({ user: { id: "u1" } });
    mocks.userHasProjectAccess.mockResolvedValue(true);
    mocks.userCanAddEditArea.mockResolvedValue(true);
    mocks.isMultiTenantMode.mockReturnValue(false);
    mocks.getCurrentTenantId.mockReturnValue(null);
    mocks.queueAdd.mockResolvedValue({ id: "job-1" });
    mocks.redisGet.mockResolvedValue(null);
  });

  describe("submit", () => {
    const post = (body: unknown) =>
      new Request("http://localhost/api/llm/generate-from-url/submit", {
        method: "POST",
        body: JSON.stringify(body),
      });
    const body = { projectId: 3, url: "https://example.com/docs" };

    it("answers 404 and queues nothing for a project the user cannot open", async () => {
      mocks.userHasProjectAccess.mockResolvedValue(false);
      const response = await submit(post(body));
      expect(response.status).toBe(404);
      expect((await response.json()).errorCode).toBe("project_not_found");
      expect(mocks.userHasProjectAccess).toHaveBeenCalledWith({ id: "u1" }, 3);
      expect(mocks.queueAdd).not.toHaveBeenCalled();
    });

    it("answers 403 and queues nothing for a member without Add/Edit on the Test Case Repository", async () => {
      mocks.userCanAddEditArea.mockResolvedValue(false);
      const response = await submit(post(body));
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        error: "Forbidden",
        errorCode: "project_not_found",
      });
      expect(mocks.userCanAddEditArea).toHaveBeenCalledWith(
        "u1",
        3,
        "TestCaseRepository"
      );
      expect(mocks.queueAdd).not.toHaveBeenCalled();
    });

    it("queues the job in a project the user can open", async () => {
      const response = await submit(post(body));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ jobId: "job-1" });
      expect(mocks.queueAdd).toHaveBeenCalledWith(
        "generate-from-url",
        expect.objectContaining({ projectId: 3, userId: "u1" })
      );
    });

    it("still validates the body first", async () => {
      const response = await submit(post({ projectId: 3, url: "not a url" }));
      expect(response.status).toBe(400);
      expect(mocks.userHasProjectAccess).not.toHaveBeenCalled();
      expect(mocks.userCanAddEditArea).not.toHaveBeenCalled();
    });
  });

  describe("the list of a user's jobs", () => {
    const listed = (id: string, data: Record<string, unknown>) => ({
      id,
      data: { url: "https://example.com/docs", projectId: 3, ...data },
      timestamp: 1,
      getState: vi.fn(async () => "waiting"),
    });
    const list = () =>
      listJobs(
        new NextRequest(
          "http://localhost/api/llm/generate-from-url/jobs?projectId=3"
        )
      );

    beforeEach(() => {
      mocks.getJobs.mockImplementation(async (states: string[]) =>
        states[0] === "waiting"
          ? [
              listed("1", { userId: "u1", tenantId: "tenant-a" }),
              listed("2", { userId: "u1", tenantId: "tenant-b" }),
              listed("3", { userId: "u1" }),
              listed("4", { userId: "someone-else", tenantId: "tenant-a" }),
            ]
          : []
      );
    });

    it("holds every job of the user on an instance with queues of its own", async () => {
      const body = await (await list()).json();
      expect(body.jobs.map((job: { jobId: string }) => job.jobId)).toEqual([
        "1",
        "2",
        "3",
      ]);
    });

    it.each([
      ["a web instance that only names its tenant", false],
      ["an instance in multi-tenant mode", true],
    ])("keeps to the tenant's jobs on %s", async (_name, multiTenant) => {
      mocks.isMultiTenantMode.mockReturnValue(multiTenant);
      mocks.getCurrentTenantId.mockReturnValue("tenant-a");

      const body = await (await list()).json();

      expect(body.jobs.map((job: { jobId: string }) => job.jobId)).toEqual([
        "1",
      ]);
    });

    it("lists nothing in multi-tenant mode without a tenant id", async () => {
      mocks.isMultiTenantMode.mockReturnValue(true);
      mocks.getCurrentTenantId.mockReturnValue(null);

      const response = await list();

      expect(response.status).toBe(500);
      expect(JSON.stringify(await response.json())).not.toContain("jobId");
    });
  });

  describe("another user's job", () => {
    beforeEach(() => {
      mocks.getJob.mockResolvedValue(crawlJob({ userId: "someone-else" }));
    });

    it("is hidden, along with its crawled pages", async () => {
      const response = await GET(new Request("http://x"), params);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "Job not found" });
      expect(mocks.redisGet).not.toHaveBeenCalled();
    });

    it("cannot have generated cases saved over it", async () => {
      const response = await PUT(saveRequest(), params);
      expect(response.status).toBe(404);
      expect(mocks.redisSet).not.toHaveBeenCalled();
    });

    it("cannot have its stored pages and cases deleted", async () => {
      const response = await DELETE(new Request("http://x"), params);
      expect(response.status).toBe(404);
      expect(mocks.redisDel).not.toHaveBeenCalled();
    });
  });

  describe("a job that does not exist", () => {
    beforeEach(() => {
      mocks.getJob.mockResolvedValue(undefined);
    });

    it.each([
      ["GET", () => GET(new Request("http://x"), params)],
      ["PUT", () => PUT(saveRequest(), params)],
      ["DELETE", () => DELETE(new Request("http://x"), params)],
    ])("%s answers 404 and touches nothing stored", async (_method, call) => {
      const response = await call();
      expect(response.status).toBe(404);
      expect(mocks.redisGet).not.toHaveBeenCalled();
      expect(mocks.redisSet).not.toHaveBeenCalled();
      expect(mocks.redisDel).not.toHaveBeenCalled();
    });
  });

  describe("the user's own job", () => {
    beforeEach(() => {
      mocks.getJob.mockResolvedValue(crawlJob({ userId: "u1" }));
    });

    it("returns its state and crawled pages", async () => {
      mocks.redisGet.mockImplementation(async (key: string) =>
        key === "generate-from-url:pages:job-1"
          ? JSON.stringify([{ url: "https://example.com/docs" }])
          : null
      );
      const response = await GET(new Request("http://x"), params);
      expect(response.status).toBe(200);
      const json = await response.json();
      expect(json.state).toBe("completed");
      expect(json.result.crawledPages).toEqual([
        { url: "https://example.com/docs" },
      ]);
    });

    it("saves generated cases under the job", async () => {
      const response = await PUT(saveRequest(), params);
      expect(response.status).toBe(200);
      expect(mocks.redisSet).toHaveBeenCalledWith(
        "generate-from-url:generated:job-1",
        JSON.stringify({ testCases: [{ name: "Planted case" }] }),
        { EX: 604800 }
      );
    });

    it("deletes what is stored for the job", async () => {
      const response = await DELETE(new Request("http://x"), params);
      expect(response.status).toBe(200);
      expect(mocks.redisDel).toHaveBeenCalledWith(
        "generate-from-url:pages:job-1",
        "generate-from-url:generated:job-1"
      );
    });

    describe("under a worker group's queue prefix", () => {
      afterEach(() => {
        delete process.env.BULLMQ_PREFIX;
        vi.resetModules();
      });

      it("keeps the stored pages and cases under that prefix", async () => {
        process.env.BULLMQ_PREFIX = "bull-a";
        vi.resetModules();
        const status = await import("./status/[jobId]/route");
        const jobs = await import("./jobs/route");
        mocks.redisGet.mockImplementation(async (key: string) =>
          key === "bull-a:generate-from-url:pages:job-1"
            ? JSON.stringify([{ url: "https://example.com/docs" }])
            : null
        );

        await status.PUT(saveRequest(), params);
        expect(mocks.redisSet).toHaveBeenCalledWith(
          "bull-a:generate-from-url:generated:job-1",
          expect.any(String),
          { EX: 604800 }
        );

        const read = await status.GET(new Request("http://x"), params);
        expect((await read.json()).result.crawledPages).toEqual([
          { url: "https://example.com/docs" },
        ]);

        mocks.redisGet.mockClear();
        mocks.getJobs.mockImplementation(async ([state]: string[]) =>
          state === "completed"
            ? [crawlJob({ userId: "u1", projectId: 3 })]
            : []
        );
        const listed = await jobs.GET(
          new NextRequest("http://x/api/llm/generate-from-url/jobs?projectId=3")
        );
        expect((await listed.json()).jobs).toEqual([
          expect.objectContaining({ jobId: "job-1", hasPageContent: true }),
        ]);
        expect(mocks.redisGet.mock.calls.map(([key]) => key)).toEqual([
          "bull-a:generate-from-url:generated:job-1",
          "bull-a:generate-from-url:pages:job-1",
        ]);

        await status.DELETE(new Request("http://x"), params);
        expect(mocks.redisDel).toHaveBeenCalledWith(
          "bull-a:generate-from-url:pages:job-1",
          "bull-a:generate-from-url:generated:job-1"
        );
      });
    });

    it("is hidden from the same user id in another tenant", async () => {
      mocks.isMultiTenantMode.mockReturnValue(true);
      mocks.getCurrentTenantId.mockReturnValue("tenant-a");
      mocks.getJob.mockResolvedValue(
        crawlJob({ userId: "u1", tenantId: "tenant-b" })
      );
      for (const call of [
        () => GET(new Request("http://x"), params),
        () => PUT(saveRequest(), params),
        () => DELETE(new Request("http://x"), params),
      ]) {
        expect((await call()).status).toBe(404);
      }
      expect(mocks.redisGet).not.toHaveBeenCalled();
      expect(mocks.redisSet).not.toHaveBeenCalled();
      expect(mocks.redisDel).not.toHaveBeenCalled();
    });

    it("is hidden from that user id on a web instance that only names its tenant", async () => {
      mocks.isMultiTenantMode.mockReturnValue(false);
      mocks.getCurrentTenantId.mockReturnValue("tenant-a");
      mocks.getJob.mockResolvedValue(
        crawlJob({ userId: "u1", tenantId: "tenant-b" })
      );
      const response = await GET(new Request("http://x"), params);
      expect(response.status).toBe(404);
      expect(mocks.redisGet).not.toHaveBeenCalled();
    });
  });
});
