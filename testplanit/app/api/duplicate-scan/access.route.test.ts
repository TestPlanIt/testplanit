// Permission checks on the duplicate scan routes: a scan is started and
// followed only with Add/Edit on the project's Test Case Repository, and the
// pairs and the two cases of a pair are read only from projects the user can
// open.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  userCanScanForDuplicates: vi.fn(),
  userHasProjectAccess: vi.fn(),
  queueAdd: vi.fn(),
  getJob: vi.fn(),
  getJobs: vi.fn(),
  isMultiTenantMode: vi.fn(),
  getCurrentTenantId: vi.fn(),
  resultFindMany: vi.fn(),
  caseFindMany: vi.fn(),
  caseFindUnique: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/multiTenantDb", () => ({
  getCurrentTenantId: mocks.getCurrentTenantId,
  isMultiTenantMode: mocks.isMultiTenantMode,
}));
vi.mock("~/lib/queues", () => ({
  getDuplicateScanQueue: () => ({
    add: mocks.queueAdd,
    getJob: mocks.getJob,
    getJobs: mocks.getJobs,
  }),
}));
vi.mock("~/lib/services/duplicateScanAccess", () => ({
  userCanScanForDuplicates: mocks.userCanScanForDuplicates,
}));
vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: mocks.userHasProjectAccess,
}));
vi.mock("~/lib/services/latestCaseResults", () => ({
  getCaseLatestResultRuns: vi.fn(async (ids: number[]) =>
    ids[0] === 1
      ? new Map([
          [
            1,
            {
              testRunId: 70,
              testRunName: "Sprint 4",
              statusName: "Passed",
              executedAt: new Date("2026-11-30T10:00:00Z"),
            },
          ],
        ])
      : new Map()
  ),
}));
vi.mock("~/lib/db", () => ({
  baseDb: {
    duplicateScanResult: { findMany: mocks.resultFindMany },
    repositoryCases: {
      findMany: mocks.caseFindMany,
      findUnique: mocks.caseFindUnique,
    },
  },
}));

import { GET as candidates } from "./candidates/route";
import { GET as caseDetails } from "./case-details/route";
import { GET as status } from "./status/[jobId]/route";
import { POST as submit } from "./submit/route";

const submitRequest = (body: unknown) =>
  new Request("http://localhost/api/duplicate-scan/submit", {
    method: "POST",
    body: JSON.stringify(body),
  });

