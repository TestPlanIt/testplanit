// A tenant's web instance names its tenant and shares its queues with the
// other tenants of its worker group: every admin queue route keeps to the
// jobs that carry that tenant's id, in multi-tenant mode or not.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isMultiTenantMode: vi.fn(),
  getCurrentTenantId: vi.fn(),
  queue: {
    name: "auto-tag",
    isPaused: vi.fn(),
    getJobs: vi.fn(),
    getJobCounts: vi.fn(),
    getJob: vi.fn(),
    getJobLogs: vi.fn(),
  },
}));

vi.mock("~/server/auth", () => ({
  getServerAuthSession: vi.fn(async () => ({ user: { id: "admin" } })),
}));
vi.mock("~/lib/api-token-auth", () => ({
  authenticateApiToken: vi.fn(),
  authenticateApiTokenForMethod: vi.fn(),
}));
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: unknown) => handler,
  enrichFromApiAuth: vi.fn(),
}));
vi.mock("~/lib/services/auditLog", () => ({
  auditSystemConfigChange: vi.fn(),
}));
vi.mock("~/lib/services/jobCancel", () => ({
  cancelFlagsForJob: vi.fn(async () => ({})),
}));
vi.mock("@/lib/multiTenantDb", () => ({
  isMultiTenantMode: mocks.isMultiTenantMode,
  getCurrentTenantId: mocks.getCurrentTenantId,
}));
vi.mock("@/lib/db", () => ({
  baseDb: { user: { findUnique: vi.fn(async () => ({ access: "ADMIN" })) } },
}));
vi.mock("@/lib/queues", () => ({
  getAllQueues: () => ({ autoTagQueue: mocks.queue }),
}));
vi.mock("~/lib/services/queueAdmin", () => ({
  ActiveJobError: class extends Error {},
  NotCancellableError: class extends Error {},
  cancelJob: vi.fn(),
  getQueueByName: vi.fn(() => mocks.queue),
  removeJob: vi.fn(),
}));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));

import { GET as listJobs } from "./[queueName]/jobs/route";
import {
  DELETE as removeJobRoute,
  GET as readJob,
  POST as actOnJob,
} from "./[queueName]/jobs/[jobId]/route";
import { cancelJob, removeJob } from "~/lib/services/queueAdmin";
import { GET as listQueues } from "./route";

const job = (id: string, tenantId?: string) => ({
  id,
  name: "tag",
  data: tenantId ? { tenantId, secret: `payload of ${tenantId}` } : {},
  opts: {},
  getState: vi.fn(async () => "waiting"),
});
const JOBS = [job("1", "tenant-a"), job("2", "tenant-b"), job("3")];

const get = (path: string) =>
  new NextRequest(`http://localhost/api/admin/queues${path}`);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.queue.isPaused.mockResolvedValue(false);
  mocks.queue.getJobs.mockImplementation(async (states: string[]) =>
    states[0] === "waiting" ? JOBS : []
  );
  mocks.queue.getJobCounts.mockResolvedValue({
    waiting: 3,
    active: 0,
    completed: 0,
    failed: 0,
    delayed: 0,
  });
  mocks.queue.getJobLogs.mockResolvedValue({ logs: [], count: 0 });
});

describe.each([
  ["a web instance that names its tenant", false],
  ["an instance in multi-tenant mode", true],
])("admin queue routes on %s", (_name, multiTenant) => {
  beforeEach(() => {
    mocks.isMultiTenantMode.mockReturnValue(multiTenant);
    mocks.getCurrentTenantId.mockReturnValue("tenant-a");
  });

  it("counts only its tenant's jobs and offers no queue-wide actions", async () => {
    const response = await listQueues(get(""));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.queueActionsAvailable).toBe(false);
    expect(body.queues[0].counts.waiting).toBe(1);
    expect(mocks.queue.getJobCounts).not.toHaveBeenCalled();
  });

  it("lists only its tenant's jobs", async () => {
    const response = await listJobs(get("/auto-tag/jobs?state=waiting"), {
      params: Promise.resolve({ queueName: "auto-tag" }),
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.jobs.map((j: { id: string }) => j.id)).toEqual(["1"]);
    expect(JSON.stringify(body)).not.toContain("tenant-b");
  });

  it("answers 404 for another tenant's job, and for one that names no tenant", async () => {
    for (const other of [JOBS[1], JOBS[2]]) {
      mocks.queue.getJob.mockResolvedValue(other);

      const response = await readJob(get(`/auto-tag/jobs/${other.id}`), {
        params: Promise.resolve({ queueName: "auto-tag", jobId: other.id }),
      });

      expect(response.status).toBe(404);
    }
  });

  it("does not retry, remove or cancel another tenant's job", async () => {
    const other = { ...JOBS[1], retry: vi.fn(), promote: vi.fn() };
    mocks.queue.getJob.mockResolvedValue(other);
    const params = {
      params: Promise.resolve({ queueName: "auto-tag", jobId: other.id }),
    };

    for (const action of ["retry", "promote", "remove", "cancel"]) {
      const response = await actOnJob(
        new NextRequest(
          `http://localhost/api/admin/queues/auto-tag/jobs/${other.id}`,
          { method: "POST", body: JSON.stringify({ action }) }
        ),
        params
      );
      expect(response.status, action).toBe(404);
    }
    const removed = await removeJobRoute(
      new NextRequest(
        `http://localhost/api/admin/queues/auto-tag/jobs/${other.id}`,
        { method: "DELETE" }
      ),
      params
    );
    expect(removed.status).toBe(404);

    expect(other.retry).not.toHaveBeenCalled();
    expect(other.promote).not.toHaveBeenCalled();
    expect(removeJob).not.toHaveBeenCalled();
    expect(cancelJob).not.toHaveBeenCalled();
  });

  it("reads its own job", async () => {
    mocks.queue.getJob.mockResolvedValue(JOBS[0]);

    const response = await readJob(get("/auto-tag/jobs/1"), {
      params: Promise.resolve({ queueName: "auto-tag", jobId: "1" }),
    });

    expect(response.status).toBe(200);
  });
});

describe("admin queue routes on an instance with queues of its own", () => {
  beforeEach(() => {
    mocks.isMultiTenantMode.mockReturnValue(false);
    mocks.getCurrentTenantId.mockReturnValue(undefined);
  });

  it("counts and lists every job and offers the queue-wide actions", async () => {
    const queues = await (await listQueues(get(""))).json();
    expect(queues.queueActionsAvailable).toBe(true);
    expect(queues.queues[0].counts.waiting).toBe(3);

    const jobs = await (
      await listJobs(get("/auto-tag/jobs?state=waiting"), {
        params: Promise.resolve({ queueName: "auto-tag" }),
      })
    ).json();
    expect(jobs.jobs.map((j: { id: string }) => j.id)).toEqual(["1", "2", "3"]);
  });
});
