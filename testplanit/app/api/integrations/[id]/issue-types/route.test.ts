import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-auth/next", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("~/server/auth", () => ({
  authOptions: {},
}));

vi.mock("@/lib/db", () => ({
  baseDb: {
    integration: { findUnique: vi.fn() },
    userIntegrationAuth: { findFirst: vi.fn() },
  },
}));

vi.mock("~/lib/services/projectAccess", () => ({
  externalProjectScope: vi.fn(),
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
import { RefreshTokenRevokedError } from "~/lib/integrations/errors";

import { GET } from "./route";

// A project member's scope: the external projects their projects link.
const linkedOnly = (defaultRef: string | null = null) => ({
  unrestricted: false,
  refs: new Set(["PROJ", "10001"]),
  defaultRef,
});

// A system admin's scope: every external project.
const anyExternalProject = {
  unrestricted: true,
  refs: new Set<string>(),
  defaultRef: null as string | null,
};

function call(id: string, query = "?projectKey=PROJ") {
  const request = new NextRequest(
    `http://localhost/api/integrations/${id}/issue-types${query}`
  );
  return GET(request, { params: Promise.resolve({ id }) });
}

const issueTypes = [{ id: "10001", name: "Bug" }];

describe("GET /api/integrations/[id]/issue-types", () => {
  const getAdapter = vi.fn();

  const useIntegration = (authType: string) =>
    vi.mocked(baseDb.integration.findUnique).mockResolvedValue({
      id: 7,
      provider: "JIRA",
      authType,
    } as any);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(externalProjectScope).mockResolvedValue(anyExternalProject);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: "user-1" },
    } as any);
    useIntegration("API_KEY");
    vi.mocked(IntegrationManager.getInstance).mockReturnValue({
      getAdapter,
    } as any);
    getAdapter.mockResolvedValue({
      getIssueTypes: vi.fn().mockResolvedValue(issueTypes),
    });
  });

  it("rejects an unauthenticated caller", async () => {
    vi.mocked(getServerSession).mockResolvedValue(null);

    const response = await call("7");

    expect(response.status).toBe(401);
    expect(getAdapter).not.toHaveBeenCalled();
  });

  it("returns the tracker's issue types on the integration's stored credentials", async () => {
    const response = await call("7");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ issueTypes });
    expect(getAdapter).toHaveBeenCalledWith("7", undefined, undefined);
  });

  it("requires the user's own token on an OAuth integration", async () => {
    useIntegration("OAUTH2");
    vi.mocked(baseDb.userIntegrationAuth.findFirst).mockResolvedValue(null);

    const response = await call("7");

    expect(response.status).toBe(401);
    expect(getAdapter).not.toHaveBeenCalled();
  });

  it("builds the adapter with the user's token on an OAuth integration", async () => {
    useIntegration("OAUTH2");
    vi.mocked(baseDb.userIntegrationAuth.findFirst).mockResolvedValue({
      id: "auth-1",
    } as any);

    const response = await call("7");

    expect(response.status).toBe(200);
    expect(getAdapter).toHaveBeenCalledWith("7", undefined, "user-1");
  });

  it("prompts the user to reconnect when their OAuth authorization is dead", async () => {
    useIntegration("OAUTH2");
    vi.mocked(baseDb.userIntegrationAuth.findFirst).mockResolvedValue({
      id: "auth-1",
    } as any);
    getAdapter.mockRejectedValue(
      new RefreshTokenRevokedError("JIRA", "refresh_token is invalid")
    );

    const response = await call("7");
    const data = await response.json();

    expect(response.status).toBe(401);
    expect(data.requiresAuth).toBe(true);
    expect(data.authUrl).toBe(
      "/api/integrations/oauth/jira/auth?integrationId=7&returnUrl=%2Fintegrations%2Fauth-complete"
    );
  });

  it("answers 500 for any other tracker failure", async () => {
    getAdapter.mockResolvedValue({
      getIssueTypes: vi.fn().mockRejectedValue(new Error("boom")),
    });

    const response = await call("7");

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: "Failed to fetch issue types",
    });
  });

  describe("labels for a project that classifies requirements by label", () => {
    const labels = [{ id: "requirement", name: "requirement" }];

    it("returns the tracker project's labels in place of its issue types", async () => {
      const getProjectLabels = vi.fn().mockResolvedValue(labels);
      const getIssueTypes = vi.fn();
      getAdapter.mockResolvedValue({ getIssueTypes, getProjectLabels });

      const response = await call("7", "?projectKey=PROJ&vocabulary=labels");

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ issueTypes: labels });
      expect(getProjectLabels).toHaveBeenCalledWith("PROJ");
      expect(getIssueTypes).not.toHaveBeenCalled();
    });

    it("returns none for a tracker that cannot list labels this way", async () => {
      const response = await call("7", "?projectKey=PROJ&vocabulary=labels");

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ issueTypes: [] });
    });

    it("refuses an unlinked external project's labels as it does its types", async () => {
      vi.mocked(externalProjectScope).mockResolvedValue(linkedOnly());

      const response = await call("7", "?projectKey=OTHER&vocabulary=labels");

      expect(response.status).toBe(403);
      expect(getAdapter).not.toHaveBeenCalled();
    });
  });

  it("answers 404 to a caller who can open no project that uses the integration", async () => {
    vi.mocked(externalProjectScope).mockResolvedValue(null);

    const response = await call("7");

    expect(response.status).toBe(404);
    expect(vi.mocked(externalProjectScope).mock.calls[0][1]).toBe(7);
    expect(getAdapter).not.toHaveBeenCalled();
  });

  describe("external projects a member may ask about", () => {
    const getIssueTypes = vi.fn();

    beforeEach(() => {
      vi.mocked(externalProjectScope).mockResolvedValue(linkedOnly());
      getIssueTypes.mockResolvedValue(issueTypes);
      getAdapter.mockResolvedValue({ getIssueTypes });
    });

    it("reads the issue types of a linked external project", async () => {
      const response = await call("7");

      expect(response.status).toBe(200);
      expect(getIssueTypes).toHaveBeenCalledWith("PROJ");
    });

    it("refuses an external project no project of theirs links, before any tracker call", async () => {
      const response = await call("7", "?projectKey=OTHER");

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({
        error: "This external project is not linked to a project you can open.",
      });
      expect(getAdapter).not.toHaveBeenCalled();
    });

    it("leaves a lookup on the user's own authorization to the tracker", async () => {
      useIntegration("OAUTH2");
      vi.mocked(baseDb.userIntegrationAuth.findFirst).mockResolvedValue({
        id: "auth-1",
      } as any);

      const response = await call("7", "?projectKey=OTHER");

      expect(response.status).toBe(200);
      expect(getIssueTypes).toHaveBeenCalledWith("OTHER");
    });

    it("falls back to the external project an older configuration of their projects names", async () => {
      vi.mocked(externalProjectScope).mockResolvedValue(linkedOnly("10001"));

      const response = await call("7", "");

      expect(response.status).toBe(200);
      expect(getIssueTypes).toHaveBeenCalledWith("10001");
    });

    it("asks a tracker with one list for every project without a project", async () => {
      const response = await call("7", "");

      expect(response.status).toBe(200);
      expect(getIssueTypes).toHaveBeenCalledWith("");
    });
  });
});
