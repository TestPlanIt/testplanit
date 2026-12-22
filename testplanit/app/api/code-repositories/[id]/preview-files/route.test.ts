import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  projectFindFirst: vi.fn(),
  repoFindUnique: vi.fn(),
  userHasAreaPermission: vi.fn(),
}));

const { mockRepositoryGranted } = vi.hoisted(() => ({
  mockRepositoryGranted: vi.fn().mockResolvedValue(true),
}));
// The project is on the repository's list unless a test says otherwise.
vi.mock("~/lib/services/connectionGrants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/services/connectionGrants")>()),
  codeRepositoryGranted: mockRepositoryGranted,
}));

vi.mock("next-auth/next", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/db", () => ({
  baseDb: {
    projects: { findFirst: mocks.projectFindFirst },
    codeRepository: { findUnique: mocks.repoFindUnique },
  },
}));
vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: mocks.userHasAreaPermission,
}));
vi.mock("~/lib/integrations/credentials", () => ({
  resolveStoredCredentials: vi.fn(),
}));
vi.mock("~/lib/integrations/adapters/GitRepoAdapter", () => ({
  createGitRepoAdapter: vi.fn(),
}));

import { POST } from "./route";

const call = (body: Record<string, unknown>) =>
  POST(
    new NextRequest("http://localhost/api/code-repositories/4/preview-files", {
      method: "POST",
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: "4" }) }
  );

describe("POST /api/code-repositories/[id]/preview-files permission", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerSession.mockResolvedValue({ user: { id: "u1" } });
    mocks.projectFindFirst.mockResolvedValue({ id: 3 });
    mocks.userHasAreaPermission.mockResolvedValue(true);
    mocks.repoFindUnique.mockResolvedValue(null);
  });

  it("answers 401 without a session", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    expect((await call({ projectId: 3 })).status).toBe(401);
  });

  it("asks for the project the preview runs for", async () => {
    expect((await call({})).status).toBe(400);
    expect(mocks.repoFindUnique).not.toHaveBeenCalled();
  });

  it("refuses a project in the trash or missing", async () => {
    mocks.projectFindFirst.mockResolvedValue(null);
    expect((await call({ projectId: 3 })).status).toBe(403);
    expect(mocks.projectFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 3, isDeleted: false } })
    );
    expect(mocks.repoFindUnique).not.toHaveBeenCalled();
  });

  it("needs Add/Edit on Settings in the project, before the repository is read", async () => {
    mocks.userHasAreaPermission.mockResolvedValue(false);
    expect((await call({ projectId: 3 })).status).toBe(403);
    expect(mocks.userHasAreaPermission).toHaveBeenCalledWith(
      "u1",
      3,
      "Settings",
      "canAddEdit"
    );
    expect(mocks.repoFindUnique).not.toHaveBeenCalled();
  });

  it("refuses a project that is not on a limited repository's list, before the repository is read", async () => {
    mockRepositoryGranted.mockResolvedValueOnce(false);

    const response = await call({ projectId: 3 });

    expect(response.status).toBe(403);
    expect((await response.json()).error).toMatch(
      /code repository connection is not available/
    );
    expect(mockRepositoryGranted).toHaveBeenCalledWith(expect.anything(), 4, 3);
    expect(mocks.repoFindUnique).not.toHaveBeenCalled();
  });

  it("lets a user with Settings Add/Edit reach the repository lookup", async () => {
    expect((await call({ projectId: 3 })).status).toBe(404);
    expect(mocks.repoFindUnique).toHaveBeenCalled();
  });
});
