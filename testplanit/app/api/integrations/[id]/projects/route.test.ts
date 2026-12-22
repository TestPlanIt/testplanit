import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("~/server/auth", () => ({
  authOptions: {},
}));

vi.mock("@/lib/auth/utils", () => ({
  getEnhancedDb: vi.fn(),
}));

vi.mock("~/lib/integrations", () => ({
  getIntegrationClient: vi.fn(),
}));

vi.mock("~/lib/integrations/importAuthorization", () => ({
  authorizeProjectAdminForProject: vi.fn(),
}));

const { mockGrantScope } = vi.hoisted(() => ({ mockGrantScope: vi.fn() }));
// The matching rule is the real one; only the database read is stubbed.
vi.mock("~/lib/services/connectionGrants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/services/connectionGrants")>()),
  integrationGrantScope: mockGrantScope,
}));

import { getEnhancedDb } from "@/lib/auth/utils";
import { getServerSession } from "next-auth";
import { getIntegrationClient } from "~/lib/integrations";
import { authorizeProjectAdminForProject } from "~/lib/integrations/importAuthorization";

import { GET } from "./route";

function call(query = "?projectId=5") {
  const request = new NextRequest(
    `http://localhost/api/integrations/7/projects${query}`
  );
  return GET(request, { params: Promise.resolve({ id: "7" }) });
}

const externalProjects = [
  { id: "10001", key: "MOB", name: "Mobile" },
  { id: "10002", key: "BACKEND", name: "Backend" },
];

describe("GET /api/integrations/[id]/projects", () => {
  const getProjects = vi.fn();
  const db = {
    integration: { findFirst: vi.fn() },
    userIntegrationAuth: { findFirst: vi.fn() },
    projectIntegration: { findFirst: vi.fn() },
  };
  const member = { user: { id: "user-1", access: "USER" } };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(getServerSession).mockResolvedValue(member as any);
    vi.mocked(getEnhancedDb).mockResolvedValue(db as any);
    vi.mocked(authorizeProjectAdminForProject).mockResolvedValue({
      ok: true,
      status: 200,
      projectId: 5,
    });
    db.projectIntegration.findFirst.mockResolvedValue({ id: "pi-1" });
    db.integration.findFirst.mockResolvedValue({
      id: 7,
      provider: "JIRA",
      authType: "API_KEY",
    });
    getProjects.mockResolvedValue(externalProjects);
    vi.mocked(getIntegrationClient).mockResolvedValue({ getProjects } as any);
    mockGrantScope.mockResolvedValue({ granted: true, externalProjects: [] });
  });

  it("lists only the external projects the administrator's grant covers", async () => {
    mockGrantScope.mockResolvedValue({
      granted: true,
      externalProjects: ["mob*"],
    });

    const response = await call();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      projects: [externalProjects[0]],
    });
    expect(mockGrantScope).toHaveBeenCalledWith(db, 7, 5);
  });

  it("holds a system admin who names a project to that project's grant too", async () => {
    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: "admin-1", access: "ADMIN" },
    } as any);
    mockGrantScope.mockResolvedValue({
      granted: true,
      externalProjects: ["BACKEND"],
    });

    const response = await call();

    await expect(response.json()).resolves.toEqual({
      projects: [externalProjects[1]],
    });
  });

  it("refuses a project that is not on a limited integration's list", async () => {
    mockGrantScope.mockResolvedValue({ granted: false });

    const response = await call();

    expect(response.status).toBe(403);
  });

  it("rejects an unauthenticated caller", async () => {
    vi.mocked(getServerSession).mockResolvedValue(null);

    const response = await call();

    expect(response.status).toBe(401);
    expect(getIntegrationClient).not.toHaveBeenCalled();
  });

  it("lists the external projects for a user who manages the project's integration settings", async () => {
    const response = await call();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      projects: externalProjects,
    });
    expect(authorizeProjectAdminForProject).toHaveBeenCalledWith(member, 5);
    expect(db.projectIntegration.findFirst).toHaveBeenCalledWith({
      where: { projectId: 5, integrationId: 7, isActive: true },
      select: { id: true },
    });
  });

  it.each(["", "?projectId=abc", "?projectId=0", "?projectId=-3"])(
    "asks a user who is not a system admin for the project (%s)",
    async (query) => {
      const response = await call(query);

      expect(response.status).toBe(400);
      expect(authorizeProjectAdminForProject).not.toHaveBeenCalled();
      expect(getIntegrationClient).not.toHaveBeenCalled();
    }
  );

  it("refuses a user who does not manage the project's settings, before any tracker call", async () => {
    vi.mocked(authorizeProjectAdminForProject).mockResolvedValue({
      ok: false,
      status: 403,
      error: "Forbidden",
    });

    const response = await call();

    expect(response.status).toBe(403);
    expect(db.projectIntegration.findFirst).not.toHaveBeenCalled();
    expect(getIntegrationClient).not.toHaveBeenCalled();
  });

  it("refuses a project that does not use the integration", async () => {
    db.projectIntegration.findFirst.mockResolvedValue(null);

    const response = await call();

    expect(response.status).toBe(403);
    expect(getIntegrationClient).not.toHaveBeenCalled();
  });

  it("lists them for a system admin without naming a project", async () => {
    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: "admin-1", access: "ADMIN" },
    } as any);

    const response = await call("");

    expect(response.status).toBe(200);
    expect(authorizeProjectAdminForProject).not.toHaveBeenCalled();
    expect(db.projectIntegration.findFirst).not.toHaveBeenCalled();
    expect(getProjects).toHaveBeenCalled();
  });

  it("answers 404 when the integration is missing or inactive", async () => {
    db.integration.findFirst.mockResolvedValue(null);

    const response = await call();

    expect(response.status).toBe(404);
    expect(getIntegrationClient).not.toHaveBeenCalled();
  });

  it("asks an OAuth integration's user to authorize first", async () => {
    db.integration.findFirst.mockResolvedValue({
      id: 7,
      provider: "JIRA",
      authType: "OAUTH2",
    });
    db.userIntegrationAuth.findFirst.mockResolvedValue(null);

    const response = await call();

    expect(response.status).toBe(401);
    expect(getIntegrationClient).not.toHaveBeenCalled();
  });
});
