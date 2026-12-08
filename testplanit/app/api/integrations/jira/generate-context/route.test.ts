import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Jira panel shows Generate Test Cases only when this endpoint names a
 * project, so it names only projects the mapped user could save cases for
 * the issue into.
 */

vi.mock("@/lib/services/forge-jira-auth", () => ({
  authenticateForgeWrite: vi.fn(),
  forgeUserHasProjectAccess: vi.fn(),
  forgeUserMayGenerateCases: vi.fn(),
  FORGE_CORS_HEADERS: {},
}));
vi.mock("@/lib/services/jira-panel-generation", () => ({
  getProjectReadiness: vi.fn(async () => ({
    hasActiveLlm: true,
    hasRepository: true,
    hasDefaultWorkflow: true,
  })),
  listGenerationProjects: vi.fn(),
  listProjectFolders: vi.fn(async () => []),
  listProjectTemplates: vi.fn(async () => []),
  suggestFolderForIssue: vi.fn(async () => null),
}));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));

import {
  authenticateForgeWrite,
  forgeUserHasProjectAccess,
  forgeUserMayGenerateCases,
} from "@/lib/services/forge-jira-auth";
import { listGenerationProjects } from "@/lib/services/jira-panel-generation";

import { GET } from "./route";

const call = (qs = "issueKey=ABC-1") =>
  GET(
    new NextRequest(
      `http://localhost/api/integrations/jira/generate-context?${qs}`
    )
  );

const PROJECTS = [
  { id: 3, name: "Admin Tool", isDefaultForIssue: true },
  { id: 4, name: "Android", isDefaultForIssue: false },
  { id: 8, name: "Web", isDefaultForIssue: false },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(authenticateForgeWrite).mockResolvedValue({
    ok: true,
    integrationId: 3,
    user: { id: "user-1" },
  } as never);
  vi.mocked(listGenerationProjects).mockResolvedValue(PROJECTS as never);
  vi.mocked(forgeUserHasProjectAccess).mockResolvedValue(true);
  vi.mocked(forgeUserMayGenerateCases).mockResolvedValue(true);
});

describe("GET /api/integrations/jira/generate-context", () => {
  it("lists every connected project the user may generate cases into", async () => {
    const res = await call();
    const body = await res.json();

    expect(body.projects.map((p: { id: number }) => p.id)).toEqual([3, 4, 8]);
    expect(body.selectedProjectId).toBe(3);
  });

  it("leaves out a project the user can open but may not generate cases into", async () => {
    vi.mocked(forgeUserMayGenerateCases).mockImplementation(
      async (_user, projectId) => projectId !== 3
    );

    const res = await call();
    const body = await res.json();

    expect(body.projects.map((p: { id: number }) => p.id)).toEqual([4, 8]);
    expect(body.selectedProjectId).toBe(4);
  });

  it("does not select a requested project the user may not generate cases into", async () => {
    vi.mocked(forgeUserMayGenerateCases).mockImplementation(
      async (_user, projectId) => projectId !== 8
    );

    const res = await call("issueKey=ABC-1&projectId=8");
    const body = await res.json();

    expect(body.selectedProjectId).toBe(3);
  });

  it("names no project when the user may generate cases into none", async () => {
    vi.mocked(forgeUserMayGenerateCases).mockResolvedValue(false);

    const res = await call();

    expect(await res.json()).toEqual({
      projects: [],
      selectedProjectId: null,
      templates: [],
      readiness: null,
    });
  });

  it("asks about the issue the panel is open on", async () => {
    await call("issueKey=ABC-1&issueId=10001");

    expect(forgeUserMayGenerateCases).toHaveBeenCalledWith(
      { id: "user-1" },
      3,
      3,
      { issueId: "10001", issueKey: "ABC-1" }
    );
  });

  it("leaves out a project the user cannot open without asking about its permissions", async () => {
    vi.mocked(forgeUserHasProjectAccess).mockImplementation(
      async (_user, projectId) => projectId !== 4
    );

    const res = await call();
    const body = await res.json();

    expect(body.projects.map((p: { id: number }) => p.id)).toEqual([3, 8]);
    expect(forgeUserMayGenerateCases).not.toHaveBeenCalledWith(
      expect.anything(),
      4
    );
  });
});
