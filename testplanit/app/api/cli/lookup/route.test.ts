import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock dependencies BEFORE importing the route handler.
// Creating a tag takes its own permission; allowed unless a test says otherwise.
const tagMocks = vi.hoisted(() => ({
  mayCreate: vi.fn(async (_userId: string) => true),
}));
vi.mock("~/lib/services/tagPermission", () => ({
  userMayCreateTags: tagMocks.mayCreate,
}));

vi.mock("~/server/auth", () => ({
  getServerAuthSession: vi.fn(),
}));

vi.mock("~/lib/api-token-auth", () => ({
  authenticateApiToken: vi.fn(),
  isReadOnly: (scopes: string[] | undefined) =>
    Boolean(scopes?.includes("mode:read")),
}));

vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: vi.fn(),
}));

vi.mock("~/lib/services/tagResolution", () => ({
  resolveTagByName: vi.fn(),
}));

const { mockConfigurations, mockProjects, mockMilestones, mockUser } =
  vi.hoisted(() => ({
    mockConfigurations: { findFirst: vi.fn() },
    mockProjects: { findFirst: vi.fn() },
    mockMilestones: { findFirst: vi.fn() },
    // The caller's access level; a user unless a test says otherwise.
    mockUser: { findUnique: vi.fn(async () => ({ access: "USER" })) },
  }));

vi.mock("@/lib/db", () => ({
  baseDb: {
    configurations: mockConfigurations,
    projects: mockProjects,
    milestones: mockMilestones,
    user: mockUser,
  },
}));

import { authenticateApiToken } from "~/lib/api-token-auth";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { resolveTagByName } from "~/lib/services/tagResolution";
import { getServerAuthSession } from "~/server/auth";
import { POST } from "./route";

const createMockRequest = (body: unknown): NextRequest =>
  ({
    method: "POST",
    headers: new Headers(),
    json: async () => body,
    url: "http://localhost:3000/api/cli/lookup",
  }) as unknown as NextRequest;

describe("CLI lookup route — config scoping", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (getServerAuthSession as any).mockResolvedValue({ user: { id: "u_1" } });
    (userHasProjectAccess as any).mockResolvedValue(true);
    mockConfigurations.findFirst.mockResolvedValue({ id: 9, name: "Chrome" });
  });

  it("scopes the config lookup to the project when projectId is provided", async () => {
    const res = await POST(
      createMockRequest({ type: "config", name: "Chrome", projectId: 42 })
    );

    expect(res.status).toBe(200);
    const where = mockConfigurations.findFirst.mock.calls[0][0].where;
    expect(where).toMatchObject({
      name: "Chrome",
      isDeleted: false,
      isEnabled: true,
      projects: { some: { projectId: 42 } },
    });
  });

  it("does a global lookup when no projectId is provided", async () => {
    const res = await POST(
      createMockRequest({ type: "config", name: "Chrome" })
    );

    expect(res.status).toBe(200);
    const where = mockConfigurations.findFirst.mock.calls[0][0].where;
    expect(where).not.toHaveProperty("projects");
  });

  it("returns 404 when the configuration is not found in the project", async () => {
    mockConfigurations.findFirst.mockResolvedValue(null);

    const res = await POST(
      createMockRequest({ type: "config", name: "Missing", projectId: 42 })
    );

    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json.code).toBe("NOT_FOUND");
  });
});

describe("CLI lookup route — project access", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (getServerAuthSession as any).mockResolvedValue({ user: { id: "u_1" } });
    (userHasProjectAccess as any).mockResolvedValue(true);
    mockProjects.findFirst.mockResolvedValue({ id: 42, name: "Secret" });
    mockMilestones.findFirst.mockResolvedValue({ id: 7, name: "M1" });
  });

  it("finds a project the caller can open", async () => {
    const res = await POST(
      createMockRequest({ type: "project", name: "Secret" })
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 42, name: "Secret" });
    expect(userHasProjectAccess).toHaveBeenCalledWith({ id: "u_1" }, 42);
  });

  it("reports a project the caller cannot open as not found", async () => {
    (userHasProjectAccess as any).mockResolvedValue(false);

    const res = await POST(
      createMockRequest({ type: "project", name: "Secret" })
    );

    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("NOT_FOUND");
  });

  it("looks nothing up inside a project the caller cannot open", async () => {
    (userHasProjectAccess as any).mockResolvedValue(false);

    const res = await POST(
      createMockRequest({ type: "milestone", name: "M1", projectId: 42 })
    );

    expect(res.status).toBe(404);
    expect(mockMilestones.findFirst).not.toHaveBeenCalled();
  });

  it("looks up inside a project the caller can open", async () => {
    const res = await POST(
      createMockRequest({ type: "milestone", name: "M1", projectId: 42 })
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 7, name: "M1" });
  });
});

