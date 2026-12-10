import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock dependencies before importing the route handler.
vi.mock("next-auth", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("~/server/auth", () => ({
  authOptions: {},
}));

vi.mock("@/lib/auth/utils", () => ({
  getEnhancedDb: vi.fn(),
}));

vi.mock("~/lib/services/projectAccess", () => ({
  trackerIssueReadScope: vi.fn(),
}));

vi.mock("@/lib/integrations/IntegrationManager", () => ({
  IntegrationManager: {
    getInstance: vi.fn(),
  },
}));

import { IntegrationManager } from "@/lib/integrations/IntegrationManager";
import { getEnhancedDb } from "@/lib/auth/utils";
import { getServerSession } from "next-auth";
import { trackerIssueReadScope } from "~/lib/services/projectAccess";

import { GET } from "./route";

const buildRequest = (qs: string): NextRequest => {
  const url = new URL(`http://localhost/api/integrations/linked-issues?${qs}`);
  return new NextRequest(url.toString());
};

const mockSession = {
  user: { id: "user-1", name: "Test User", email: "test@example.com" },
};

const mockDb = {
  projectIntegration: {
    findFirst: vi.fn(),
  },
};

const mockGetAdapter = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  (getEnhancedDb as any).mockResolvedValue(mockDb);
  (trackerIssueReadScope as any).mockResolvedValue({
    unrestricted: true,
    refs: new Set<string>(),
    defaultRef: null,
  });
  (IntegrationManager.getInstance as any).mockReturnValue({
    getAdapter: mockGetAdapter,
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/integrations/linked-issues", () => {
  it("returns 401 when there is no session", async () => {
    (getServerSession as any).mockResolvedValue(null);

    const response = await GET(buildRequest("projectId=42&issueKey=PROJ-1"));
    const data = await response.json();

    expect(response.status).toBe(401);
    expect(data.error).toBe("Unauthorized");
  });

  it("returns 400 when projectId is missing", async () => {
    (getServerSession as any).mockResolvedValue(mockSession);

    const response = await GET(buildRequest("issueKey=PROJ-1"));
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(String(data.error)).toMatch(/projectId/i);
  });

  it("returns 400 when issueKey is missing", async () => {
    (getServerSession as any).mockResolvedValue(mockSession);

    const response = await GET(buildRequest("projectId=42"));
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(String(data.error)).toMatch(/issueKey/i);
  });

  it("returns 400 when projectId is non-numeric", async () => {
    (getServerSession as any).mockResolvedValue(mockSession);

    const response = await GET(buildRequest("projectId=foo&issueKey=PROJ-1"));
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(String(data.error)).toMatch(/projectId/i);
  });

  it("returns 400 when issueKey contains query/fragment chars", async () => {
    (getServerSession as any).mockResolvedValue(mockSession);

    const response = await GET(
      buildRequest("projectId=42&issueKey=PROJ-1%3Ffields%3D*all")
    );
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(String(data.error)).toMatch(/issueKey/i);
  });

  it.each(["PROJ-1%23fragment", "%2338%3Fx", "a%23b%2312x"])(
    "returns 400 when a # in issueKey does not introduce the trailing number (%s)",
    async (issueKey) => {
      (getServerSession as any).mockResolvedValue(mockSession);

      const response = await GET(
        buildRequest(`projectId=42&issueKey=${issueKey}`)
      );
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(String(data.error)).toMatch(/issueKey/i);
    }
  );

  it.each([
    ["%2338", "#38"],
    ["owner%2Frepo%2312", "owner/repo#12"],
  ])(
    "accepts a key that names its issue by #number (%s)",
    async (encoded, issueKey) => {
      (getServerSession as any).mockResolvedValue(mockSession);
      mockDb.projectIntegration.findFirst.mockResolvedValue({
        id: "pi-cuid",
        projectId: 42,
        integrationId: 7,
        isActive: true,
      });
      const getLinkedIssues = vi.fn().mockResolvedValueOnce([]);
      mockGetAdapter.mockResolvedValue({ getLinkedIssues });

      const response = await GET(
        buildRequest(`projectId=42&issueKey=${encoded}`)
      );

      expect(response.status).toBe(200);
      expect(getLinkedIssues).toHaveBeenCalledWith(issueKey);
    }
  );

  it("returns 400 when issueKey is suspiciously long", async () => {
    (getServerSession as any).mockResolvedValue(mockSession);

    const longKey = "A".repeat(201);
    const response = await GET(
      buildRequest(`projectId=42&issueKey=${longKey}`)
    );
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(String(data.error)).toMatch(/issueKey/i);
  });

  it("returns 404 when no active issue integration exists for the project", async () => {
    (getServerSession as any).mockResolvedValue(mockSession);
    mockDb.projectIntegration.findFirst.mockResolvedValue(null);

    const response = await GET(buildRequest("projectId=42&issueKey=PROJ-1"));
    const data = await response.json();

    expect(response.status).toBe(404);
    expect(String(data.error)).toMatch(/integration/i);
  });

  it("returns 404 when IntegrationManager.getAdapter returns null", async () => {
    (getServerSession as any).mockResolvedValue(mockSession);
    mockDb.projectIntegration.findFirst.mockResolvedValue({
      id: "pi-cuid",
      projectId: 42,
      integrationId: 7,
      isActive: true,
    });
    mockGetAdapter.mockResolvedValue(null);

    const response = await GET(buildRequest("projectId=42&issueKey=PROJ-1"));
    const data = await response.json();

    expect(response.status).toBe(404);
    expect(String(data.error)).toMatch(/adapter/i);
  });

  it("returns 200 with refs on the happy path", async () => {
    (getServerSession as any).mockResolvedValue(mockSession);
    mockDb.projectIntegration.findFirst.mockResolvedValue({
      id: "pi-cuid",
      projectId: 42,
      integrationId: 7,
      isActive: true,
    });
    const getLinkedIssues = vi
      .fn()
      .mockResolvedValueOnce([
        { id: "200", key: "PROJ-2", linkType: "blocks", direction: "outward" },
      ]);
    mockGetAdapter.mockResolvedValue({ getLinkedIssues });

    const response = await GET(buildRequest("projectId=42&issueKey=PROJ-1"));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toEqual({
      refs: [
        { id: "200", key: "PROJ-2", linkType: "blocks", direction: "outward" },
      ],
    });
    expect(getLinkedIssues).toHaveBeenCalledTimes(1);
    expect(getLinkedIssues).toHaveBeenCalledWith("PROJ-1");
    expect(mockGetAdapter).toHaveBeenCalledWith("7");
  });

  it("returns 200 with empty refs when adapter does not implement getLinkedIssues", async () => {
    (getServerSession as any).mockResolvedValue(mockSession);
    mockDb.projectIntegration.findFirst.mockResolvedValue({
      id: "pi-cuid",
      projectId: 42,
      integrationId: 7,
      isActive: true,
    });
    mockGetAdapter.mockResolvedValue({});

    const response = await GET(buildRequest("projectId=42&issueKey=PROJ-1"));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toEqual({ refs: [] });
  });

  it("returns 200 fail-soft with empty refs when adapter.getLinkedIssues throws", async () => {
    (getServerSession as any).mockResolvedValue(mockSession);
    mockDb.projectIntegration.findFirst.mockResolvedValue({
      id: "pi-cuid",
      projectId: 42,
      integrationId: 7,
      isActive: true,
    });
    const getLinkedIssues = vi
      .fn()
      .mockRejectedValueOnce(new Error("upstream boom"));
    mockGetAdapter.mockResolvedValue({ getLinkedIssues });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const response = await GET(buildRequest("projectId=42&issueKey=PROJ-1"));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toEqual({ refs: [] });
    expect(warnSpy).toHaveBeenCalledTimes(1);

    warnSpy.mockRestore();
  });

  describe("whose links a member may read", () => {
    const links = [
      { id: "200", key: "PROJ-2", linkType: "blocks", direction: "outward" },
    ];
    const getIssue = vi.fn();
    const getLinkedIssues = vi.fn();

    beforeEach(() => {
      (getServerSession as any).mockResolvedValue(mockSession);
      mockDb.projectIntegration.findFirst.mockResolvedValue({
        id: "pi-cuid",
        projectId: 42,
        integrationId: 7,
        isActive: true,
      });
      getLinkedIssues.mockResolvedValue(links);
      mockGetAdapter.mockResolvedValue({ getIssue, getLinkedIssues });
    });

    it("reads them without fetching the issue when TestPlanIt holds it and the user may read it", async () => {
      const response = await GET(buildRequest("projectId=42&issueKey=PROJ-1"));

      expect(response.status).toBe(200);
      expect(trackerIssueReadScope).toHaveBeenCalledWith(
        mockSession.user,
        7,
        "PROJ-1"
      );
      expect(getIssue).not.toHaveBeenCalled();
      expect(await response.json()).toEqual({ refs: links });
    });

    it("answers 404 and asks the tracker nothing for a user who may not use the integration", async () => {
      (trackerIssueReadScope as any).mockResolvedValue(null);

      const response = await GET(buildRequest("projectId=42&issueKey=PROJ-1"));

      expect(response.status).toBe(404);
      expect(getIssue).not.toHaveBeenCalled();
      expect(getLinkedIssues).not.toHaveBeenCalled();
    });

    describe("for an issue TestPlanIt does not hold yet", () => {
      beforeEach(() => {
        (trackerIssueReadScope as any).mockResolvedValue({
          unrestricted: false,
          refs: new Set(["PROJ", "10001"]),
          defaultRef: null,
        });
      });

      it("reads them when the issue belongs to a linked external project", async () => {
        getIssue.mockResolvedValue({ key: "PROJ-1", project: { key: "PROJ" } });

        const response = await GET(
          buildRequest("projectId=42&issueKey=PROJ-1")
        );

        expect(response.status).toBe(200);
        expect(getIssue).toHaveBeenCalledWith("PROJ-1");
        expect(await response.json()).toEqual({ refs: links });
      });

      it("answers 404 without reading the links when it belongs to another external project", async () => {
        getIssue.mockResolvedValue({
          key: "SECRET-1",
          project: { id: "10002", key: "SECRET" },
        });

        const response = await GET(
          buildRequest("projectId=42&issueKey=SECRET-1")
        );

        expect(response.status).toBe(404);
        expect(getLinkedIssues).not.toHaveBeenCalled();
      });

      it("answers 404 without reading the links when the issue cannot be read", async () => {
        getIssue.mockRejectedValue(new Error("Jira API error (404)"));

        const response = await GET(
          buildRequest("projectId=42&issueKey=PROJ-999")
        );

        expect(response.status).toBe(404);
        expect(getLinkedIssues).not.toHaveBeenCalled();
      });
    });
  });
});