describe("duplicate scan route permissions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerSession.mockResolvedValue({ user: { id: "u1" } });
    mocks.userCanScanForDuplicates.mockResolvedValue(true);
    mocks.userHasProjectAccess.mockResolvedValue(true);
    mocks.isMultiTenantMode.mockReturnValue(false);
    mocks.getCurrentTenantId.mockReturnValue(null);
    mocks.getJobs.mockResolvedValue([]);
    mocks.queueAdd.mockResolvedValue({ id: "job-1" });
  });

  describe("submit", () => {
    it("answers 403 without Add/Edit on the repository, before any job is looked up", async () => {
      mocks.userCanScanForDuplicates.mockResolvedValue(false);
      mocks.getJobs.mockResolvedValue([
        { id: "running", data: { projectId: 3, tenantId: null } },
      ]);
      const response = await submit(submitRequest({ projectId: 3 }));
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "Forbidden" });
      expect(mocks.userCanScanForDuplicates).toHaveBeenCalledWith("u1", 3);
      expect(mocks.getJobs).not.toHaveBeenCalled();
      expect(mocks.queueAdd).not.toHaveBeenCalled();
    });

    it("queues a scan for a user who may start one", async () => {
      const response = await submit(submitRequest({ projectId: 3 }));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ jobId: "job-1" });
      expect(mocks.queueAdd).toHaveBeenCalledWith("scan-project", {
        projectId: 3,
        userId: "u1",
        tenantId: null,
      });
    });

    it("hands back the project's running scan instead of starting a second", async () => {
      mocks.getJobs.mockResolvedValue([
        { id: "running", data: { projectId: 3, tenantId: null } },
      ]);
      const response = await submit(submitRequest({ projectId: 3 }));
      expect(await response.json()).toEqual({ jobId: "running" });
      expect(mocks.queueAdd).not.toHaveBeenCalled();
    });

    it("still validates the body first", async () => {
      const response = await submit(submitRequest({}));
      expect(response.status).toBe(400);
      expect(mocks.userCanScanForDuplicates).not.toHaveBeenCalled();
    });
  });

  describe("status", () => {
    const params = { params: Promise.resolve({ jobId: "job-1" }) };
    const job = (data: Record<string, unknown>) => ({
      id: "job-1",
      data,
      getState: vi.fn(async () => "completed"),
      returnvalue: { pairsFound: 2, casesScanned: 40, scanJobId: "job-1" },
    });

    it("hides a scan of a project the user may not scan", async () => {
      mocks.userCanScanForDuplicates.mockResolvedValue(false);
      const scan = job({ projectId: 9, userId: "someone-else" });
      mocks.getJob.mockResolvedValue(scan);
      const response = await status(new Request("http://x"), params);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "Job not found" });
      expect(mocks.userCanScanForDuplicates).toHaveBeenCalledWith("u1", 9);
      expect(scan.getState).not.toHaveBeenCalled();
    });

    it("shows a scan another user started to anyone who may scan the project", async () => {
      mocks.getJob.mockResolvedValue(
        job({ projectId: 3, userId: "someone-else" })
      );
      const response = await status(new Request("http://x"), params);
      expect(response.status).toBe(200);
      expect((await response.json()).result.pairsFound).toBe(2);
    });

    it("hides a job that names no project", async () => {
      mocks.getJob.mockResolvedValue(job({ userId: "u1" }));
      const response = await status(new Request("http://x"), params);
      expect(response.status).toBe(404);
      expect(mocks.userCanScanForDuplicates).not.toHaveBeenCalled();
    });

    it("checks the tenant before the project, whose id means nothing in another tenant", async () => {
      mocks.isMultiTenantMode.mockReturnValue(true);
      mocks.getCurrentTenantId.mockReturnValue("tenant-a");
      mocks.getJob.mockResolvedValue(
        job({ projectId: 3, userId: "u1", tenantId: "tenant-b" })
      );
      const response = await status(new Request("http://x"), params);
      expect(response.status).toBe(404);
      expect(mocks.userCanScanForDuplicates).not.toHaveBeenCalled();
    });
  });

  describe("candidates", () => {
    const request = new Request(
      "http://localhost/api/duplicate-scan/candidates?projectId=3&limit=10"
    );

    it("answers 403 and reads no pair from a project the user cannot open", async () => {
      mocks.userHasProjectAccess.mockResolvedValue(false);
      const response = await candidates(request);
      expect(response.status).toBe(403);
      expect(mocks.userHasProjectAccess).toHaveBeenCalledWith({ id: "u1" }, 3);
      expect(mocks.resultFindMany).not.toHaveBeenCalled();
    });

    it("lists the pending pairs of a project the user can open", async () => {
      mocks.resultFindMany.mockResolvedValue([{ id: 1 }, { id: 2 }]);
      const response = await candidates(request);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        items: [{ id: 1 }, { id: 2 }],
        nextCursor: null,
      });
    });
  });

  describe("case-details", () => {
    const request = (caseAId: number, caseBId: number) =>
      new Request(
        `http://localhost/api/duplicate-scan/case-details?caseAId=${caseAId}&caseBId=${caseBId}`
      );
    const details = (id: number) => ({
      id,
      name: `Case ${id}`,
      caseTags: [],
    });

    beforeEach(() => {
      mocks.caseFindUnique.mockImplementation(
        async ({ where }: { where: { id: number } }) => details(where.id)
      );
    });

    it("answers 404 and reads neither case when one is in a project the user cannot open", async () => {
      mocks.caseFindMany.mockResolvedValue([
        { projectId: 3 },
        { projectId: 9 },
      ]);
      mocks.userHasProjectAccess.mockImplementation(
        async (_user: unknown, projectId: number) => projectId === 3
      );
      const response = await caseDetails(request(1, 2));
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({
        error: "One or both cases not found",
      });
      expect(mocks.userHasProjectAccess).toHaveBeenCalledWith({ id: "u1" }, 9);
      expect(mocks.caseFindUnique).not.toHaveBeenCalled();
    });

    it("answers a case that does not exist the same way, without a project check", async () => {
      mocks.caseFindMany.mockResolvedValue([{ projectId: 3 }]);
      const response = await caseDetails(request(1, 2));
      expect(response.status).toBe(404);
      expect(mocks.userHasProjectAccess).not.toHaveBeenCalled();
      expect(mocks.caseFindUnique).not.toHaveBeenCalled();
    });

    it("returns both cases when the user can open their project", async () => {
      mocks.caseFindMany.mockResolvedValue([
        { projectId: 3 },
        { projectId: 3 },
      ]);
      const response = await caseDetails(request(1, 2));
      expect(response.status).toBe(200);
      expect(mocks.caseFindMany).toHaveBeenCalledWith({
        where: { id: { in: [1, 2] } },
        select: { projectId: true },
      });
      expect(mocks.userHasProjectAccess).toHaveBeenCalledTimes(1);
      const json = await response.json();
      expect(json.caseA.name).toBe("Case 1");
      expect(json.caseB.name).toBe("Case 2");
      // The run where each case last had a result; none for a never-run case.
      expect(json.caseA.lastResult).toEqual({
        testRunId: 70,
        testRunName: "Sprint 4",
        statusName: "Passed",
        executedAt: "2026-11-30T10:00:00.000Z",
      });
      expect(json.caseB.lastResult).toBeNull();
    });
  });
});
