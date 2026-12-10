import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-auth/next", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("~/server/auth", () => ({
  authOptions: {},
}));

vi.mock("~/lib/services/projectAccess", () => ({
  externalProjectScope: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  baseDb: {
    integration: { findUnique: vi.fn() },
    userIntegrationAuth: { findFirst: vi.fn() },
  },
}));

vi.mock("@/lib/integrations/IntegrationManager", () => ({
  IntegrationManager: {
    getInstance: vi.fn(),
  },
}));

import { IntegrationManager } from "@/lib/integrations/IntegrationManager";
import { baseDb } from "@/lib/db";
import { getServerSession } from "next-auth/next";
import { externalProjectScope } from "~/lib/services/projectAccess";

// A system admin's scope: every external project.
const anyExternalProject = {
  unrestricted: true,
  refs: new Set<string>(),
  defaultRef: null as string | null,
};
import { RefreshTokenRevokedError } from "~/lib/integrations/errors";

import { GET } from "./route";

// A project member's scope: the external projects their projects link.
const linkedOnly = (defaultRef: string | null = null) => ({
  unrestricted: false,
  refs: new Set(["PROJ", "10001"]),
  defaultRef,
});

const metadata = {
  labels: [{ id: "bug", name: "bug", color: "d73a4a" }],
  milestones: [{ id: "4", title: "v1.2", state: "open", dueOn: null }],
  assignees: [{ id: "alice", name: "alice" }],
  issueTypes: [],
};

function call(id: string, query = "") {
  const request = new NextRequest(
    `http://localhost/api/integrations/${id}/create-metadata${query}`
  );
  return GET(request, { params: Promise.resolve({ id }) });
}

