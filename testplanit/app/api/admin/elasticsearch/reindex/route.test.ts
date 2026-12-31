import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock dependencies
vi.mock("~/server/auth", () => ({
  getServerAuthSession: vi.fn(),
}));

vi.mock("~/lib/api-token-auth", () => ({
  authenticateApiTokenForMethod: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  baseDb: {
    user: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("~/services/elasticsearchService", () => ({
  getElasticsearchClient: vi.fn(),
}));

vi.mock("@/lib/queues", () => ({
  getElasticsearchReindexQueue: vi.fn(),
}));

vi.mock("@/lib/multiTenantDb", () => ({
  getCurrentTenantId: vi.fn(),
}));

vi.mock("~/workers/elasticsearchReindexWorker", () => ({}));

import { baseDb } from "@/lib/db";
import { getElasticsearchReindexQueue } from "@/lib/queues";
import { getCurrentTenantId } from "@/lib/multiTenantDb";
import { authenticateApiTokenForMethod } from "~/lib/api-token-auth";
import { getServerAuthSession } from "~/server/auth";
import { getElasticsearchClient } from "~/services/elasticsearchService";

import { GET, POST } from "./route";

const createMockRequest = (
  options: {
    method?: string;
    authHeader?: string;
    body?: any;
  } = {}
): NextRequest => {
  const headers = new Headers();
  if (options.authHeader) {
    headers.set("authorization", options.authHeader);
  }
  return {
    method: options.method || "POST",
    headers,
    json: async () => options.body ?? {},
    nextUrl: { searchParams: new URLSearchParams() },
    url: "http://localhost:3000/api/admin/elasticsearch/reindex",
  } as unknown as NextRequest;
};

const setupAdminSession = () => {
  (getServerAuthSession as any).mockResolvedValue({
    user: { id: "admin-user-1" },
  });
  (baseDb.user.findUnique as any).mockResolvedValue({ access: "ADMIN" });
};

describe("Admin Elasticsearch Reindex Route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (getCurrentTenantId as any).mockReturnValue(null);
  });

  describe("Authentication", () => {
    it("returns 401 when unauthenticated (no session, invalid token)", async () => {
      (getServerAuthSession as any).mockResolvedValue(null);
      (authenticateApiTokenForMethod as any).mockResolvedValue({
        authenticated: false,
        error: "No Bearer token provided",
        errorCode: "NO_TOKEN",
      });

      const request = createMockRequest();
      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toBe("No Bearer token provided");
    });

    it("returns 403 for a read-only API token on a write", async () => {
      (getServerAuthSession as any).mockResolvedValue(null);
      (authenticateApiTokenForMethod as any).mockResolvedValue({
        authenticated: false,
        error: "Token is read-only; write operations are not permitted.",
        errorCode: "READ_ONLY_TOKEN",
      });

      const response = await POST(createMockRequest({ method: "POST" }));
      expect(response.status).toBe(403);
      expect((await response.json()).code).toBe("READ_ONLY_TOKEN");
    });

    it("returns 403 when authenticated as non-admin", async () => {
      (getServerAuthSession as any).mockResolvedValue({
        user: { id: "user-1" },
      });
      (baseDb.user.findUnique as any).mockResolvedValue({ access: "USER" });

      const request = createMockRequest();
      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(403);
      expect(data.error).toBe("Admin access required");
    });
  });

  describe("POST - trigger reindex", () => {
    it("returns 503 when Elasticsearch client is null", async () => {
      setupAdminSession();
      (getElasticsearchClient as any).mockReturnValue(null);

      const request = createMockRequest({ body: { entityType: "all" } });
      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(503);
      expect(data.error).toContain("Elasticsearch is not configured");
    });

    it("returns 503 when reindex queue is not available", async () => {
      setupAdminSession();
      (getElasticsearchClient as any).mockReturnValue({});
      (getElasticsearchReindexQueue as any).mockReturnValue(null);

      const request = createMockRequest({ body: { entityType: "all" } });
      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(503);
      expect(data.error).toContain("Background job queue is not available");
    });

    it("queues reindex job and returns jobId on success", async () => {
      setupAdminSession();
      (getElasticsearchClient as any).mockReturnValue({});
      const mockJob = { id: "job-abc-123" };
      const mockQueue = {
        add: vi.fn().mockResolvedValue(mockJob),
      };
      (getElasticsearchReindexQueue as any).mockReturnValue(mockQueue);

      const request = createMockRequest({ body: { entityType: "all" } });
      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.jobId).toBe("job-abc-123");
      expect(data.message).toContain("queued");
    });

    it("passes entityType and projectId to the queue job", async () => {
      setupAdminSession();
      (getElasticsearchClient as any).mockReturnValue({});
      const mockQueue = {
        add: vi.fn().mockResolvedValue({ id: "job-1" }),
      };
      (getElasticsearchReindexQueue as any).mockReturnValue(mockQueue);

      const request = createMockRequest({
        body: { entityType: "repositoryCases", projectId: 42 },
      });
      await POST(request);

      expect(mockQueue.add).toHaveBeenCalledWith(
        "reindex",
        expect.objectContaining({
          entityType: "repositoryCases",
          projectId: 42,
          userId: "admin-user-1",
        }),
        undefined
      );
    });

    it("defaults entityType to 'all' when not provided", async () => {
      setupAdminSession();
      (getElasticsearchClient as any).mockReturnValue({});
      const mockQueue = {
        add: vi.fn().mockResolvedValue({ id: "job-2" }),
      };
      (getElasticsearchReindexQueue as any).mockReturnValue(mockQueue);

      const request = createMockRequest({ body: {} });
      await POST(request);

      expect(mockQueue.add).toHaveBeenCalledWith(
        "reindex",
        expect.objectContaining({ entityType: "all" }),
        undefined
      );
    });
  });

  describe("GET - check Elasticsearch status", () => {
    it("returns 401 when unauthenticated", async () => {
      (getServerAuthSession as any).mockResolvedValue(null);
      (authenticateApiTokenForMethod as any).mockResolvedValue({
        authenticated: false,
        error: "No Bearer token provided",
        errorCode: "NO_TOKEN",
      });

      const request = createMockRequest({ method: "GET" });
      const response = await GET(request);
      const _data = await response.json();

      expect(response.status).toBe(401);
    });

    it("returns available: false when ES client is null", async () => {
      setupAdminSession();
      (getElasticsearchClient as any).mockReturnValue(null);

      const request = createMockRequest({ method: "GET" });
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.available).toBe(false);
    });

    it("returns available with health and indices when ES is up", async () => {
      setupAdminSession();
      const mockEsClient = {
        cluster: {
          health: vi.fn().mockResolvedValue({
            status: "green",
            number_of_nodes: 1,
          }),
        },
        cat: {
          indices: vi.fn().mockResolvedValue([
            {
              index: "testplanit-repository-cases",
              "docs.count": "100",
              "store.size": "1mb",
              health: "green",
            },
          ]),
        },
      };
      (getElasticsearchClient as any).mockReturnValue(mockEsClient);

      const request = createMockRequest({ method: "GET" });
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.available).toBe(true);
      expect(data.health).toBe("green");
      expect(Array.isArray(data.indices)).toBe(true);
    });

    it("lists the instance's own indices only, on a cluster it shares", async () => {
      vi.mocked(getCurrentTenantId).mockReturnValue("acme");
      try {
        setupAdminSession();
        const row = (index: string) => ({
          index,
          "docs.count": "1",
          "store.size": "1kb",
          health: "green",
        });
        const mockEsClient = {
          cluster: {
            health: vi
              .fn()
              .mockResolvedValue({ status: "green", number_of_nodes: 1 }),
          },
          cat: {
            // What the wildcard "testplanit-acme-*" matches on a shared cluster.
            indices: vi
              .fn()
              .mockResolvedValue([
                row("testplanit-acme-repository-cases"),
                row("testplanit-acme-issues"),
                row("testplanit-acme-eu-repository-cases"),
                row("testplanit-acme-eu-issues"),
              ]),
          },
        };
        (getElasticsearchClient as any).mockReturnValue(mockEsClient);

        const response = await GET(createMockRequest({ method: "GET" }));
        const data = await response.json();

        expect(data.indices.map((idx: { name: string }) => idx.name)).toEqual([
          "testplanit-acme-repository-cases",
          "testplanit-acme-issues",
        ]);
      } finally {
        vi.mocked(getCurrentTenantId).mockReset();
      }
    });

    it("leaves out tenants' indices on an instance that names no tenant", async () => {
      setupAdminSession();
      const mockEsClient = {
        cluster: {
          health: vi
            .fn()
            .mockResolvedValue({ status: "green", number_of_nodes: 1 }),
        },
        cat: {
          indices: vi.fn().mockResolvedValue([
            { index: "testplanit-repository-cases", "docs.count": "5" },
            { index: "testplanit-acme-repository-cases", "docs.count": "9" },
          ]),
        },
      };
      (getElasticsearchClient as any).mockReturnValue(mockEsClient);

      const response = await GET(createMockRequest({ method: "GET" }));
      const data = await response.json();

      expect(data.indices.map((idx: { name: string }) => idx.name)).toEqual([
        "testplanit-repository-cases",
      ]);
    });

    it("returns available: false when ES is not responding", async () => {
      setupAdminSession();
      const mockEsClient = {
        cluster: {
          health: vi.fn().mockRejectedValue(new Error("Connection refused")),
        },
      };
      (getElasticsearchClient as any).mockReturnValue(mockEsClient);

      const request = createMockRequest({ method: "GET" });
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.available).toBe(false);
    });
  });
});
