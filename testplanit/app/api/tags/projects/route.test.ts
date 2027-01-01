import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("~/server/auth", () => ({
  authOptions: {},
}));

vi.mock("~/lib/db", () => ({
  baseDb: {
    tags: { findMany: vi.fn() },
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

describe("Tags Projects Route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (getServerSession as any).mockResolvedValue({
      user: { id: "user-1", access: "USER" },
    });
    // Tag 1 is on a case in project 3, a session in project 4 and a run in
    // project 5.
    (baseDb.tags.findMany as any).mockResolvedValue([
      {
        id: 1,
        caseTags: [{ case: { projectId: 3 } }],
        sessions: [{ projectId: 4 }],
        testRuns: [{ projectId: 5 }],
      },
    ]);
    (baseDb.projects.findMany as any).mockImplementation(
      async ({ where }: { where: { id: { in: number[] } } }) =>
        where.id.in.map(project)
    );
  });

  it("returns 401 when unauthenticated", async () => {
    (getServerSession as any).mockResolvedValue(null);

    const response = await POST(createMockRequest({ tagIds: [1] }));

    expect(response.status).toBe(401);
    expect(resolveViewerProjectScope).not.toHaveBeenCalled();
  });

  it("returns no projects for an empty request", async () => {
    const response = await POST(createMockRequest({ tagIds: [] }));

    expect(await response.json()).toEqual({ projects: {} });
    expect(baseDb.tags.findMany).not.toHaveBeenCalled();
  });

  it("lists every live project a tag touches for a system admin", async () => {
    (resolveViewerProjectScope as any).mockResolvedValue(null);

    const response = await POST(createMockRequest({ tagIds: [1] }));

    expect(baseDb.projects.findMany).toHaveBeenCalledWith({
      where: { id: { in: [3, 4, 5] }, isDeleted: false },
      select: { id: true, name: true, iconUrl: true },
    });
    expect(await response.json()).toEqual({
      projects: { 1: [project(3), project(4), project(5)] },
    });
  });

  it("lists only the projects the caller can open", async () => {
    (resolveViewerProjectScope as any).mockResolvedValue([3, 5, 9]);

    const response = await POST(createMockRequest({ tagIds: [1] }));

    expect(resolveViewerProjectScope).toHaveBeenCalledWith("user-1");
    expect((baseDb.projects.findMany as any).mock.calls[0][0].where).toEqual({
      id: { in: [3, 5] },
      isDeleted: false,
    });
    expect(await response.json()).toEqual({
      projects: { 1: [project(3), project(5)] },
    });
  });

  it("looks up no project when the caller can open none of them", async () => {
    (resolveViewerProjectScope as any).mockResolvedValue([]);

    const response = await POST(createMockRequest({ tagIds: [1, 2] }));

    expect(baseDb.projects.findMany).not.toHaveBeenCalled();
    expect(await response.json()).toEqual({ projects: { 1: [], 2: [] } });
  });
});