describe("GET /api/integrations/[id]/create-metadata", () => {
  const getAdapter = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(externalProjectScope).mockResolvedValue(anyExternalProject);
    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: "user-1" },
    } as any);
    vi.mocked(baseDb.integration.findUnique).mockResolvedValue({
      id: 7,
      provider: "GITHUB",
      authType: "API_KEY",
    } as any);
    vi.mocked(IntegrationManager.getInstance).mockReturnValue({
      getAdapter,
    } as any);
  });

  it("answers 404 to a caller who can open no project that uses the integration", async () => {
    vi.mocked(externalProjectScope).mockResolvedValue(null);

    const response = await call("7", "?projectKey=PROJ");

    expect(response.status).toBe(404);
    expect(vi.mocked(externalProjectScope).mock.calls[0][1]).toBe(7);
    expect(getAdapter).not.toHaveBeenCalled();
  });

  it("rejects an unauthenticated caller", async () => {
    vi.mocked(getServerSession).mockResolvedValue(null);

    const response = await call("7", "?projectKey=o/r");

    expect(response.status).toBe(401);
    expect(getAdapter).not.toHaveBeenCalled();
  });

  it("answers 404 when the integration is missing or inactive", async () => {
    vi.mocked(baseDb.integration.findUnique).mockResolvedValue(null);

    const response = await call("7", "?projectKey=o/r");

    expect(response.status).toBe(404);
  });

  it("returns the adapter's lists for the requested project", async () => {
    const getCreateIssueMetadata = vi.fn().mockResolvedValue(metadata);
    getAdapter.mockResolvedValue({ getCreateIssueMetadata });

    const response = await call("7", "?projectKey=testowner%2Ftestrepo");

    expect(response.status).toBe(200);
    expect(getCreateIssueMetadata).toHaveBeenCalledWith("testowner/testrepo");
    await expect(response.json()).resolves.toEqual(metadata);
  });

  it("returns empty lists for a tracker that offers none", async () => {
    getAdapter.mockResolvedValue({});

    const response = await call("7", "?projectKey=KEY");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      labels: [],
      milestones: [],
      assignees: [],
      issueTypes: [],
    });
  });

  it("falls back to the project's saved key when none is given", async () => {
    vi.mocked(externalProjectScope).mockResolvedValue({
      ...anyExternalProject,
      defaultRef: "saved/repo",
    });
    const getCreateIssueMetadata = vi.fn().mockResolvedValue(metadata);
    getAdapter.mockResolvedValue({ getCreateIssueMetadata });

    const response = await call("7");

    expect(response.status).toBe(200);
    expect(getCreateIssueMetadata).toHaveBeenCalledWith("saved/repo");
  });

  it("requires the user's own token on an OAuth integration", async () => {
    vi.mocked(baseDb.integration.findUnique).mockResolvedValue({
      id: 7,
      provider: "GITHUB",
      authType: "OAUTH2",
    } as any);
    vi.mocked(baseDb.userIntegrationAuth.findFirst).mockResolvedValue(null);

    const response = await call("7", "?projectKey=o/r");

    expect(response.status).toBe(401);
    expect(getAdapter).not.toHaveBeenCalled();
  });

  it("builds the adapter with the user's token on an OAuth integration", async () => {
    vi.mocked(baseDb.integration.findUnique).mockResolvedValue({
      id: 7,
      provider: "GITHUB",
      authType: "OAUTH2",
    } as any);
    vi.mocked(baseDb.userIntegrationAuth.findFirst).mockResolvedValue({
      id: "auth-1",
    } as any);
    getAdapter.mockResolvedValue({
      getCreateIssueMetadata: vi.fn().mockResolvedValue(metadata),
    });

    await call("7", "?projectKey=o/r");

    expect(getAdapter).toHaveBeenCalledWith("7", undefined, "user-1");
  });

  it("prompts the user to reconnect when their OAuth authorization is dead", async () => {
    vi.mocked(baseDb.integration.findUnique).mockResolvedValue({
      id: 7,
      provider: "GITHUB",
      authType: "OAUTH2",
    } as any);
    vi.mocked(baseDb.userIntegrationAuth.findFirst).mockResolvedValue({
      id: "auth-1",
    } as any);
    getAdapter.mockRejectedValue(
      new RefreshTokenRevokedError("GITHUB", "bad_refresh_token")
    );

    const response = await call("7", "?projectKey=o/r");
    const data = await response.json();

    expect(response.status).toBe(401);
    expect(data.requiresAuth).toBe(true);
    expect(data.authUrl).toBe(
      "/api/integrations/oauth/github/auth?integrationId=7&returnUrl=%2Fintegrations%2Fauth-complete"
    );
  });

  describe("external projects a member may ask about", () => {
    const getCreateIssueMetadata = vi.fn();

    beforeEach(() => {
      vi.mocked(externalProjectScope).mockResolvedValue(linkedOnly());
      getCreateIssueMetadata.mockResolvedValue(metadata);
      getAdapter.mockResolvedValue({ getCreateIssueMetadata });
    });

    it("reads the create options of a linked external project", async () => {
      const response = await call("7", "?projectKey=PROJ");

      expect(response.status).toBe(200);
      expect(getCreateIssueMetadata).toHaveBeenCalledWith("PROJ");
    });

    it("refuses an external project no project of theirs links, before any tracker call", async () => {
      const response = await call("7", "?projectKey=other%2Frepo");

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({
        error: "This external project is not linked to a project you can open.",
      });
      expect(getAdapter).not.toHaveBeenCalled();
    });

    it("leaves a lookup on the user's own authorization to the tracker", async () => {
      vi.mocked(baseDb.integration.findUnique).mockResolvedValue({
        id: 7,
        provider: "GITHUB",
        authType: "OAUTH2",
      } as any);
      vi.mocked(baseDb.userIntegrationAuth.findFirst).mockResolvedValue({
        id: "auth-1",
      } as any);

      const response = await call("7", "?projectKey=other%2Frepo");

      expect(response.status).toBe(200);
      expect(getCreateIssueMetadata).toHaveBeenCalledWith("other/repo");
    });
  });
});
