// Permission checks on the generate-from-URL routes: a job is started only
// in a project the user can open, and its crawled pages and generated cases
// are read, saved and deleted only by the user who started it.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  userHasProjectAccess: vi.fn(),
  queueAdd: vi.fn(),
  getJob: vi.fn(),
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
      expect(mocks.userHasProjectAccess).toHaveBeenCalledWith({ id: "u1" }, 3);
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
  });
});
