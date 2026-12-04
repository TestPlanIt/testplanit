// Ownership check on the iteration generation status route: only the user
// who started a job sees it.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  getJob: vi.fn(),
  isMultiTenantMode: vi.fn(),
  getCurrentTenantId: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/multiTenantDb", () => ({
  getCurrentTenantId: mocks.getCurrentTenantId,
  isMultiTenantMode: mocks.isMultiTenantMode,
}));
vi.mock("~/lib/queues", () => ({
  getIterationGenerationQueue: () => ({ getJob: mocks.getJob }),
}));

import { GET } from "./route";

const params = { params: Promise.resolve({ jobId: "job-1" }) };
const job = (data: Record<string, unknown>) => ({
  id: "job-1",
  data,
  getState: vi.fn(async () => "completed"),
  progress: 100,
  returnvalue: { iterationCount: 12, parameterizedRunCaseCount: 3 },
});

describe("iteration generation status ownership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerSession.mockResolvedValue({ user: { id: "u1" } });
    mocks.isMultiTenantMode.mockReturnValue(false);
    mocks.getCurrentTenantId.mockReturnValue(null);
  });

  it("hides another user's job without reading its state", async () => {
    const generation = job({ testRunId: 9, userId: "someone-else" });
    mocks.getJob.mockResolvedValue(generation);
    const response = await GET(new Request("http://x"), params);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Job not found" });
    expect(mocks.getJob).toHaveBeenCalledWith("job-1");
    expect(generation.getState).not.toHaveBeenCalled();
  });

  it("answers a missing job the same way", async () => {
    mocks.getJob.mockResolvedValue(undefined);
    const response = await GET(new Request("http://x"), params);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Job not found" });
  });

  it("hides a job that names no user", async () => {
    const generation = job({ testRunId: 9 });
    mocks.getJob.mockResolvedValue(generation);
    const response = await GET(new Request("http://x"), params);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Job not found" });
    expect(generation.getState).not.toHaveBeenCalled();
  });

  it("shows the job to the user who started it", async () => {
    mocks.getJob.mockResolvedValue(job({ testRunId: 3, userId: "u1" }));
    const response = await GET(new Request("http://x"), params);
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.jobId).toBe("job-1");
    expect(json.state).toBe("completed");
    expect(json.result).toEqual({
      iterationCount: 12,
      parameterizedRunCaseCount: 3,
    });
  });

  it("hides the starter's own job from another tenant", async () => {
    mocks.isMultiTenantMode.mockReturnValue(true);
    mocks.getCurrentTenantId.mockReturnValue("tenant-a");
    const generation = job({
      testRunId: 3,
      userId: "u1",
      tenantId: "tenant-b",
    });
    mocks.getJob.mockResolvedValue(generation);
    const response = await GET(new Request("http://x"), params);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Job not found" });
    expect(generation.getState).not.toHaveBeenCalled();
  });
});
