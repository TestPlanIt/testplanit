import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockGetServerSession, mockUserHasAreaPermission, db } = vi.hoisted(
  () => ({
    mockGetServerSession: vi.fn(),
    mockUserHasAreaPermission: vi.fn(),
    db: {
      projects: { findUnique: vi.fn() },
      projectIntegration: { update: vi.fn(), delete: vi.fn() },
    },
  })
);

vi.mock("next-auth", () => ({
  getServerSession: (...args: any[]) => mockGetServerSession(...args),
}));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: any) => handler,
}));
vi.mock("~/lib/db", () => ({ baseDb: db }));
vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: (...args: any[]) => mockUserHasAreaPermission(...args),
}));

import { DELETE, PATCH } from "./route";

const params = {
  params: Promise.resolve({ projectId: "3", integrationProjectId: "pi-1" }),
};

function makeRequest(method: string, body?: unknown) {
  return new NextRequest("http://localhost/api/projects/3/integrations/pi-1", {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("/api/projects/[projectId]/integrations/[integrationProjectId]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetServerSession.mockResolvedValue({
      user: { id: "user-1", access: "USER" },
    });
    mockUserHasAreaPermission.mockResolvedValue(true);
    db.projects.findUnique.mockResolvedValue({ id: 3 });
    db.projectIntegration.update.mockResolvedValue({ id: "pi-1" });
    db.projectIntegration.delete.mockResolvedValue({ id: "pi-1" });
  });

  describe("PATCH", () => {
    it("updates the link with Settings add/edit", async () => {
      const res = await PATCH(
        makeRequest("PATCH", { config: { a: 1 } }),
        params
      );
      expect(res.status).toBe(200);
      expect(mockUserHasAreaPermission).toHaveBeenCalledWith(
        "user-1",
        3,
        "Settings",
        "canAddEdit"
      );
      expect(db.projectIntegration.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "pi-1", projectId: 3 } })
      );
    });

    it("returns 403 and updates nothing without Settings add/edit", async () => {
      mockUserHasAreaPermission.mockResolvedValue(false);
      const res = await PATCH(
        makeRequest("PATCH", { config: { a: 1 } }),
        params
      );
      expect(res.status).toBe(403);
      expect(db.projectIntegration.update).not.toHaveBeenCalled();
    });
  });

  describe("DELETE", () => {
    it("removes the link with Settings delete", async () => {
      const res = await DELETE(makeRequest("DELETE"), params);
      expect(res.status).toBe(200);
      expect(mockUserHasAreaPermission).toHaveBeenCalledWith(
        "user-1",
        3,
        "Settings",
        "canDelete"
      );
      expect(db.projectIntegration.delete).toHaveBeenCalled();
    });

    it("returns 403 and removes nothing without Settings delete", async () => {
      mockUserHasAreaPermission.mockResolvedValue(false);
      const res = await DELETE(makeRequest("DELETE"), params);
      expect(res.status).toBe(403);
      expect(db.projectIntegration.delete).not.toHaveBeenCalled();
    });

    it("returns 403 for a deleted or missing project", async () => {
      db.projects.findUnique.mockResolvedValue(null);
      const res = await DELETE(makeRequest("DELETE"), params);
      expect(res.status).toBe(403);
      expect(db.projectIntegration.delete).not.toHaveBeenCalled();
    });
  });
});
