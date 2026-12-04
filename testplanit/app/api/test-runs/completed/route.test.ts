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
    testRuns: {
      count: vi.fn(),
      findMany: vi.fn(),
    },
  },
}));

vi.mock("~/utils/testResultTypes", () => ({
  AUTOMATED_TEST_RUN_TYPES: [
    "JUNIT",
    "TESTNG",
    "XUNIT",
    "NUNIT",
    "MOCHA",
    "CUCUMBER",
  ],
  MANUAL_TEST_RUN_TYPES: ["REGULAR", "HYBRID"],
}));

vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: vi.fn(),
}));

vi.mock("~/lib/api-token-auth", () => ({
  extractBearerToken: vi.fn(),
  authenticateApiTokenForMethod: vi.fn(),
}));

import { getServerSession } from "next-auth";
import {
  authenticateApiTokenForMethod,
  extractBearerToken,
} from "~/lib/api-token-auth";
import { baseDb } from "~/lib/db";
import { userHasProjectAccess } from "~/lib/services/projectAccess";

describe("Completed Test Runs API Route", () => {
  const mockSession = {
    user: {
      id: "user-123",
      name: "Test User",
      email: "test@example.com",
      access: "USER",
    },
  };

  const mockRun = {
    id: 1,
    name: "Sprint 1 Regression",
    isCompleted: true,
    testRunType: "REGULAR",
    completedAt: new Date("2024-01-15"),
    createdAt: new Date("2024-01-10"),
    note: null,
    docs: null,
    projectId: 1,
    configId: null,
    milestoneId: null,
    stateId: 1,
    forecastManual: null,
    forecastAutomated: null,
    configuration: null,
    milestone: null,
    state: {
      id: 1,
      name: "Done",
      icon: null,
      color: { id: 1, value: "#22c55e" },
    },
    createdBy: {
      id: "user-123",
      name: "Test User",
      email: "test@example.com",
      image: null,
    },
    project: { id: 1, name: "Test Project", note: null, iconUrl: null },
    tags: [],
    issues: [],
    _count: { testCases: 10, results: 8 },
  };

  const createRequest = (
    searchParams: Record<string, string> = {}
  ): NextRequest => {
    const url = new URL("http://localhost/api/test-runs/completed");
    url.searchParams.set("projectId", searchParams.projectId || "1");
    for (const [key, value] of Object.entries(searchParams)) {
      url.searchParams.set(key, value);
    }
    return { nextUrl: url } as unknown as NextRequest;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (getServerSession as any).mockResolvedValue(mockSession);
    (extractBearerToken as any).mockReturnValue(null);
    (userHasProjectAccess as any).mockResolvedValue(true);
    (baseDb.testRuns.count as any).mockResolvedValue(1);
    (baseDb.testRuns.findMany as any).mockResolvedValue([mockRun]);
  });

  describe("Authentication", () => {
    it("returns 401 when user is not authenticated", async () => {
      (getServerSession as any).mockResolvedValue(null);

      const request = createRequest();
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toBe("Unauthorized");
    });

    it("accepts an API token when there is no session, and asks about the token's user", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (extractBearerToken as any).mockReturnValue("tpi_token");
      (authenticateApiTokenForMethod as any).mockResolvedValue({
        authenticated: true,
        userId: "token-user",
      });

      const response = await GET(createRequest());

      expect(response.status).toBe(200);
      expect(userHasProjectAccess).toHaveBeenCalledWith(
        { id: "token-user" },
        expect.any(Number)
      );
    });

    it("answers 401 with the token error when the token is not valid", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (extractBearerToken as any).mockReturnValue("tpi_bad");
      (authenticateApiTokenForMethod as any).mockResolvedValue({
        authenticated: false,
        error: "Invalid API token",
        errorCode: "INVALID_TOKEN",
      });

      const response = await GET(createRequest());

      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        error: "Invalid API token",
        code: "INVALID_TOKEN",
      });
      expect(userHasProjectAccess).not.toHaveBeenCalled();
      expect(baseDb.testRuns.findMany).not.toHaveBeenCalled();
    });

    it("does not look at a token when the caller has a session", async () => {
      (extractBearerToken as any).mockReturnValue("tpi_token");

      const response = await GET(createRequest());

      expect(response.status).toBe(200);
      expect(authenticateApiTokenForMethod).not.toHaveBeenCalled();
    });

    it("returns 401 when session has no user", async () => {
      (getServerSession as any).mockResolvedValue({});

      const request = createRequest();
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toBe("Unauthorized");
    });
  });

  describe("Project access", () => {
    it("answers 404 and neither counts nor lists runs of a project the user cannot open", async () => {
      (userHasProjectAccess as any).mockResolvedValue(false);

      const request = createRequest({ projectId: "9" });
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(404);
      expect(data).toEqual({ error: "Project not found or access denied" });
      expect(userHasProjectAccess).toHaveBeenCalledWith(mockSession.user, 9);
      expect(baseDb.testRuns.count).not.toHaveBeenCalled();
      expect(baseDb.testRuns.findMany).not.toHaveBeenCalled();
    });

    it("lists the completed runs of the project it checked", async () => {
      const request = createRequest({ projectId: "9" });
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.runs).toHaveLength(1);
      expect(userHasProjectAccess).toHaveBeenCalledTimes(1);
      expect(userHasProjectAccess).toHaveBeenCalledWith(mockSession.user, 9);
      const countCall = (baseDb.testRuns.count as any).mock.calls[0][0];
      const findCall = (baseDb.testRuns.findMany as any).mock.calls[0][0];
      expect(countCall.where.projectId).toBe(9);
      expect(findCall.where.projectId).toBe(9);
    });

    it("still rejects a project id that is not a number before checking access", async () => {
      const request = createRequest({ projectId: "abc" });
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data).toEqual({ error: "Invalid project ID" });
      expect(userHasProjectAccess).not.toHaveBeenCalled();
      expect(baseDb.testRuns.count).not.toHaveBeenCalled();
    });
  });

  describe("Successful GET", () => {
    it("returns CompletedTestRunsResponse shape", async () => {
      const request = createRequest();
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data).toHaveProperty("runs");
      expect(data).toHaveProperty("totalCount");
      expect(data).toHaveProperty("pageCount");
    });

    it("returns correct totalCount and pageCount", async () => {
      (baseDb.testRuns.count as any).mockResolvedValue(50);

      const request = createRequest({ projectId: "1", pageSize: "25" });
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.totalCount).toBe(50);
      expect(data.pageCount).toBe(2);
    });

    it("filters only completed test runs", async () => {
      const request = createRequest({ projectId: "1" });
      await GET(request);

      expect(baseDb.testRuns.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            isCompleted: true,
            isDeleted: false,
          }),
        })
      );
    });

    it("applies search filter when search param is provided", async () => {
      const request = createRequest({ projectId: "1", search: "sprint" });
      await GET(request);

      const countCall = (baseDb.testRuns.count as any).mock.calls[0][0];
      expect(countCall.where).toHaveProperty("name");
      expect(countCall.where.name).toHaveProperty("contains", "sprint");
    });

    it("filters by manual run type when runType=manual", async () => {
      const request = createRequest({ projectId: "1", runType: "manual" });
      await GET(request);

      const countCall = (baseDb.testRuns.count as any).mock.calls[0][0];
      expect(countCall.where.testRunType).toEqual({
        in: ["REGULAR", "HYBRID"],
      });
    });

    it("filters by automated run types when runType=automated", async () => {
      const request = createRequest({ projectId: "1", runType: "automated" });
      await GET(request);

      const countCall = (baseDb.testRuns.count as any).mock.calls[0][0];
      expect(countCall.where.testRunType).toHaveProperty("in");
    });

    it("does not constrain participation by default", async () => {
      const request = createRequest({ projectId: "1" });
      await GET(request);

      const countCall = (baseDb.testRuns.count as any).mock.calls[0][0];
      expect(countCall.where).not.toHaveProperty("OR");
    });

    it("does not constrain participation when participant=all", async () => {
      const request = createRequest({ projectId: "1", participant: "all" });
      await GET(request);

      const countCall = (baseDb.testRuns.count as any).mock.calls[0][0];
      expect(countCall.where).not.toHaveProperty("OR");
    });

    // The three participation roles must stay in lockstep with the
    // contributor avatars on each run row (TestRunItem's MemberList): the
    // creator, case assignees, and result executors. Dropping one here would
    // silently hide runs the user demonstrably worked on.
    it("matches creator, assignee, or executor when participant=mine", async () => {
      const request = createRequest({ projectId: "1", participant: "mine" });
      await GET(request);

      const countCall = (baseDb.testRuns.count as any).mock.calls[0][0];
      expect(countCall.where.OR).toEqual([
        { createdById: "user-123" },
        { testCases: { some: { isDeleted: false, assignedToId: "user-123" } } },
        { results: { some: { isDeleted: false, executedById: "user-123" } } },
      ]);
    });

    it("scopes participation to the signed-in user", async () => {
      (getServerSession as any).mockResolvedValue({
        user: { ...mockSession.user, id: "someone-else" },
      });
      const request = createRequest({ projectId: "1", participant: "mine" });
      await GET(request);

      const countCall = (baseDb.testRuns.count as any).mock.calls[0][0];
      expect(countCall.where.OR[0]).toEqual({ createdById: "someone-else" });
    });

    // The count drives pagination, so an OR that reaches findMany but not
    // count would report more pages than the filtered list actually has.
    it("applies the participation filter to the count and the page alike", async () => {
      const request = createRequest({ projectId: "1", participant: "mine" });
      await GET(request);

      const countCall = (baseDb.testRuns.count as any).mock.calls[0][0];
      const findCall = (baseDb.testRuns.findMany as any).mock.calls[0][0];
      expect(findCall.where.OR).toEqual(countCall.where.OR);
    });

    it("combines the participation and run type filters", async () => {
      const request = createRequest({
        projectId: "1",
        participant: "mine",
        runType: "manual",
      });
      await GET(request);

      const countCall = (baseDb.testRuns.count as any).mock.calls[0][0];
      expect(countCall.where.testRunType).toEqual({
        in: ["REGULAR", "HYBRID"],
      });
      expect(countCall.where.OR).toHaveLength(3);
    });

    it("applies default pagination when not specified", async () => {
      const request = createRequest({ projectId: "1" });
      await GET(request);

      const findCall = (baseDb.testRuns.findMany as any).mock.calls[0][0];
      expect(findCall).toHaveProperty("skip", 0);
      expect(findCall).toHaveProperty("take", 25); // default pageSize
    });

    it("applies correct skip for page 2", async () => {
      (baseDb.testRuns.count as any).mockResolvedValue(50);

      const request = createRequest({
        projectId: "1",
        page: "2",
        pageSize: "10",
      });
      await GET(request);

      const findCall = (baseDb.testRuns.findMany as any).mock.calls[0][0];
      expect(findCall).toHaveProperty("skip", 10);
    });

    it("returns runs ordered by completedAt descending", async () => {
      const request = createRequest();
      await GET(request);

      const findCall = (baseDb.testRuns.findMany as any).mock.calls[0][0];
      expect(findCall.orderBy).toContainEqual({ completedAt: "desc" });
    });
  });

  describe("Error Handling", () => {
    it("returns 500 when database query fails", async () => {
      (baseDb.testRuns.count as any).mockRejectedValue(new Error("DB Error"));

      const request = createRequest();
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(500);
      expect(data.error).toBe("Failed to fetch completed test runs");
    });
  });
});
