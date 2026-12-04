import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("~/server/auth", () => ({
  authOptions: {},
}));

vi.mock("~/lib/db", () => ({
  baseDb: {
    sessions: {
      findUnique: vi.fn(),
    },
    issue: {
      findMany: vi.fn(),
    },
    $queryRaw: vi.fn(),
  },
}));

vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: vi.fn(),
}));

import { getServerSession } from "next-auth";
import { baseDb } from "~/lib/db";
import { userHasProjectAccess } from "~/lib/services/projectAccess";

describe("Session Summary API Route", () => {
  const mockSession = {
    user: {
      id: "user-123",
      name: "Test User",
      email: "test@example.com",
      access: "USER",
    },
  };

  const mockSessionData = {
    id: 1,
    projectId: 7,
    estimate: 3600,
    issues: [
      {
        id: 10,
        name: "BUG-001",
        title: "Login fails on mobile",
        externalId: "123",
        externalKey: "BUG-001",
        externalUrl: "https://jira.example.com/BUG-001",
        externalStatus: "Open",
        data: null,
        integrationId: 5,
        lastSyncedAt: null,
        integration: {
          id: 5,
          provider: "JIRA",
          name: "Jira Integration",
        },
      },
    ],
  };

  const mockResults = [
    {
      id: 100,
      createdAt: new Date("2024-01-01T10:00:00Z"),
      elapsed: 300,
      statusId: 1,
      statusName: "Passed",
      statusColorValue: "#22c55e",
    },
    {
      id: 101,
      createdAt: new Date("2024-01-01T10:05:00Z"),
      elapsed: 150,
      statusId: 2,
      statusName: "Failed",
      statusColorValue: "#ef4444",
    },
  ];

  const createRequest = (
    sessionId: string = "1"
  ): [NextRequest, { params: Promise<{ sessionId: string }> }] => {
    const request = {} as NextRequest;
    return [request, { params: Promise.resolve({ sessionId }) }];
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (getServerSession as any).mockResolvedValue(mockSession);
    (userHasProjectAccess as any).mockResolvedValue(true);
    (baseDb.sessions.findUnique as any).mockResolvedValue(mockSessionData);
    (baseDb.$queryRaw as any)
      .mockResolvedValueOnce(mockResults) // session results
      .mockResolvedValueOnce([]) // issue links
      .mockResolvedValueOnce([{ count: BigInt(3) }]); // comments count
    (baseDb.issue.findMany as any).mockResolvedValue([]);
  });

  describe("Authentication", () => {
    it("returns 401 when user is not authenticated", async () => {
      (getServerSession as any).mockResolvedValue(null);

      const [request, context] = createRequest();
      const response = await GET(request, context);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toBe("Unauthorized");
    });

    it("returns 401 when session has no user", async () => {
      (getServerSession as any).mockResolvedValue({});

      const [request, context] = createRequest();
      const response = await GET(request, context);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toBe("Unauthorized");
    });
  });

  describe("Validation", () => {
    it("returns 400 for invalid (non-numeric) session ID", async () => {
      const [request, context] = createRequest("not-a-number");
      const response = await GET(request, context);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("Invalid session ID");
    });
  });

  describe("Not Found", () => {
    it("returns 404 when session does not exist", async () => {
      (baseDb.sessions.findUnique as any).mockResolvedValue(null);

      const [request, context] = createRequest();
      const response = await GET(request, context);
      const data = await response.json();

      expect(response.status).toBe(404);
      expect(data.error).toBe("Session not found");
    });
  });

  describe("Project access", () => {
    it("answers 404 and reads nothing more when the user cannot open the session's project", async () => {
      (userHasProjectAccess as any).mockResolvedValue(false);

      const [request, context] = createRequest();
      const response = await GET(request, context);
      const data = await response.json();

      expect(response.status).toBe(404);
      expect(data).toEqual({ error: "Session not found" });
      expect(userHasProjectAccess).toHaveBeenCalledWith(mockSession.user, 7);
      expect(baseDb.$queryRaw).not.toHaveBeenCalled();
      expect(baseDb.issue.findMany).not.toHaveBeenCalled();
    });

    it("answers a session that does not exist the same way, without a project check", async () => {
      (baseDb.sessions.findUnique as any).mockResolvedValue(null);

      const [request, context] = createRequest();
      const response = await GET(request, context);
      const data = await response.json();

      expect(response.status).toBe(404);
      expect(data).toEqual({ error: "Session not found" });
      expect(userHasProjectAccess).not.toHaveBeenCalled();
      expect(baseDb.$queryRaw).not.toHaveBeenCalled();
    });

    it("checks the session's own project before returning its summary", async () => {
      const [request, context] = createRequest();
      const response = await GET(request, context);

      expect(response.status).toBe(200);
      expect(baseDb.sessions.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 1 },
          select: expect.objectContaining({ projectId: true }),
        })
      );
      expect(userHasProjectAccess).toHaveBeenCalledTimes(1);
      expect(userHasProjectAccess).toHaveBeenCalledWith(mockSession.user, 7);
    });
  });

  describe("Successful GET", () => {
    it("returns SessionSummaryData shape on success", async () => {
      const [request, context] = createRequest();
      const response = await GET(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data).toHaveProperty("sessionId", 1);
      expect(data).toHaveProperty("estimate");
      expect(data).toHaveProperty("totalElapsed");
      expect(data).toHaveProperty("commentsCount");
      expect(data).toHaveProperty("results");
      expect(data).toHaveProperty("sessionIssues");
      expect(data).toHaveProperty("resultIssues");
    });

    it("returns the execution window from the earliest and latest result", async () => {
      const [request, context] = createRequest();
      const response = await GET(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.firstResultAt).toBe("2024-01-01T10:00:00.000Z");
      expect(data.lastResultAt).toBe("2024-01-01T10:05:00.000Z");
    });

    it("calculates totalElapsed from all results", async () => {
      const [request, context] = createRequest();
      const response = await GET(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      // 300 + 150 = 450
      expect(data.totalElapsed).toBe(450);
    });

    it("converts comments count BigInt to number", async () => {
      const [request, context] = createRequest();
      const response = await GET(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.commentsCount).toBe(3);
      expect(typeof data.commentsCount).toBe("number");
    });

    it("includes results with status info and issue IDs", async () => {
      const [request, context] = createRequest();
      const response = await GET(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.results).toHaveLength(2);
      expect(data.results[0]).toHaveProperty("id", 100);
      expect(data.results[0]).toHaveProperty("statusName", "Passed");
      expect(data.results[0]).toHaveProperty("issueIds");
      expect(Array.isArray(data.results[0].issueIds)).toBe(true);
    });

    it("includes session issues in response", async () => {
      const [request, context] = createRequest();
      const response = await GET(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.sessionIssues).toHaveLength(1);
      expect(data.sessionIssues[0].name).toBe("BUG-001");
    });

    it("links result issues when results have issue associations", async () => {
      // Reset mocks to provide issue link data
      (baseDb.$queryRaw as any)
        .mockReset()
        .mockResolvedValueOnce(mockResults)
        .mockResolvedValueOnce([{ sessionResultId: 100, issueId: 20 }]) // issue link
        .mockResolvedValueOnce([{ count: BigInt(0) }]); // comments count

      const mockIssue = {
        id: 20,
        name: "BUG-002",
        title: "Another bug",
        externalId: null,
        externalKey: null,
        externalUrl: null,
        externalStatus: null,
        data: null,
        integrationId: null,
        lastSyncedAt: null,
        integration: null,
      };
      (baseDb.issue.findMany as any).mockResolvedValue([mockIssue]);

      const [request, context] = createRequest();
      const response = await GET(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.resultIssues).toHaveLength(1);
      expect(data.resultIssues[0].id).toBe(20);
      // The result with id 100 should have issueId 20 linked
      const result100 = data.results.find((r: any) => r.id === 100);
      expect(result100.issueIds).toContain(20);
    });

    it("returns estimate from session", async () => {
      const [request, context] = createRequest();
      const response = await GET(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.estimate).toBe(3600);
    });

    it("handles session with no results gracefully", async () => {
      (baseDb.$queryRaw as any)
        .mockReset()
        .mockResolvedValueOnce([]) // no results
        .mockResolvedValueOnce([{ count: BigInt(0) }]); // comments count

      const [request, context] = createRequest();
      const response = await GET(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.results).toHaveLength(0);
      expect(data.totalElapsed).toBe(0);
      expect(data.firstResultAt).toBeNull();
      expect(data.lastResultAt).toBeNull();
    });
  });

  describe("Error Handling", () => {
    it("returns 500 when database query fails", async () => {
      (baseDb.sessions.findUnique as any).mockRejectedValue(
        new Error("DB Error")
      );

      const [request, context] = createRequest();
      const response = await GET(request, context);
      const data = await response.json();

      expect(response.status).toBe(500);
      expect(data.error).toBe("Failed to fetch session summary");
    });
  });
});