describe("CLI lookup route — tags and read-only tokens", () => {
  const tokenCaller = (scopes: string[]) => {
    (getServerAuthSession as any).mockResolvedValue(null);
    (authenticateApiToken as any).mockResolvedValue({
      authenticated: true,
      userId: "u_1",
      scopes,
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("creates a missing tag for a full-access token", async () => {
    tokenCaller([]);
    (resolveTagByName as any).mockResolvedValue({
      id: 3,
      name: "smoke",
      created: true,
    });

    const res = await POST(
      createMockRequest({ type: "tag", name: "smoke", createIfMissing: true })
    );

    expect(res.status).toBe(200);
    expect(resolveTagByName).toHaveBeenCalledWith("smoke", {
      createIfMissing: true,
    });
  });

  it("refuses to create a tag for a user without Add/Edit on Tags, and still finds an existing one", async () => {
    tokenCaller([]);
    tagMocks.mayCreate.mockResolvedValueOnce(false);
    (resolveTagByName as any).mockResolvedValue(null);

    const refused = await POST(
      createMockRequest({ type: "tag", name: "smoke", createIfMissing: true })
    );
    expect(refused.status).toBe(403);
    expect((await refused.json()).code).toBe("PERMISSION_DENIED");
    expect(resolveTagByName).toHaveBeenCalledWith("smoke", {
      createIfMissing: false,
    });

    tagMocks.mayCreate.mockResolvedValueOnce(false);
    (resolveTagByName as any).mockResolvedValue({
      id: 3,
      name: "smoke",
      created: false,
    });
    const found = await POST(
      createMockRequest({ type: "tag", name: "smoke", createIfMissing: true })
    );
    expect(found.status).toBe(200);
  });

  it("never creates a tag for a read-only token", async () => {
    tokenCaller(["mode:read"]);
    (resolveTagByName as any).mockResolvedValue(null);

    const res = await POST(
      createMockRequest({ type: "tag", name: "smoke", createIfMissing: true })
    );

    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("READ_ONLY_TOKEN");
    expect(resolveTagByName).toHaveBeenCalledWith("smoke", {
      createIfMissing: false,
    });
  });

  it("still finds an existing tag for a read-only token", async () => {
    tokenCaller(["mode:read"]);
    (resolveTagByName as any).mockResolvedValue({
      id: 3,
      name: "smoke",
      created: false,
    });

    const res = await POST(
      createMockRequest({ type: "tag", name: "smoke", createIfMissing: true })
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 3, name: "smoke" });
  });
});

describe("CLI lookup route — request shape and access level", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (getServerAuthSession as any).mockResolvedValue({ user: { id: "u_1" } });
    (userHasProjectAccess as any).mockResolvedValue(true);
    mockUser.findUnique.mockResolvedValue({ access: "USER" });
    mockMilestones.findFirst.mockResolvedValue({ id: 7, name: "M1" });
    mockConfigurations.findFirst.mockResolvedValue({ id: 9, name: "Chrome" });
  });

  it.each([
    [
      "a filter as the project",
      { type: "milestone", name: "M1", projectId: { in: [1, 2] } },
    ],
    [
      "a list as the project",
      { type: "milestone", name: "M1", projectId: [1] },
    ],
    [
      "a string as the project",
      { type: "milestone", name: "M1", projectId: "42" },
    ],
    [
      "a filter as the name",
      { type: "milestone", name: { contains: "" }, projectId: 42 },
    ],
    ["a list as the name", { type: "config", name: ["Chrome"] }],
    ["an unknown type", { type: "user", name: "x", projectId: 42 }],
  ])("answers 400 for %s and looks nothing up", async (_label, body) => {
    const res = await POST(createMockRequest(body));

    expect(res.status).toBe(400);
    expect(userHasProjectAccess).not.toHaveBeenCalled();
    expect(mockMilestones.findFirst).not.toHaveBeenCalled();
    expect(mockConfigurations.findFirst).not.toHaveBeenCalled();
  });

  it.each([
    ["a configuration", { type: "config", name: "Chrome" }],
    ["a tag", { type: "tag", name: "smoke" }],
  ])(
    "refuses an account with no access level that looks up %s",
    async (_label, body) => {
      mockUser.findUnique.mockResolvedValue({ access: "NONE" });

      const res = await POST(createMockRequest(body));

      expect(res.status).toBe(403);
      expect(mockConfigurations.findFirst).not.toHaveBeenCalled();
      expect(resolveTagByName).not.toHaveBeenCalled();
    }
  );
});
