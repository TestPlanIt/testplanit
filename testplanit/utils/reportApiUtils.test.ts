import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock server-side dependencies before importing the module
vi.mock("@/lib/db", () => ({
  baseDb: {},
}));

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("~/server/auth", () => ({
  authOptions: {},
}));

vi.mock("~/lib/auth/utils", () => ({
  getEnhancedDb: vi.fn(),
}));

vi.mock("~/lib/authContext", () => ({
  resolveViewerProjectScope: vi.fn(),
}));

// Wrap (not replace) the authenticator so the real 401/403 behaviour stays
// under test while the call shape is observable.
vi.mock("~/lib/api-token-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/api-token-auth")>();
  return { ...actual, authenticateRequest: vi.fn(actual.authenticateRequest) };
});

vi.mock("~/lib/schemas/reportRequestSchema", () => ({
  reportRequestSchema: {
    safeParse: vi.fn(),
  },
}));

import { getServerSession } from "next-auth";
import { authenticateRequest } from "~/lib/api-token-auth";
import { getEnhancedDb } from "~/lib/auth/utils";
import { resolveViewerProjectScope } from "~/lib/authContext";
import { internalReportBypassToken } from "~/lib/internalReportBypass";
import { reportRequestSchema } from "~/lib/schemas/reportRequestSchema";
import { groupResults } from "./reportGrouping";
import {
  authorizeReportRequest,
  cartesianProduct,
  filterRowsByDimensionValues,
  handleReportGET,
  handleReportPOST,
  parseReportProjectId,
} from "./reportApiUtils";

