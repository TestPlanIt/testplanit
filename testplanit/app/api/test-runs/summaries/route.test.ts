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
      findMany: vi.fn(),
    },
    $queryRaw: vi.fn(),
  },
}));

vi.mock("~/utils/testResultTypes", () => ({
  isAutomatedTestRunType: vi.fn(),
  isHybridTestRunType: vi.fn(() => false),
}));

vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: vi.fn(),
}));

import { getServerSession } from "next-auth";
import { baseDb } from "~/lib/db";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import {
  isAutomatedTestRunType,
  isHybridTestRunType,
} from "~/utils/testResultTypes";

describe("Test Run Summaries (Batch) API Route", () => {
  const mockSession = {
    user: {
      id: "user-123",
      name: "Test User",
      email: "test@example.com",
      access: "USER",
    },
  };

  const mockTestRuns = [
    {
      id: 1,
      testRunType: "REGULAR",
      forecastManual: null,
      projectId: 10,
      isCompleted: false,
      state: { workflowType: "IN_PROGRESS" },
      issues: [],
    },
    {
      id: 2,
      testRunType: "REGULAR",
      forecastManual: null,
      projectId: 10,
      isCompleted: true,
      state: { workflowType: "DONE" },
      issues: [],
    },
  ];

  const mockStatusCounts = [
    {
      testRunId: 1,
      statusId: 1,
      statusName: "Passed",
      colorValue: "#22c55e",
      count: BigInt(5),
      isCompleted: true,
    },
    {
      testRunId: 2,
      statusId: 2,
      statusName: "Failed",
      colorValue: "#ef4444",
      count: BigInt(2),
      isCompleted: false,
    },
  ];

  const createRequest = (
    searchParams: Record<string, string> = {}
  ): NextRequest => {
    const url = new URL("http://localhost/api/test-runs/summaries");
    for (const [key, value] of Object.entries(searchParams)) {
      url.searchParams.set(key, value);
    }
    return { nextUrl: url } as unknown as NextRequest;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (getServerSession as any).mockResolvedValue(mockSession);
    (userHasProjectAccess as any).mockResolvedValue(true);
    (isAutomatedTestRunType as any).mockReturnValue(false);
    (baseDb.testRuns.findMany as any).mockResolvedValue(mockTestRuns);
    // $queryRaw called multiple times: comments, status counts, elapsed, estimates, forecasts, case details
    (baseDb.$queryRaw as any).mockResolvedValue([]);
  });

  describe("Authentication", () => {
    it("returns 401 when user is not authenticated", async () => {
      (getServerSession as any).mockResolvedValue(null);

      const request = createRequest({ testRunIds: "1,2" });
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toBe("Unauthorized");
    });

    it("returns 401 when session has no user", async () => {
      (getServerSession as any).mockResolvedValue({});

      const request = createRequest({ testRunIds: "1,2" });
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toBe("Unauthorized");
    });
  });

  describe("Validation", () => {
    it("returns 400 when testRunIds param is missing", async () => {
      const request = createRequest();
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("testRunIds parameter is required");
    });

    it("returns 400 when testRunIds contains no valid IDs", async () => {
      const request = createRequest({ testRunIds: "abc,def" });
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("No valid test run IDs provided");
    });

    it("returns 400 when more than 100 test run IDs are provided", async () => {
      const ids = Array.from({ length: 101 }, (_, i) => i + 1).join(",");
      const request = createRequest({ testRunIds: ids });
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("Maximum 100 test runs per batch");
    });
  });

  describe("Project access", () => {
    const runsInTwoProjects = [
      { ...mockTestRuns[0], id: 1, projectId: 10 },
      { ...mockTestRuns[0], id: 2, projectId: 20 },
    ];

    beforeEach(() => {
      (baseDb.testRuns.findMany as any).mockImplementation(
        async ({ where }: { where: { id: { in: number[] } } }) =>
          runsInTwoProjects.filter((run) => where.id.in.includes(run.id))
      );
    });

    it("summarises only the runs of projects the user can open", async () => {
      (userHasProjectAccess as any).mockImplementation(
        async (_user: unknown, projectId: number) => projectId === 10
      );
      (baseDb.$queryRaw as any)
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([mockStatusCounts[0]]);

      const response = await GET(createRequest({ testRunIds: "1,2" }));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(Object.keys(data.summaries)).toEqual(["1"]);
      expect(data.summaries[1].totalCases).toBe(5);
      expect(userHasProjectAccess).toHaveBeenCalledTimes(2);
      expect(userHasProjectAccess).toHaveBeenCalledWith(mockSession.user, 10);
      expect(userHasProjectAccess).toHaveBeenCalledWith(mockSession.user, 20);
    });

    it("leaves the refused run's id out of every query after the first", async () => {
      (userHasProjectAccess as any).mockImplementation(
        async (_user: unknown, projectId: number) => projectId === 10
      );

      await GET(createRequest({ testRunIds: "1,2" }));

      const findManyCalls = (baseDb.testRuns.findMany as any).mock.calls;
      expect(findManyCalls[0][0].where).toEqual({ id: { in: [1, 2] } });
      expect(
        findManyCalls.slice(1).map((call: any[]) => call[0].where)
      ).toEqual([{ id: { in: [1] } }]);
      const rawQueryValues = (baseDb.$queryRaw as any).mock.calls.map(
        (call: any[]) => call.slice(1)
      );
      expect(rawQueryValues.length).toBeGreaterThan(0);
      for (const values of rawQueryValues) {
        const idLists = values.filter(Array.isArray);
        expect(idLists.length).toBeGreaterThan(0);
        for (const ids of idLists) expect(ids).toEqual([1]);
      }
    });

    it("asks about each project once, however many of its runs are requested", async () => {
      (baseDb.testRuns.findMany as any).mockResolvedValue(mockTestRuns);

      const response = await GET(createRequest({ testRunIds: "1,2" }));
      const data = await response.json();

      expect(Object.keys(data.summaries)).toEqual(["1", "2"]);
      expect(userHasProjectAccess).toHaveBeenCalledTimes(1);
      expect(userHasProjectAccess).toHaveBeenCalledWith(mockSession.user, 10);
    });

    it("answers with no summaries and runs no further query when every run is refused", async () => {
      (userHasProjectAccess as any).mockResolvedValue(false);

      const response = await GET(createRequest({ testRunIds: "1,2" }));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data).toEqual({ summaries: {} });
      expect(baseDb.$queryRaw).not.toHaveBeenCalled();
      expect(baseDb.testRuns.findMany).toHaveBeenCalledTimes(1);
    });
  });

  describe("Successful GET", () => {
    it("returns empty summaries object when no test runs found", async () => {
      (baseDb.testRuns.findMany as any).mockResolvedValue([]);

      const request = createRequest({ testRunIds: "999" });
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data).toHaveProperty("summaries");
      expect(data.summaries).toEqual({});
    });

    it("returns summaries keyed by test run ID", async () => {
      // Set up more realistic mock data so summaries are built
      (baseDb.$queryRaw as any)
        .mockResolvedValueOnce([]) // comments counts
        .mockResolvedValueOnce(mockStatusCounts) // status counts
        .mockResolvedValueOnce([
          { testRunId: 1, totalElapsed: BigInt(300) },
          { testRunId: 2, totalElapsed: BigInt(150) },
        ]) // elapsed
        .mockResolvedValueOnce([]) // estimates
        .mockResolvedValueOnce([]); // case details

      const request = createRequest({ testRunIds: "1,2" });
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data).toHaveProperty("summaries");
      // summaries should have entries for both test run IDs
      expect(Object.keys(data.summaries).length).toBeGreaterThan(0);
    });

    it("sums the estimates of the cases still to run, whether or not they hold a result", async () => {
      const request = createRequest({ testRunIds: "1,2" });
      await GET(request);

      const call = (baseDb.$queryRaw as any).mock.calls.find((args: any[]) =>
        (args[0] as string[]).join("?").includes('"totalEstimate"')
      );
      expect(call).toBeDefined();
      const [strings, ...values] = call;
      const sql = (strings as string[]).join("?");
      expect(sql).toContain('AND (es.id IS NULL OR es."systemName" = ?)');
      expect(sql).not.toContain("TestRunResults");
      expect(values).toContain("untested");
    });

    // A run-case with no status has never been executed: Pending while its
    // run is open, Untested once the run is completed and locked.
    it("labels never-executed cases Pending on open runs and Untested on completed runs", async () => {
      const unexecuted = (testRunId: number) => ({
        testRunId,
        statusId: null,
        statusName: null,
        colorValue: "#9ca3af",
        quarantined: false,
        count: BigInt(4),
        isCompleted: null,
      });
      const unexecutedCase = (testRunId: number) => ({
        testRunId,
        id: testRunId * 100,
        repositoryCaseId: 7,
        configurationName: null,
        caseName: "Login works",
        statusId: null,
        statusName: null,
        colorValue: "#9ca3af",
        estimate: null,
        isPending: true,
        statusOrder: null,
        quarantined: false,
      });
      (baseDb.$queryRaw as any)
        .mockResolvedValueOnce([]) // comments counts
        .mockResolvedValueOnce([unexecuted(1), unexecuted(2)]) // status counts
        .mockResolvedValueOnce([]) // elapsed
        .mockResolvedValueOnce([]) // estimates
        .mockResolvedValueOnce([unexecutedCase(1), unexecutedCase(2)]) // case details
        .mockResolvedValueOnce([]); // result windows

      const response = await GET(createRequest({ testRunIds: "1,2" }));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.summaries[1].isCompleted).toBe(false);
      expect(data.summaries[1].statusCounts[0].statusName).toBe("Pending");
      expect(data.summaries[1].caseDetails[0].statusName).toBe("Pending");
      expect(data.summaries[2].isCompleted).toBe(true);
      expect(data.summaries[2].statusCounts[0].statusName).toBe("Untested");
      expect(data.summaries[2].caseDetails[0].statusName).toBe("Untested");
    });

    it("marks a case pending only when it has no live result, and returns its latest result's details", async () => {
      const executedAt = new Date("2026-12-01T09:30:00.000Z");
      (baseDb.$queryRaw as any)
        .mockResolvedValueOnce([]) // comments counts
        .mockResolvedValueOnce([]) // status counts
        .mockResolvedValueOnce([]) // elapsed
        .mockResolvedValueOnce([]) // estimates
        .mockResolvedValueOnce([
          {
            testRunId: 1,
            id: 100,
            repositoryCaseId: 7,
            configurationName: null,
            caseName: "Login works",
            statusId: 9,
            statusName: "Untested",
            colorValue: "#9ca3af",
            executedAt,
            executedByName: "Ada",
            elapsed: 90,
            estimate: 60,
            isPending: false,
            resultCount: BigInt(2),
            statusOrder: 1,
            quarantined: false,
          },
          {
            testRunId: 1,
            id: 101,
            repositoryCaseId: 8,
            configurationName: null,
            caseName: "Logout works",
            statusId: null,
            statusName: null,
            colorValue: "#9ca3af",
            executedAt: null,
            executedByName: null,
            elapsed: null,
            estimate: 30,
            isPending: true,
            resultCount: null,
            statusOrder: null,
            quarantined: false,
          },
        ]) // case details
        .mockResolvedValueOnce([]); // result windows

      const response = await GET(createRequest({ testRunIds: "1" }));
      const data = await response.json();

      expect(data.summaries[1].caseDetails).toEqual([
        expect.objectContaining({
          isPending: false,
          executedAt: executedAt.toISOString(),
          executedByName: "Ada",
          elapsed: 90,
          resultCount: 2,
        }),
        expect.objectContaining({
          isPending: true,
          executedAt: null,
          executedByName: null,
          resultCount: 0,
        }),
      ]);

      const call = (baseDb.$queryRaw as any).mock.calls.find((args: any[]) =>
        (args[0] as string[]).join("?").includes('"caseName"')
      );
      const sql = (call[0] as string[]).join("?");
      expect(sql).toContain('(lr."testRunCaseId" IS NULL) as "isPending"');
      expect(sql).toContain('trr."isDeleted" = false');
      expect(sql).not.toContain('s."isCompleted" = false');
    });

    it("returns each run's execution window, null where there are no results", async () => {
      (baseDb.$queryRaw as any)
        .mockResolvedValueOnce([]) // comments counts
        .mockResolvedValueOnce(mockStatusCounts) // status counts
        .mockResolvedValueOnce([]) // elapsed
        .mockResolvedValueOnce([]) // estimates
        .mockResolvedValueOnce([]) // case details
        .mockResolvedValueOnce([
          {
            testRunId: 1,
            firstResultAt: new Date("2026-07-16T10:00:00.000Z"),
            lastResultAt: new Date("2026-07-22T15:30:00.000Z"),
          },
        ]); // result windows — run 2 has no results

      const request = createRequest({ testRunIds: "1,2" });
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.summaries[1].firstResultAt).toBe("2026-07-16T10:00:00.000Z");
      expect(data.summaries[1].lastResultAt).toBe("2026-07-22T15:30:00.000Z");
      expect(data.summaries[2].firstResultAt).toBeNull();
      expect(data.summaries[2].lastResultAt).toBeNull();
    });

    it("spans a hybrid run's window over its automated results when it has no manual ones", async () => {
      (baseDb.testRuns.findMany as any).mockResolvedValue([
        {
          id: 7,
          testRunType: "HYBRID",
          forecastManual: null,
          projectId: 10,
          createdAt: new Date("2026-10-15T23:10:00.000Z"),
          state: { workflowType: "IN_PROGRESS" },
          issues: [],
        },
      ]);
      (isHybridTestRunType as any).mockImplementation(
        (type: string) => type === "HYBRID"
      );
      (baseDb.$queryRaw as any)
        .mockResolvedValueOnce([]) // comments counts
        .mockResolvedValueOnce([]) // manual status counts
        .mockResolvedValueOnce([]) // manual elapsed
        .mockResolvedValueOnce([]) // manual estimates
        .mockResolvedValueOnce([]) // manual case details
        .mockResolvedValueOnce([]) // manual result windows — none: results came by import
        .mockResolvedValueOnce([
          {
            testRunId: 7,
            status: "PASSED",
            testType: "JUNIT",
            count: BigInt(16),
          },
        ]) // automated result aggregates
        .mockResolvedValueOnce([]) // automated time totals
        .mockResolvedValueOnce([
          {
            testRunId: 7,
            firstResultAt: new Date("2026-10-15T23:16:17.661Z"),
            lastResultAt: new Date("2026-10-15T23:21:57.425Z"),
          },
        ]) // automated result windows
        .mockResolvedValueOnce([]); // import activity

      const response = await GET(createRequest({ testRunIds: "7" }));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.summaries[7].testRunType).toBe("HYBRID");
      expect(data.summaries[7].junitSummary?.totalTests).toBe(16);
      expect(data.summaries[7].firstResultAt).toBe("2026-10-15T23:16:17.661Z");
      expect(data.summaries[7].lastResultAt).toBe("2026-10-15T23:21:57.425Z");
    });

    it("parses comma-separated test run IDs correctly", async () => {
      const request = createRequest({ testRunIds: "1, 2, 3" });
      await GET(request);

      const findManyCall = (baseDb.testRuns.findMany as any).mock.calls[0][0];
      expect(findManyCall.where.id.in).toEqual([1, 2, 3]);
    });

    it("ignores invalid IDs in the list and processes valid ones", async () => {
      const request = createRequest({ testRunIds: "1,abc,2" });
      await GET(request);

      const findManyCall = (baseDb.testRuns.findMany as any).mock.calls[0][0];
      expect(findManyCall.where.id.in).toEqual([1, 2]);
    });
  });

  describe("Error Handling", () => {
    it("returns 500 when database query fails", async () => {
      (baseDb.testRuns.findMany as any).mockRejectedValue(
        new Error("DB Error")
      );

      const request = createRequest({ testRunIds: "1,2" });
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(500);
      expect(data.error).toBe("Failed to fetch test run summaries");
    });
  });
});
