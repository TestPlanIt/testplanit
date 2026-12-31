import { NextRequest } from "next/server";
import { internalReportBypassToken } from "~/lib/internalReportBypass";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-auth/next", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("~/lib/auth/completedSignIn", () => ({
  pendingSignInStepOfCookies: vi.fn(async () => null),
}));

vi.mock("~/server/auth", () => ({
  authOptions: {},
}));

vi.mock("~/lib/db", () => ({
  baseDb: {
    shareLink: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: vi.fn(),
}));

vi.mock("~/lib/config/reportTypes", () => ({
  getProjectReportTypes: vi.fn(),
  getCrossProjectReportTypes: vi.fn(),
}));

import { getServerSession } from "next-auth/next";
import { pendingSignInStepOfCookies } from "~/lib/auth/completedSignIn";
import { getAuditContext, type AuditContext } from "~/lib/auditContext";
import {
  getCrossProjectReportTypes,
  getProjectReportTypes,
} from "~/lib/config/reportTypes";
import { baseDb } from "~/lib/db";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { createShareAccessToken } from "~/lib/shareAccessToken";
import { GET } from "./route";

const createRequest = (
  shareKey: string,
  query: Record<string, string> = {}
): [NextRequest, { params: Promise<{ shareKey: string }> }] => {
  const url = new URL(`http://localhost/api/share/${shareKey}/report`);
  Object.entries(query).forEach(([k, v]) => url.searchParams.set(k, v));
  const req = new NextRequest(url.toString());
  const params = { params: Promise.resolve({ shareKey }) };
  return [req, params];
};

const mockReportTypes = [
  {
    id: "test-execution",
    label: "Test Execution",
    description: "...",
    endpoint: "/api/report-builder/test-execution",
  },
];

const mockShareLink = {
  id: 1,
  shareKey: "abc123",
  entityType: "REPORT",
  entityId: null,
  entityConfig: {
    reportType: "test-execution",
    dimensions: ["testCase"],
    metrics: ["count"],
  },
  mode: "PUBLIC",
  isRevoked: false,
  expiresAt: null,
  projectId: 10,
  project: {
    id: 10,
    name: "My Project",
    createdBy: "user-1",
  },
  // The account that created the link: active, and able to open project 10
  // unless a test says otherwise.
  createdById: "creator-1",
  createdBy: { access: "USER", isActive: true, isDeleted: false },
};

const mockMetadataResponse = {
  dimensions: [{ id: "testCase", label: "Test Case" }],
  metrics: [{ id: "count", label: "Count" }],
};

const mockReportResponse = {
  results: [{ testCase: "Login Test", count: 5 }],
  allResults: [{ testCase: "Login Test", count: 5 }],
  totalCount: 1,
  page: 1,
  pageSize: "All",
};

const mockFetch = vi.fn();
global.fetch = mockFetch;

describe("GET /api/share/[shareKey]/report", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockReset();
    (getProjectReportTypes as any).mockReturnValue(mockReportTypes);
    (getCrossProjectReportTypes as any).mockReturnValue([
      {
        id: "cross-project-test-execution",
        endpoint: "/api/report-builder/cross-project-test-execution",
      },
    ]);
    // The link's creator can open the project; nobody else can.
    (userHasProjectAccess as any).mockImplementation(
      async (user: { id: string }) => user.id === "creator-1"
    );
  });

  describe("Share link validation", () => {
    it("returns 404 for non-existent shareKey", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue(null);

      const [req, ctx] = createRequest("nonexistent");
      const response = await GET(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(404);
      expect(data.error).toContain("not found");
    });

    it("returns 403 for revoked share link", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        isRevoked: true,
      });

      const [req, ctx] = createRequest("abc123");
      const response = await GET(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(403);
      expect(data.error).toContain("revoked");
    });

    it("returns 403 for expired share link", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        expiresAt: new Date("2020-01-01"),
      });

      const [req, ctx] = createRequest("abc123");
      const response = await GET(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(403);
      expect(data.error).toContain("expired");
    });
  });

  describe("Access control", () => {
    it("allows PUBLIC mode without authentication", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue(mockShareLink);

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockMetadataResponse,
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockReportResponse,
        });

      const [req, ctx] = createRequest("abc123");
      const response = await GET(req, ctx);

      expect(response.status).toBe(200);
    });

    it("returns 401 for AUTHENTICATED mode without session", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        mode: "AUTHENTICATED",
      });

      const [req, ctx] = createRequest("abc123");
      const response = await GET(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toBe("Authentication required");
    });

    it("asks a session that still owes a sign-in step to sign in, whatever its account may open", async () => {
      (pendingSignInStepOfCookies as any).mockResolvedValueOnce("two_factor");
      (getServerSession as any).mockResolvedValue({
        user: { id: "admin-user", access: "ADMIN" },
      });
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        mode: "AUTHENTICATED",
      });

      const [req, ctx] = createRequest("abc123");
      const response = await GET(req, ctx);

      expect(response.status).toBe(401);
      expect(getServerSession).not.toHaveBeenCalled();
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("returns 403 for AUTHENTICATED mode when user lacks project access", async () => {
      (getServerSession as any).mockResolvedValue({
        user: { id: "other-user", access: "USER" },
      });
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        mode: "AUTHENTICATED",
        project: {
          ...mockShareLink.project,
          createdBy: "user-1",
        },
      });

      const [req, ctx] = createRequest("abc123");
      const response = await GET(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(403);
      expect(data.error).toBe("Access denied");
    });

    it("checks AUTHENTICATED project access through the shared project check", async () => {
      (getServerSession as any).mockResolvedValue({
        user: { id: "member", access: "USER" },
      });
      (userHasProjectAccess as any).mockResolvedValue(true);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        mode: "AUTHENTICATED",
      });
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockMetadataResponse,
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockReportResponse,
        });

      const response = await GET(...createRequest("abc123"));

      expect(response.status).toBe(200);
      expect(userHasProjectAccess).toHaveBeenCalledWith({ id: "member" }, 10);
    });

    it("refuses a project report on a share without a project, without running it", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        projectId: null,
        project: null,
        entityConfig: { ...mockShareLink.entityConfig, projectId: 77 },
      });

      const response = await GET(...createRequest("abc123"));

      expect(response.status).toBe(403);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it.each([
      ["PASSWORD_PROTECTED", { passwordHash: "$2b$10$hashvalue" }],
      ["AUTHENTICATED", {}],
    ])(
      "says so before asking a visitor of a %s link for anything",
      async (mode, extra) => {
        (getServerSession as any).mockResolvedValue(null);
        (baseDb.shareLink.findUnique as any).mockResolvedValue({
          ...mockShareLink,
          ...extra,
          mode,
        });
        (userHasProjectAccess as any).mockResolvedValue(false);

        const response = await GET(...createRequest("abc123"));

        expect(response.status).toBe(403);
        expect((await response.json()).error).toBe(
          "This share link can no longer show its report"
        );
        expect(mockFetch).not.toHaveBeenCalled();
      }
    );

    it.each([
      ["revoked", { isRevoked: true }, "This share link has been revoked"],
      [
        "expired",
        { expiresAt: new Date("2020-01-01") },
        "This share link has expired",
      ],
    ])(
      "says first that a link is %s, whatever became of its creator",
      async (_label, change, error) => {
        (getServerSession as any).mockResolvedValue(null);
        (baseDb.shareLink.findUnique as any).mockResolvedValue({
          ...mockShareLink,
          ...change,
        });
        (userHasProjectAccess as any).mockResolvedValue(false);

        const response = await GET(...createRequest("abc123"));

        expect(response.status).toBe(403);
        expect((await response.json()).error).toBe(error);
      }
    );

    it("refuses a cross-project report whose creator is not a system admin", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        entityConfig: {
          reportType: "cross-project-test-execution",
          dimensions: [],
          metrics: [],
        },
        createdBy: { access: "USER", isActive: true, isDeleted: false },
      });

      const response = await GET(...createRequest("abc123"));

      expect(response.status).toBe(403);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("refuses a live project report once its creator can no longer open the project", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue(mockShareLink);
      (userHasProjectAccess as any).mockResolvedValue(false);

      const response = await GET(...createRequest("abc123"));
      const data = await response.json();

      expect(response.status).toBe(403);
      expect(data.error).toBe("This share link can no longer show its report");
      expect(userHasProjectAccess).toHaveBeenCalledWith(
        { id: "creator-1" },
        10
      );
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it.each([
      ["deactivated", { access: "USER", isActive: false, isDeleted: false }],
      ["deleted", { access: "USER", isActive: true, isDeleted: true }],
      ["gone", null],
    ])(
      "refuses a live project report once its creator's account is %s",
      async (_label, createdBy) => {
        (getServerSession as any).mockResolvedValue(null);
        (baseDb.shareLink.findUnique as any).mockResolvedValue({
          ...mockShareLink,
          createdBy,
        });
        // Rows that would still open the project do not bring the link back.
        (userHasProjectAccess as any).mockResolvedValue(true);

        const response = await GET(...createRequest("abc123"));

        expect(response.status).toBe(403);
        expect(mockFetch).not.toHaveBeenCalled();
      }
    );

    it("refuses a cross-project report whose creator, an administrator, is deactivated", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        projectId: null,
        project: null,
        entityConfig: {
          reportType: "cross-project-test-execution",
          dimensions: [],
          metrics: [],
        },
        createdBy: { access: "ADMIN", isActive: false, isDeleted: false },
      });

      const response = await GET(...createRequest("abc123"));

      expect(response.status).toBe(403);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("runs a cross-project report an admin shared", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        projectId: null,
        project: null,
        entityConfig: {
          reportType: "cross-project-test-execution",
          dimensions: [],
          metrics: [],
        },
        createdBy: { access: "ADMIN", isActive: true, isDeleted: false },
      });
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockMetadataResponse,
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockReportResponse,
        });

      const response = await GET(...createRequest("abc123"));

      expect(response.status).toBe(200);
    });

    it("allows AUTHENTICATED mode for admin user", async () => {
      (getServerSession as any).mockResolvedValue({
        user: { id: "admin", access: "ADMIN" },
      });
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        mode: "AUTHENTICATED",
      });

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockMetadataResponse,
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockReportResponse,
        });

      const [req, ctx] = createRequest("abc123");
      const response = await GET(req, ctx);

      expect(response.status).toBe(200);
    });

    it("returns 401 for PASSWORD_PROTECTED mode without valid token", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        mode: "PASSWORD_PROTECTED",
      });

      const [req, ctx] = createRequest("abc123"); // no token
      const response = await GET(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toContain("token");
    });

    it("rejects the shareKey itself as a token", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        mode: "PASSWORD_PROTECTED",
        passwordHash: "$2b$10$hashvalue",
      });

      const [req, ctx] = createRequest("abc123", { token: "abc123" });
      const response = await GET(req, ctx);

      expect(response.status).toBe(401);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("rejects a token signed for another share", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        mode: "PASSWORD_PROTECTED",
        passwordHash: "$2b$10$hashvalue",
      });

      const [req, ctx] = createRequest("abc123", {
        token: createShareAccessToken("other-share", "$2b$10$hashvalue"),
      });
      const response = await GET(req, ctx);

      expect(response.status).toBe(401);
    });

    it("allows PASSWORD_PROTECTED mode with valid token in query", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        mode: "PASSWORD_PROTECTED",
        passwordHash: "$2b$10$hashvalue",
      });

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockMetadataResponse,
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockReportResponse,
        });

      const [req, ctx] = createRequest("abc123", {
        token: createShareAccessToken("abc123", "$2b$10$hashvalue"),
      });
      const response = await GET(req, ctx);

      expect(response.status).toBe(200);
    });
  });

  describe("Report entity validation", () => {
    it("returns 400 for non-REPORT entity type", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        entityType: "TEST_PLAN",
      });

      const [req, ctx] = createRequest("abc123");
      const response = await GET(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toContain("Only report shares");
    });

    it("returns 400 when entityConfig is null", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        entityConfig: null,
      });

      const [req, ctx] = createRequest("abc123");
      const response = await GET(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toContain("Invalid report configuration");
    });

    it("returns 400 for unsupported report type", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        entityConfig: { reportType: "unknown-report-type" },
      });

      const [req, ctx] = createRequest("abc123");
      const response = await GET(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toContain("Unsupported report type");
    });
  });

  describe("Report data fetching", () => {
    it("returns report data with dimensions and metrics for dynamic report", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue(mockShareLink);

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockMetadataResponse,
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockReportResponse,
        });

      const [req, ctx] = createRequest("abc123");
      const response = await GET(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data).toHaveProperty("results");
      expect(data).toHaveProperty("chartData");
      expect(data).toHaveProperty("dimensions");
      expect(data).toHaveProperty("metrics");
      expect(data).toHaveProperty("pagination");
      expect(data.dimensions[0]).toEqual({
        value: "testCase",
        label: "Test Case",
      });
      expect(data.metrics[0]).toEqual({ value: "count", label: "Count" });
    });

    it("returns report data with empty dimensions/metrics for pre-built report", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        entityConfig: {
          reportType: "test-execution",
          dimensions: [],
          metrics: [],
        },
      });

      const preBuiltData = { data: [{ testCase: "Login", result: "pass" }] };
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockMetadataResponse,
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => preBuiltData,
        });

      const [req, ctx] = createRequest("abc123");
      const response = await GET(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.results).toEqual(preBuiltData.data);
      expect(data.dimensions).toEqual([]);
      expect(data.metrics).toEqual([]);
    });

    it("propagates error from report metadata fetch failure", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue(mockShareLink);

      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 403,
        json: async () => ({ error: "Not authorized" }),
      });

      const [req, ctx] = createRequest("abc123");
      const response = await GET(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(403);
      expect(data.error).toBe("Not authorized");
    });

    it("adds x-shared-report-bypass header to internal fetch calls", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue(mockShareLink);

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockMetadataResponse,
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockReportResponse,
        });

      const [req, ctx] = createRequest("abc123");
      await GET(req, ctx);

      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          headers: expect.objectContaining({
            "x-shared-report-bypass": internalReportBypassToken(),
          }),
        })
      );
    });
  });

  describe("Frozen and saved reports", () => {
    const frozenSnapshot = {
      payload: {
        results: [{ testCase: "Captured Test", count: 3 }],
        chartData: [{ testCase: "Captured Test", count: 3 }],
        dimensions: [{ value: "testCase", label: "Test Case" }],
        metrics: [{ value: "count", label: "Count" }],
        pagination: { totalCount: 1, page: 1, pageSize: "All" },
      },
      capturedAt: new Date("2026-09-01T10:00:00.000Z"),
      capturedBy: { name: "Jane Tester" },
      rowCount: 1,
      totalRowCount: 1,
      truncated: false,
    };

    it("serves the stored payload for a frozen link without running the report", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        snapshot: frozenSnapshot,
      });

      const [req, ctx] = createRequest("abc123");
      const response = await GET(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(mockFetch).not.toHaveBeenCalled();
      expect(data.results).toEqual(frozenSnapshot.payload.results);
      expect(data.frozen).toEqual({
        capturedAt: "2026-09-01T10:00:00.000Z",
        capturedByName: "Jane Tester",
        rowCount: 1,
        totalRowCount: 1,
        truncated: false,
      });
    });

    it("serves a frozen link whatever became of its creator", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        snapshot: frozenSnapshot,
        createdBy: { access: "NONE", isActive: false, isDeleted: true },
      });
      (userHasProjectAccess as any).mockResolvedValue(false);

      const response = await GET(...createRequest("abc123"));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.results).toEqual(frozenSnapshot.payload.results);
      expect(userHasProjectAccess).not.toHaveBeenCalled();
    });

    it("still enforces revocation on a frozen link", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        isRevoked: true,
        snapshot: frozenSnapshot,
      });

      const [req, ctx] = createRequest("abc123");
      const response = await GET(req, ctx);

      expect(response.status).toBe(403);
    });

    it("returns 404 for a deleted share link", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        isDeleted: true,
        snapshot: frozenSnapshot,
      });

      const [req, ctx] = createRequest("abc123");
      const response = await GET(req, ctx);

      expect(response.status).toBe(404);
    });

    const savedReport = {
      ...mockShareLink,
      entityType: "SAVED_REPORT",
      mode: "AUTHENTICATED",
      createdById: "owner-1",
      projectId: null,
      project: null,
      entityConfig: { ...mockShareLink.entityConfig, projectId: 10 },
    };

    it("hides a saved report from anyone but its owner", async () => {
      (getServerSession as any).mockResolvedValue({
        user: { id: "someone-else", access: "ADMIN" },
      });
      (baseDb.shareLink.findUnique as any).mockResolvedValue(savedReport);

      const [req, ctx] = createRequest("abc123");
      const response = await GET(req, ctx);

      expect(response.status).toBe(404);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("runs a live saved report as its owner, with the owner's credentials", async () => {
      (getServerSession as any).mockResolvedValue({
        user: { id: "owner-1", access: "USER" },
      });
      (baseDb.shareLink.findUnique as any).mockResolvedValue(savedReport);
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockMetadataResponse,
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockReportResponse,
        });

      const url = "http://localhost/api/share/abc123/report";
      const req = new NextRequest(url, {
        headers: { cookie: "next-auth.session-token=owner" },
      });
      const response = await GET(req, {
        params: Promise.resolve({ shareKey: "abc123" }),
      });

      expect(response.status).toBe(200);
      const [metadataUrl, metadataInit] = mockFetch.mock.calls[0];
      expect(metadataUrl).toContain("projectId=10");
      expect(metadataInit.headers).toEqual({
        cookie: "next-auth.session-token=owner",
      });
      const reportInit = mockFetch.mock.calls[1][1];
      expect(reportInit.headers).not.toHaveProperty("x-shared-report-bypass");
      expect(JSON.parse(reportInit.body).projectId).toBe(10);
    });
  });

  describe("Error handling", () => {
    it("returns 500 when database throws", async () => {
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockRejectedValue(
        new Error("DB error")
      );

      const [req, ctx] = createRequest("abc123");
      const response = await GET(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(500);
      expect(data.error).toContain("Failed to load report data");
    });
  });

  describe("withAuditContext wrapper", () => {
    it("seeds ALS with request headers inside the GET handler", async () => {
      let capturedCtx: AuditContext | undefined;
      (getServerSession as any).mockResolvedValue(null);
      (baseDb.shareLink.findUnique as any).mockImplementation(() => {
        capturedCtx = getAuditContext();
        return Promise.resolve(mockShareLink);
      });

      const url = new URL(`http://localhost/api/share/abc123/report`);
      const req = new NextRequest(url.toString(), {
        headers: {
          "x-forwarded-for": "203.0.113.99",
          "user-agent": "vitest-share-report",
        },
      });
      await GET(req, { params: Promise.resolve({ shareKey: "abc123" }) });

      expect(capturedCtx).toBeDefined();
      expect(capturedCtx?.ipAddress).toBe("203.0.113.99");
      expect(capturedCtx?.userAgent).toBe("vitest-share-report");
      expect(capturedCtx?.requestId).toMatch(/^req_\d+_[a-z0-9]+$/);
    });
  });
});