describe("reportApiUtils", () => {
  describe("cartesianProduct", () => {
    it("should return empty array for empty input", () => {
      const result = cartesianProduct([]);
      expect(result).toEqual([[]]);
    });

    it("should return single array wrapped for single input", () => {
      const result = cartesianProduct([["a", "b", "c"]]);
      expect(result).toEqual([["a"], ["b"], ["c"]]);
    });

    it("should compute cartesian product of two arrays", () => {
      const result = cartesianProduct<string | number>([
        ["a", "b"],
        [1, 2],
      ]);
      expect(result).toEqual([
        ["a", 1],
        ["a", 2],
        ["b", 1],
        ["b", 2],
      ]);
    });

    it("should compute cartesian product of three arrays", () => {
      const result = cartesianProduct<string | number>([
        ["a", "b"],
        [1, 2],
        ["x", "y"],
      ]);
      expect(result).toHaveLength(8); // 2 * 2 * 2
      expect(result).toContainEqual(["a", 1, "x"]);
      expect(result).toContainEqual(["a", 1, "y"]);
      expect(result).toContainEqual(["a", 2, "x"]);
      expect(result).toContainEqual(["a", 2, "y"]);
      expect(result).toContainEqual(["b", 1, "x"]);
      expect(result).toContainEqual(["b", 1, "y"]);
      expect(result).toContainEqual(["b", 2, "x"]);
      expect(result).toContainEqual(["b", 2, "y"]);
    });

    it("should handle arrays of different lengths", () => {
      const result = cartesianProduct<string | number>([
        ["a"],
        [1, 2, 3],
        ["x", "y"],
      ]);
      expect(result).toHaveLength(6); // 1 * 3 * 2
    });

    it("should handle array with empty array", () => {
      const result = cartesianProduct([["a", "b"], []]);
      expect(result).toEqual([]);
    });

    it("should preserve object references", () => {
      const obj1 = { id: 1 };
      const obj2 = { id: 2 };
      const result = cartesianProduct([[obj1], [obj2]]);
      expect(result[0][0]).toBe(obj1);
      expect(result[0][1]).toBe(obj2);
    });

    it("should handle mixed types", () => {
      const result = cartesianProduct<string | number | boolean | null>([
        ["string", 123, null],
        [true, false],
      ]);
      expect(result).toHaveLength(6);
      expect(result).toContainEqual(["string", true]);
      expect(result).toContainEqual([123, false]);
      expect(result).toContainEqual([null, true]);
    });

    it("should handle single element arrays", () => {
      const result = cartesianProduct([["a"], ["b"], ["c"]]);
      expect(result).toEqual([["a", "b", "c"]]);
    });

    it("should handle large arrays", () => {
      const arr1 = Array.from({ length: 10 }, (_, i) => i);
      const arr2 = Array.from({ length: 5 }, (_, i) => `item${i}`);
      const result = cartesianProduct<number | string>([arr1, arr2]);
      expect(result).toHaveLength(50); // 10 * 5
    });
  });

  describe("filterRowsByDimensionValues", () => {
    const dimensionConfigs = [
      { id: "testCase", groupBy: "testRunCaseId" },
      { id: "status", groupBy: "statusId" },
      { id: "date", groupBy: "executedAt" },
    ] as any[];

    const rows = [
      { testRunCaseId: 11, statusId: 1, executedAt: "2026-07-01T10:00:00Z" },
      { testRunCaseId: 22, statusId: 2, executedAt: "2026-07-02T08:00:00Z" },
      { testRunCaseId: null, statusId: 1, executedAt: "2026-07-01T12:00:00Z" },
    ];

    it("returns rows unchanged without filters", () => {
      expect(filterRowsByDimensionValues(rows, dimensionConfigs)).toBe(rows);
      expect(filterRowsByDimensionValues(rows, dimensionConfigs, {})).toBe(
        rows
      );
    });

    it("keeps only rows whose group key is in the selected values", () => {
      const result = filterRowsByDimensionValues(rows, dimensionConfigs, {
        testCase: [11],
      });
      expect(result).toEqual([rows[0]]);
    });

    it("intersects filters across dimensions", () => {
      const result = filterRowsByDimensionValues(rows, dimensionConfigs, {
        status: [1],
        testCase: [11, 22],
      });
      expect(result).toEqual([rows[0]]);
    });

    it("compares string and number ids interchangeably", () => {
      const result = filterRowsByDimensionValues(rows, dimensionConfigs, {
        testCase: ["22"],
      });
      expect(result).toEqual([rows[1]]);
    });

    it("normalizes date group keys to UTC midnight before comparing", () => {
      const result = filterRowsByDimensionValues(rows, dimensionConfigs, {
        date: ["2026-07-01T00:00:00.000Z"],
      });
      expect(result).toEqual([rows[0], rows[2]]);
    });

    it("ignores unknown dimension ids", () => {
      const result = filterRowsByDimensionValues(rows, dimensionConfigs, {
        nonexistent: [1],
      });
      expect(result).toBe(rows);
    });

    it("treats a present-but-empty list as matching nothing", () => {
      // Happens when a selection's group-key translation comes back empty
      // (e.g. a repository case with no run instances in scope).
      const result = filterRowsByDimensionValues(rows, dimensionConfigs, {
        testCase: [],
      });
      expect(result).toEqual([]);
    });

    it("inverts a dimension whose filter mode is exclude", () => {
      const result = filterRowsByDimensionValues(
        rows,
        dimensionConfigs,
        { testCase: [11] },
        { testCase: "exclude" }
      );
      expect(result).toEqual([rows[1], rows[2]]);
    });

    it("mixes include and exclude dimensions in one request", () => {
      const result = filterRowsByDimensionValues(
        rows,
        dimensionConfigs,
        { status: [1], testCase: [11] },
        { testCase: "exclude" }
      );
      // status include keeps rows[0] and rows[2]; testCase exclude drops rows[0].
      expect(result).toEqual([rows[2]]);
    });

    it("keeps include semantics for dimensions without a mode entry", () => {
      const result = filterRowsByDimensionValues(
        rows,
        dimensionConfigs,
        { testCase: [11] },
        { status: "exclude" }
      );
      expect(result).toEqual([rows[0]]);
    });
  });

  describe("authorizeReportRequest", () => {
    const makeReq = (headers: Record<string, string> = {}) =>
      new NextRequest("http://localhost/api/report-builder/test-execution", {
        headers,
      });

    beforeEach(() => {
      vi.mocked(getServerSession).mockReset();
      vi.mocked(getEnhancedDb as any).mockReset();
    });

    it("accepts a valid internal bypass token without consulting the session", async () => {
      const result = await authorizeReportRequest(
        makeReq({ "x-shared-report-bypass": internalReportBypassToken() }),
        { requiresAdmin: true }
      );
      expect(result).toEqual({ ok: true, bypass: true });
      expect(getServerSession).not.toHaveBeenCalled();
    });

    it('rejects the forged legacy "true" header when unauthenticated', async () => {
      vi.mocked(getServerSession).mockResolvedValue(null as any);
      const result = await authorizeReportRequest(
        makeReq({ "x-shared-report-bypass": "true" }),
        { requiresAdmin: true }
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.response.status).toBe(401);
    });

    it("returns 401 when there is no session or token", async () => {
      vi.mocked(getServerSession).mockResolvedValue(null as any);
      const result = await authorizeReportRequest(makeReq(), {
        requiresAdmin: false,
        projectId: 1,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.response.status).toBe(401);
    });

    it("authenticates as a read operation so a mode:read token can run a report POST", async () => {
      vi.mocked(getServerSession).mockResolvedValue(null as any);
      await authorizeReportRequest(makeReq(), {
        requiresAdmin: false,
        projectId: 1,
      });
      expect(authenticateRequest).toHaveBeenCalledWith(
        expect.anything(),
        null,
        { readOperation: true }
      );
    });

    it("requires ADMIN for admin-only surfaces", async () => {
      vi.mocked(getServerSession).mockResolvedValue({
        user: { id: "u1", access: "USER" },
      } as any);
      const result = await authorizeReportRequest(makeReq(), {
        requiresAdmin: true,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.response.status).toBe(401);
    });

    it("allows a project member through the membership gate", async () => {
      vi.mocked(getServerSession).mockResolvedValue({
        user: { id: "u1", access: "USER" },
      } as any);
      vi.mocked(getEnhancedDb as any).mockResolvedValue({
        projects: { findFirst: vi.fn().mockResolvedValue({ id: 5 }) },
      });
      const result = await authorizeReportRequest(makeReq(), {
        requiresAdmin: false,
        projectId: 5,
      });
      expect(result).toEqual({
        ok: true,
        bypass: false,
        user: { userId: "u1", access: "USER" },
        projectId: 5,
      });
    });

    it("returns 403 when the caller cannot read the project", async () => {
      vi.mocked(getServerSession).mockResolvedValue({
        user: { id: "u1", access: "USER" },
      } as any);
      vi.mocked(getEnhancedDb as any).mockResolvedValue({
        projects: { findFirst: vi.fn().mockResolvedValue(null) },
      });
      const result = await authorizeReportRequest(makeReq(), {
        requiresAdmin: false,
        projectId: 5,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.response.status).toBe(403);
    });

    it("skips the membership query for system ADMINs", async () => {
      vi.mocked(getServerSession).mockResolvedValue({
        user: { id: "admin", access: "ADMIN" },
      } as any);
      const result = await authorizeReportRequest(makeReq(), {
        requiresAdmin: false,
        projectId: 5,
      });
      expect(result).toEqual({
        ok: true,
        bypass: false,
        user: { userId: "admin", access: "ADMIN" },
        projectId: 5,
      });
      expect(getEnhancedDb).not.toHaveBeenCalled();
    });

    it("checks the project a string of digits names", async () => {
      vi.mocked(getServerSession).mockResolvedValue({
        user: { id: "u1", access: "USER" },
      } as any);
      const findFirst = vi.fn().mockResolvedValue({ id: 5 });
      vi.mocked(getEnhancedDb as any).mockResolvedValue({
        projects: { findFirst },
      });
      const result = await authorizeReportRequest(makeReq(), {
        requiresAdmin: false,
        projectId: "5",
      });
      expect(result).toMatchObject({ ok: true, projectId: 5 });
      expect(findFirst).toHaveBeenCalledWith({
        where: { id: 5 },
        select: { id: true },
      });
    });

    it.each([
      ["no value", undefined],
      ["null", null],
      ["zero", 0],
      ["a negative number", -3],
      ["a fraction", 1.5],
      ["not a number", NaN],
      ["letters", "abc"],
      ["a zero in a string", "0"],
      ["a blank string", " "],
      ["an empty list", []],
      ["a list", [1, 2]],
      ["an empty object", {}],
      ["a filter object", { gt: 0 }],
      ["true", true],
    ])(
      "refuses a project report whose project is %s, for members and administrators alike",
      async (_label, projectId) => {
        for (const access of ["USER", "ADMIN", "NONE"]) {
          vi.mocked(getServerSession).mockResolvedValue({
            user: { id: "u1", access },
          } as any);
          vi.mocked(getEnhancedDb as any).mockReset();
          const result = await authorizeReportRequest(makeReq(), {
            requiresAdmin: false,
            projectId,
          });
          expect(result.ok).toBe(false);
          if (!result.ok) expect(result.response.status).toBe(400);
          expect(getEnhancedDb).not.toHaveBeenCalled();
        }
      }
    );

    it("names the project of a share replay without asking who replays it", async () => {
      const result = await authorizeReportRequest(
        makeReq({ "x-shared-report-bypass": internalReportBypassToken() }),
        { requiresAdmin: false, projectId: 7 }
      );
      expect(result).toEqual({ ok: true, bypass: true, projectId: 7 });
      expect(getServerSession).not.toHaveBeenCalled();
    });
  });

  describe("the projects a report may draw records from", () => {
    const URL = "http://localhost/api/report-builder/issue-tracking";
    const makeConfig = (over: Record<string, unknown> = {}) => {
      const createDimensionRegistry = vi.fn(() => ({
        issueStatus: {
          id: "issueStatus",
          label: "Issue Status",
          getValues: async () => [],
          groupBy: "status",
          join: {},
          display: (val: any) => val,
        },
      }));
      const createMetricRegistry = vi.fn(() => ({
        issueCount: {
          id: "issueCount",
          label: "Issue Count",
          aggregate: async () => [],
        },
      }));
      return {
        reportType: "issue-tracking",
        requiresProjectId: true,
        requiresAdmin: false,
        usesViewerScope: true,
        createDimensionRegistry,
        createMetricRegistry,
        ...over,
      } as any;
    };
    const post = (
      config: any,
      body: Record<string, unknown>,
      headers: Record<string, string> = {}
    ) =>
      handleReportPOST(
        new NextRequest(URL, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify(body),
        }),
        config
      );
    const run = {
      projectId: 5,
      dimensions: ["issueStatus"],
      metrics: ["issueCount"],
    };
    const signIn = (access: string) => {
      vi.mocked(getServerSession).mockResolvedValue({
        user: { id: "u1", access },
      } as any);
      vi.mocked(getEnhancedDb as any).mockResolvedValue({
        projects: { findFirst: vi.fn().mockResolvedValue({ id: 5 }) },
      });
    };

    beforeEach(() => {
      vi.mocked(getServerSession).mockReset();
      vi.mocked(getEnhancedDb as any).mockReset();
      vi.mocked(resolveViewerProjectScope).mockReset();
      vi.mocked(reportRequestSchema.safeParse).mockReturnValue({
        success: true,
        data: {},
      } as any);
    });

    it("hands the registries the projects the caller can open", async () => {
      signIn("USER");
      vi.mocked(resolveViewerProjectScope).mockResolvedValue([5, 9]);
      const config = makeConfig();

      const res = await post(config, run);

      expect(res.status).toBe(200);
      expect(resolveViewerProjectScope).toHaveBeenCalledWith("u1");
      expect(config.createDimensionRegistry).toHaveBeenCalledWith(true, [5, 9]);
      expect(config.createMetricRegistry).toHaveBeenCalledWith(true, [5, 9]);
    });

    it("sets no limit for an administrator", async () => {
      signIn("ADMIN");
      vi.mocked(resolveViewerProjectScope).mockResolvedValue(null);
      const config = makeConfig();

      await post(config, run);

      expect(config.createMetricRegistry).toHaveBeenCalledWith(true, null);
    });

    it("hands a share replay the shared project alone", async () => {
      const config = makeConfig();

      const res = await post(config, run, {
        "x-shared-report-bypass": internalReportBypassToken(),
      });

      expect(res.status).toBe(200);
      expect(resolveViewerProjectScope).not.toHaveBeenCalled();
      expect(config.createDimensionRegistry).toHaveBeenCalledWith(true, [5]);
      expect(config.createMetricRegistry).toHaveBeenCalledWith(true, [5]);
    });

    it("does not look the viewer up for a report that does not ask", async () => {
      signIn("USER");
      const config = makeConfig({ usesViewerScope: false });

      await post(config, run);

      expect(resolveViewerProjectScope).not.toHaveBeenCalled();
      expect(config.createMetricRegistry).toHaveBeenCalledWith(true, null);
    });

    it("sets no limit on an administrators-only report", async () => {
      signIn("ADMIN");
      const config = makeConfig({
        requiresProjectId: false,
        requiresAdmin: true,
      });

      await post(config, {
        dimensions: ["issueStatus"],
        metrics: ["issueCount"],
      });

      expect(resolveViewerProjectScope).not.toHaveBeenCalled();
      expect(config.createMetricRegistry).toHaveBeenCalledWith(false, null);
    });

    it("gives the value lookups the same projects", async () => {
      signIn("USER");
      vi.mocked(resolveViewerProjectScope).mockResolvedValue([5, 9]);

      const viaPost = makeConfig();
      await post(viaPost, {
        projectId: 5,
        dimensionId: "issueStatus",
        ids: ["Open"],
      });
      expect(viaPost.createDimensionRegistry).toHaveBeenCalledWith(
        true,
        [5, 9]
      );

      const viaGet = makeConfig();
      await handleReportGET(
        new NextRequest(`${URL}?projectId=5&dimensionId=issueStatus`),
        viaGet
      );
      expect(viaGet.createDimensionRegistry).toHaveBeenCalledWith(true, [5, 9]);
    });
  });

  describe("parseReportProjectId", () => {
    it("reads a positive integer and digits in a string", () => {
      expect(parseReportProjectId(12)).toBe(12);
      expect(parseReportProjectId("12")).toBe(12);
      expect(parseReportProjectId(" 12 ")).toBe(12);
    });

    it.each([
      0,
      -1,
      1.5,
      NaN,
      Infinity,
      "",
      "0",
      "1.5",
      "1e3",
      "0x10",
      "abc",
      null,
      undefined,
      true,
      [],
      [5],
      {},
      { in: [1] },
    ])("reads %j as no project", (value) => {
      expect(parseReportProjectId(value)).toBeUndefined();
    });
  });

  describe("handleReportPOST date grouping", () => {
    // Raw executions on three days across May and June; the stub metric
    // groups them with the real helper so the handler's filters are what
    // decide the bucket.
    const executions = [
      { executedAt: "2026-05-04T09:00:00.000Z" },
      { executedAt: "2026-05-28T23:30:00.000Z" },
      { executedAt: "2026-06-01T01:00:00.000Z" },
    ];
    const aggregate = vi.fn(
      async (
        _db: unknown,
        _projectId: unknown,
        groupBy: string[],
        filters: any
      ) =>
        groupResults(
          executions,
          groupBy,
          {
            create: () => ({ n: 0 }),
            add: (acc) => {
              acc.n++;
            },
            finalize: (acc) => ({ testResults: acc.n }),
          },
          { dateGrouping: filters?.dateGrouping }
        )
    );
    const config = {
      reportType: "cross-project-test-execution",
      requiresProjectId: false,
      requiresAdmin: true,
      createDimensionRegistry: () => ({
        date: {
          id: "date",
          label: "Execution Date",
          getValues: async () => [],
          groupBy: "executedAt",
          join: {},
          display: (val: any) => val,
        },
      }),
      createMetricRegistry: () => ({
        testResults: { id: "testResults", label: "Test Results", aggregate },
      }),
    } as any;

    const post = async (body: Record<string, unknown>) => {
      const req = new NextRequest(
        "http://localhost/api/report-builder/cross-project-test-execution",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-shared-report-bypass": internalReportBypassToken(),
          },
          body: JSON.stringify(body),
        }
      );
      const res = await handleReportPOST(req, config);
      return { status: res.status, json: await res.json() };
    };

    beforeEach(() => {
      aggregate.mockClear();
      vi.mocked(reportRequestSchema.safeParse).mockReturnValue({
        success: true,
        data: {},
      } as any);
    });

    it("passes the grouping to the aggregates, keys rows by period and echoes it", async () => {
      const { status, json } = await post({
        dimensions: ["date"],
        metrics: ["testResults"],
        dateGrouping: "monthly",
      });
      expect(status).toBe(200);
      expect(aggregate).toHaveBeenCalledWith(
        expect.anything(),
        undefined,
        ["executedAt"],
        expect.objectContaining({ dateGrouping: "monthly" }),
        ["date"]
      );
      expect(json.results).toEqual([
        {
          date: { executedAt: "2026-05-01T00:00:00.000Z" },
          "Test Results": 2,
        },
        {
          date: { executedAt: "2026-06-01T00:00:00.000Z" },
          "Test Results": 1,
        },
      ]);
      expect(json.dateGrouping).toBe("monthly");
    });

    it("groups by day when the body omits or garbles the grouping", async () => {
      for (const body of [{}, { dateGrouping: "hourly" }]) {
        const { json } = await post({
          dimensions: ["date"],
          metrics: ["testResults"],
          ...body,
        });
        expect(aggregate).toHaveBeenLastCalledWith(
          expect.anything(),
          undefined,
          ["executedAt"],
          expect.objectContaining({ dateGrouping: "daily" }),
          ["date"]
        );
        expect(json.results.map((r: any) => r.date.executedAt)).toEqual([
          "2026-05-04T00:00:00.000Z",
          "2026-05-28T00:00:00.000Z",
          "2026-06-01T00:00:00.000Z",
        ]);
        expect(json.dateGrouping).toBe("daily");
      }
    });

    it("sends the full set once: no allResults under 'All', allResults beside a page", async () => {
      const whole = await post({
        dimensions: ["date"],
        metrics: ["testResults"],
        pageSize: "All",
      });
      expect(whole.json.results).toHaveLength(3);
      expect(whole.json.totalCount).toBe(3);
      expect(whole.json).not.toHaveProperty("allResults");

      const paged = await post({
        dimensions: ["date"],
        metrics: ["testResults"],
        page: 2,
        pageSize: 2,
      });
      expect(paged.json.results).toHaveLength(1);
      expect(paged.json.allResults).toHaveLength(3);
      expect(paged.json.totalCount).toBe(3);
    });
  });

  describe("generated metrics (result fields)", () => {
    // Two days of results. The score metric has a value on the first day
    // only; the fixed metric counts both.
    const countAggregate = vi.fn(async () => [
      { executedAt: "2026-05-04T00:00:00.000Z", testResults: 3 },
      { executedAt: "2026-05-05T00:00:00.000Z", testResults: 2 },
    ]);
    const generated = (figure: string, value: number) => ({
      id: `resultField_7_${figure}`,
      label: figure === "avg" ? "Avg. Judge score" : "Judge score count",
      resultField: { id: 7, name: "Judge score" },
      figure,
      nullWhenAbsent: figure !== "count",
      aggregate: vi.fn(async () => [
        {
          executedAt: "2026-05-04T00:00:00.000Z",
          [`resultField_7_${figure}`]: value,
        },
      ]),
    });
    const list = vi.fn(async () => [generated("avg", 0.8)]);
    const resolve = vi.fn(async (_db: unknown, ids: string[]) =>
      Object.fromEntries(
        ids
          .filter((id) => id.startsWith("resultField_7_"))
          .map((id) => [
            id,
            generated(id.split("_")[2], id.endsWith("avg") ? 0.8 : 2),
          ])
      )
    );
    const createDynamicMetricSource = vi.fn(() => ({ list, resolve }));
    const config = {
      reportType: "cross-project-test-execution",
      requiresProjectId: false,
      requiresAdmin: true,
      createDimensionRegistry: () => ({
        date: {
          id: "date",
          label: "Execution Date",
          getValues: async () => [],
          groupBy: "executedAt",
          join: {},
          display: (val: any) => val,
        },
      }),
      createMetricRegistry: () => ({
        testResults: {
          id: "testResults",
          label: "Test Results",
          aggregate: countAggregate,
        },
      }),
      createDynamicMetricSource,
    } as any;

    const request = (method: "GET" | "POST", body?: Record<string, unknown>) =>
      new NextRequest(
        "http://localhost/api/report-builder/cross-project-test-execution",
        {
          method,
          headers: {
            "content-type": "application/json",
            "x-shared-report-bypass": internalReportBypassToken(),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }
      );
    const post = async (
      body: Record<string, unknown>,
      withConfig: any = config
    ) => {
      const res = await handleReportPOST(request("POST", body), withConfig);
      return { status: res.status, json: await res.json() };
    };

    beforeEach(() => {
      list.mockClear();
      resolve.mockClear();
      createDynamicMetricSource.mockClear();
      vi.mocked(reportRequestSchema.safeParse).mockReturnValue({
        success: true,
        data: {},
      } as any);
    });

    it("lists them after the fixed metrics, with their field and figure", async () => {
      const res = await handleReportGET(request("GET"), config);
      const json = await res.json();
      expect(json.metrics).toEqual([
        { id: "testResults", label: "Test Results" },
        {
          id: "resultField_7_avg",
          label: "Avg. Judge score",
          resultField: { id: 7, name: "Judge score" },
          figure: "avg",
        },
      ]);
      // Listing reads through the cross-project flag of the report.
      expect(createDynamicMetricSource).toHaveBeenCalledWith(false);
    });

    it("runs them beside a fixed metric: no value is null, a count is 0", async () => {
      const { status, json } = await post({
        dimensions: ["date"],
        metrics: ["testResults", "resultField_7_avg", "resultField_7_count"],
      });
      expect(status).toBe(200);
      // Only the ids the fixed registry does not know are resolved.
      expect(resolve).toHaveBeenCalledWith(expect.anything(), [
        "resultField_7_avg",
        "resultField_7_count",
      ]);
      expect(json.results).toEqual([
        {
          date: { executedAt: "2026-05-04T00:00:00.000Z" },
          "Test Results": 3,
          "Avg. Judge score": 0.8,
          "Judge score count": 2,
        },
        {
          date: { executedAt: "2026-05-05T00:00:00.000Z" },
          "Test Results": 2,
          "Avg. Judge score": null,
          "Judge score count": 0,
        },
      ]);
    });

    it("echoes the generated metrics of the run, for readers without the metric list", async () => {
      const { json } = await post({
        dimensions: ["date"],
        metrics: ["testResults", "resultField_7_avg"],
      });
      expect(json.generatedMetrics).toEqual([
        {
          id: "resultField_7_avg",
          label: "Avg. Judge score",
          resultField: { id: 7, name: "Judge score" },
          figure: "avg",
        },
      ]);

      const fixedOnly = await post({
        dimensions: ["date"],
        metrics: ["testResults"],
      });
      expect(fixedOnly.json).not.toHaveProperty("generatedMetrics");
      expect(resolve).toHaveBeenCalledTimes(1);
    });

    it("refuses an id that resolves to no field", async () => {
      const { status, json } = await post({
        dimensions: ["date"],
        metrics: ["resultField_99_avg"],
      });
      expect(status).toBe(400);
      expect(json.error).toBe("Unsupported metric: resultField_99_avg");
    });

    it("refuses a generated id on a report that has no such metrics", async () => {
      const { createDynamicMetricSource: _none, ...fixedConfig } = config;
      const { status, json } = await post(
        { dimensions: ["date"], metrics: ["resultField_7_avg"] },
        fixedConfig
      );
      expect(status).toBe(400);
      expect(json.error).toBe("Unsupported metric: resultField_7_avg");
    });
  });

  describe("group totals", () => {
    const day = "2026-05-04T00:00:00.000Z";
    const executions = [
      { statusId: 1, testRunId: 7, executedAt: day },
      { statusId: 2, testRunId: 7, executedAt: day },
      { statusId: 2, testRunId: 8, executedAt: day },
    ];
    const dimension = (id: string, groupBy: string, values: any[] = []) => ({
      id,
      label: id,
      groupBy,
      join: {},
      getValues: async () => values,
      display: (value: any) => ({ id: value.id, name: value.name }),
    });
    const config = (crossProject: boolean) =>
      ({
        reportType: crossProject
          ? "cross-project-test-execution"
          : "test-execution",
        requiresProjectId: !crossProject,
        requiresAdmin: crossProject,
        createDimensionRegistry: () => ({
          date: dimension("date", "executedAt"),
          status: dimension("status", "statusId", [
            { id: 1, name: "Passed" },
            { id: 2, name: "Failed" },
          ]),
          // Two values with one id, as issue types of two trackers have.
          sharedId: {
            ...dimension("sharedId", "statusId", [
              { id: 1, name: "Bug" },
              { id: 2, name: "Task" },
            ]),
            display: (value: any) => ({ id: "10001", name: value.name }),
          },
        }),
        createMetricRegistry: () => ({
          testRunCount: {
            id: "testRunCount",
            label: "Test Runs Count",
            aggregate: async (_db: any, _p: any, groupBy: string[]) =>
              groupResults(executions, groupBy, {
                create: () => new Set<number>(),
                add: (acc, result) => {
                  acc.add(result.testRunId);
                },
                finalize: (acc) => ({ testRunCount: acc.size }),
                distinct: true,
              }),
          },
          testResults: {
            id: "testResults",
            label: "Test Results Count",
            aggregate: async (_db: any, _p: any, groupBy: string[]) =>
              groupResults(executions, groupBy, {
                create: () => ({ n: 0 }),
                add: (acc) => {
                  acc.n++;
                },
                finalize: (acc) => ({ testResults: acc.n }),
              }),
          },
        }),
      }) as any;

    const run = async (
      crossProject: boolean,
      dimensions: string[],
      body: Record<string, unknown> = {},
      reportConfig = config(crossProject)
    ) => {
      vi.mocked(reportRequestSchema.safeParse).mockReturnValue({
        success: true,
        data: {},
      } as any);
      const res = await handleReportPOST(
        new NextRequest("http://localhost/api/report-builder/test-execution", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-shared-report-bypass": internalReportBypassToken(),
          },
          body: JSON.stringify({
            projectId: 1,
            dimensions,
            metrics: ["testRunCount", "testResults"],
            ...body,
          }),
        }),
        reportConfig
      );
      expect(res.status).toBe(200);
      return (await res.json()).results as any[];
    };

    it.each([true, false])(
      "puts a total on the group's rows only where the rows do not add up to it (cross-project: %s)",
      async (crossProject) => {
        const rows = await run(crossProject, ["date", "status"]);
        expect(rows.map((row) => row["Test Runs Count"])).toEqual([1, 2]);
        for (const row of rows) {
          expect(row.groupTotals).toEqual({ "Test Runs Count": 2 });
          expect(row).not.toHaveProperty("dateTotals");
        }
      }
    );

    it("sends the date's totals when the date is a later dimension", async () => {
      const rows = await run(true, ["status", "date"]);
      for (const row of rows) {
        // One date per status, so each status row is already exact.
        expect(row).not.toHaveProperty("groupTotals");
        expect(row.dateTotals).toEqual({ "Test Runs Count": 2 });
      }
    });

    it.each([true, false])(
      "totals values that share an id as the one group the table shows (cross-project: %s)",
      async (crossProject) => {
        const rows = await run(crossProject, ["sharedId", "date"]);
        expect(rows.map((row) => row["Test Runs Count"])).toEqual([1, 2]);
        for (const row of rows) {
          expect(row.groupTotals).toEqual({ "Test Runs Count": 2 });
        }
      }
    );

    it("counts only the rows the value filters keep", async () => {
      const rows = await run(true, ["date", "status"], {
        dimensionFilters: { status: [1] },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]["Test Runs Count"]).toBe(1);
      expect(rows[0]).not.toHaveProperty("groupTotals");
    });

    it("sends none on a single-dimension report", async () => {
      const rows = await run(true, ["status"]);
      for (const row of rows) expect(row).not.toHaveProperty("groupTotals");
    });

    it.each([
      [true, ["status"]],
      [false, ["status"]],
      [true, ["status", "date"]],
    ])(
      "sends the whole report's total for one metric (cross-project: %s, by %s)",
      async (crossProject, dimensions) => {
        const rows = await run(crossProject, dimensions, {
          metrics: ["testRunCount"],
        });
        expect(rows.map((row) => row["Test Runs Count"])).toEqual([1, 2]);
        for (const row of rows) {
          expect(row.reportTotals).toEqual({ "Test Runs Count": 2 });
        }
      }
    );

    it("always sends a rate, even when it equals the sum of the rows", async () => {
      const passRateConfig = config(true);
      const { createMetricRegistry } = passRateConfig;
      passRateConfig.createMetricRegistry = () => ({
        ...createMetricRegistry(),
        passRate: {
          id: "passRate",
          label: "Pass Rate (%)",
          aggregate: async (_db: any, _p: any, groupBy: string[]) =>
            groupResults(executions, groupBy, {
              create: () => ({ n: 0, passed: 0 }),
              add: (acc, result) => {
                acc.n++;
                if (result.statusId === 1) acc.passed++;
              },
              finalize: (acc) => ({ passRate: (acc.passed / acc.n) * 100 }),
              distinct: true,
            }),
        },
      });
      const rows = await run(
        true,
        ["date", "status"],
        { metrics: ["passRate"] },
        passRateConfig
      );
      expect(rows.map((row) => row["Pass Rate (%)"])).toEqual([100, 0]);
      for (const row of rows) {
        expect(row.groupTotals["Pass Rate (%)"]).toBeCloseTo(100 / 3);
        expect(row.reportTotals["Pass Rate (%)"]).toBeCloseTo(100 / 3);
      }
    });

    it("sends no report total where the rows add up, or for several metrics", async () => {
      const additive = await run(true, ["status"], {
        metrics: ["testResults"],
      });
      const several = await run(true, ["status"]);
      for (const row of [...additive, ...several]) {
        expect(row).not.toHaveProperty("reportTotals");
      }
    });
  });
});
