import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("~/server/auth", () => ({
  authOptions: {},
}));

vi.mock("~/lib/db", () => ({
  baseDb: {
    issue: { findMany: vi.fn() },
    projects: { findMany: vi.fn() },
  },
}));

// The projects the caller can open: null for a system admin, else their ids.
vi.mock("~/lib/authContext", () => ({
  resolveViewerProjectScope: vi.fn(),
}));

import { getServerSession } from "next-auth";
import { resolveViewerProjectScope } from "~/lib/authContext";
import { baseDb } from "~/lib/db";

import { POST } from "./route";

const createMockRequest = (body: unknown): Request =>
  ({ json: async () => body }) as unknown as Request;

const project = (id: number) => ({ id, name: `Project ${id}`, iconUrl: null });

describe("Issues Projects Route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (getServerSession as any).mockResolvedValue({
      user: { id: "user-1", access: "USER" },
    });
    // Issue 10 is the issue of project 3 and is linked to a run in project 4.
    (baseDb.issue.findMany as any).mockResolvedValue([
      { id: 10, projectId: 3, testRuns: [{ projectId: 4 }] },
    ]);
    (baseDb.projects.findMany as any).mockImplementation(
      async ({ where }: { where: { id: { in: number[] } } }) =>
        where.id.in.map(project)
    );
  });

  it("returns 401 when unauthenticated", async () => {
    (getServerSession as any).mockResolvedValue(null);

    const response = await POST(createMockRequest({ issueIds: [10] }));

    expect(response.status).toBe(401);
    expect(resolveViewerProjectScope).not.toHaveBeenCalled();
  });

  it("returns no projects for an empty request", async () => {
    const response = await POST(createMockRequest({ issueIds: [] }));

    expect(await response.json()).toEqual({ projects: {} });
    expect(baseDb.issue.findMany).not.toHaveBeenCalled();
  });

  it("lists every live referenced project for a system admin", async () => {
    (resolveViewerProjectScope as any).mockResolvedValue(null);

    const response = await POST(createMockRequest({ issueIds: [10] }));

    expect(baseDb.projects.findMany).toHaveBeenCalledWith({
      where: { id: { in: [3, 4] }, isDeleted: false },
      select: { id: true, name: true, iconUrl: true },
    });
    expect(await response.json()).toEqual({
      projects: { 10: [project(3), project(4)] },
    });
  });

  it("lists only the projects the caller can open", async () => {
    (resolveViewerProjectScope as any).mockResolvedValue([3, 8]);

    const response = await POST(createMockRequest({ issueIds: [10] }));

    expect(resolveViewerProjectScope).toHaveBeenCalledWith("user-1");
    expect((baseDb.projects.findMany as any).mock.calls[0][0].where).toEqual({
      id: { in: [3] },
      isDeleted: false,
    });
    expect(await response.json()).toEqual({
      projects: { 10: [project(3)] },
    });
  });

  it("looks up no project when the caller can open none of them", async () => {
    (resolveViewerProjectScope as any).mockResolvedValue([8]);

    const response = await POST(createMockRequest({ issueIds: [10, 11] }));

    expect(baseDb.projects.findMany).not.toHaveBeenCalled();
    expect(await response.json()).toEqual({ projects: { 10: [], 11: [] } });
  });
});
