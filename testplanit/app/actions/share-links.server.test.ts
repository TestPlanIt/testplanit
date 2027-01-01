import { beforeEach, describe, expect, it, vi } from "vitest";

// auditShareLinkCreation and revokeShareLink are
// wrapped in withActionAuditContext, which calls `await headers()` from
// next/headers. Unit tests run outside a Next.js request scope, so the
// real `headers()` throws. Hermetic mock per the vi.hoisted + vi.mock pattern.
// prepareShareLinkData remains unwrapped, so it does not exercise the
// next/headers path — but mocking is harmless.
const headersMocks = vi.hoisted(() => ({
  current: new Map<string, string>([
    ["user-agent", "vitest-agent/1.0"],
    ["x-forwarded-for", "10.0.0.1"],
  ]),
}));

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => {
    return {
      get: (key: string) => headersMocks.current.get(key.toLowerCase()) ?? null,
    };
  }),
}));

import {
  auditShareLinkCreation,
  prepareShareLinkData,
  revokeShareLink,
  unavailableShareLinkIds,
} from "./share-links";

// Mock dependencies
vi.mock("~/lib/share-tokens", () => ({
  generateShareKey: vi.fn(() => "mock-share-key-43-chars-long-base64url-enc"),
}));

vi.mock("bcrypt", () => ({
  default: {
    hash: vi.fn((password: string) =>
      Promise.resolve(`$2b$10$hashed_${password}`)
    ),
  },
}));

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("~/server/auth", () => ({
  authOptions: {},
}));

vi.mock("~/lib/db", () => ({
  baseDb: {
    auditLog: {
      create: vi.fn(),
    },
    shareLink: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
    },
    projects: {
      findUnique: vi.fn(),
    },
  },
}));

// The client bound to the caller's own access rules.
const policyDb = vi.hoisted(() => ({
  shareLink: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    updateMany: vi.fn(),
  },
}));
vi.mock("~/lib/auth/utils", () => ({
  getEnhancedDb: vi.fn(async () => policyDb),
}));

vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: vi.fn(),
}));

import bcrypt from "bcrypt";
import { getServerSession } from "next-auth";
import { getEnhancedDb } from "~/lib/auth/utils";
import { baseDb } from "~/lib/db";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { generateShareKey } from "~/lib/share-tokens";

describe("share-links server actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("prepareShareLinkData", () => {
    beforeEach(() => {
      vi.mocked(getServerSession).mockResolvedValue({
        user: { id: "user-123" },
      } as any);
    });

    it("refuses a caller who is not signed in", async () => {
      vi.mocked(getServerSession).mockResolvedValue(null);

      await expect(
        prepareShareLinkData({ password: "secret" })
      ).rejects.toThrow("Authentication required");
      expect(bcrypt.hash).not.toHaveBeenCalled();
    });

    it("should generate a share key", async () => {
      const result = await prepareShareLinkData({});

      expect(generateShareKey).toHaveBeenCalledOnce();
      expect(result.shareKey).toBe(
        "mock-share-key-43-chars-long-base64url-enc"
      );
    });

    it("should return null passwordHash when no password provided", async () => {
      const result = await prepareShareLinkData({});

      expect(bcrypt.hash).not.toHaveBeenCalled();
      expect(result.passwordHash).toBeNull();
    });

    it("should return null passwordHash when password is null", async () => {
      const result = await prepareShareLinkData({ password: null });

      expect(bcrypt.hash).not.toHaveBeenCalled();
      expect(result.passwordHash).toBeNull();
    });

    it("should return null passwordHash when password is empty string", async () => {
      const result = await prepareShareLinkData({ password: "" });

      expect(bcrypt.hash).not.toHaveBeenCalled();
      expect(result.passwordHash).toBeNull();
    });

    it("should hash password with bcrypt when provided", async () => {
      const result = await prepareShareLinkData({ password: "myPassword123" });

      expect(bcrypt.hash).toHaveBeenCalledWith("myPassword123", 10);
      expect(result.passwordHash).toBe("$2b$10$hashed_myPassword123");
    });

    it("should hash password using 10 rounds", async () => {
      await prepareShareLinkData({ password: "testPassword" });

      expect(bcrypt.hash).toHaveBeenCalledWith("testPassword", 10);
    });

    it("should return both shareKey and passwordHash when password provided", async () => {
      const result = await prepareShareLinkData({ password: "securePass" });

      expect(result).toEqual({
        shareKey: "mock-share-key-43-chars-long-base64url-enc",
        passwordHash: "$2b$10$hashed_securePass",
      });
    });

    it("should handle special characters in password", async () => {
      const specialPassword = "P@ssw0rd!#$%";
      const result = await prepareShareLinkData({ password: specialPassword });

      expect(bcrypt.hash).toHaveBeenCalledWith(specialPassword, 10);
      expect(result.passwordHash).toBe(`$2b$10$hashed_${specialPassword}`);
    });

    it("should generate unique share keys on each call", async () => {
      const result1 = await prepareShareLinkData({});
      const result2 = await prepareShareLinkData({});

      expect(generateShareKey).toHaveBeenCalledTimes(2);
      // Both return the same mock value, but in reality would be different
      expect(result1.shareKey).toBeDefined();
      expect(result2.shareKey).toBeDefined();
    });
  });

  describe("auditShareLinkCreation", () => {
    const mockShareLink = {
      id: "share-123",
      shareKey: "abc123def456",
      entityType: "REPORT",
      mode: "PUBLIC",
      title: "Test Report Share",
      projectId: 1,
      expiresAt: new Date("2024-12-31"),
      notifyOnView: true,
      hasPassword: false,
    };

    /** The link as the database holds it; the audit row is built from this. */
    const storedLink = (over: Record<string, unknown> = {}) => ({
      id: "share-123",
      shareKey: "abc123def456",
      entityType: "REPORT",
      mode: "PUBLIC",
      title: "Test Report Share",
      projectId: 1,
      expiresAt: new Date("2024-12-31"),
      notifyOnView: true,
      passwordHash: null,
      createdById: "user-123",
      ...over,
    });

    beforeEach(() => {
      vi.mocked(baseDb.shareLink.findUnique).mockResolvedValue(
        storedLink() as any
      );
    });

    it("writes nothing for a link the caller did not create", async () => {
      vi.mocked(getServerSession).mockResolvedValue({
        user: { id: "someone-else", email: "x@example.com", name: "X" },
      } as any);

      await auditShareLinkCreation(mockShareLink);

      expect(baseDb.auditLog.create).not.toHaveBeenCalled();
    });

    it("writes nothing for a link that does not exist, or an id that is not one id", async () => {
      vi.mocked(getServerSession).mockResolvedValue({
        user: { id: "user-123", email: "user@example.com", name: "Test User" },
      } as any);
      vi.mocked(baseDb.shareLink.findUnique).mockResolvedValue(null);

      await auditShareLinkCreation(mockShareLink);
      await auditShareLinkCreation({
        ...mockShareLink,
        id: { in: ["share-123"] } as any,
      });

      expect(baseDb.auditLog.create).not.toHaveBeenCalled();
    });

    it("describes the stored link, not what the caller says about it", async () => {
      vi.mocked(getServerSession).mockResolvedValue({
        user: { id: "user-123", email: "user@example.com", name: "Test User" },
      } as any);

      await auditShareLinkCreation({
        ...mockShareLink,
        title: "Something else",
        projectId: 999,
        mode: "AUTHENTICATED",
      });

      const call = vi.mocked(baseDb.auditLog.create).mock.calls[0][0];
      expect(call.data.entityName).toBe("Test Report Share");
      expect(call.data.projectId).toBe(1);
      expect((call.data.metadata as any).mode).toBe("PUBLIC");
    });

    it("should return early if no session", async () => {
      vi.mocked(getServerSession).mockResolvedValue(null);

      await auditShareLinkCreation(mockShareLink);

      expect(baseDb.auditLog.create).not.toHaveBeenCalled();
    });

    it("should return early if session has no user", async () => {
      vi.mocked(getServerSession).mockResolvedValue({} as any);

      await auditShareLinkCreation(mockShareLink);

      expect(baseDb.auditLog.create).not.toHaveBeenCalled();
    });

    it("should create audit log for authenticated user", async () => {
      vi.mocked(getServerSession).mockResolvedValue({
        user: {
          id: "user-123",
          email: "user@example.com",
          name: "Test User",
        },
      } as any);

      await auditShareLinkCreation(mockShareLink);

      expect(baseDb.auditLog.create).toHaveBeenCalledOnce();
    });

    it("should include correct audit log data", async () => {
      vi.mocked(getServerSession).mockResolvedValue({
        user: {
          id: "user-123",
          email: "user@example.com",
          name: "Test User",
        },
      } as any);

      await auditShareLinkCreation(mockShareLink);

      expect(baseDb.auditLog.create).toHaveBeenCalledWith({
        data: {
          userId: "user-123",
          userEmail: "user@example.com",
          userName: "Test User",
          action: "SHARE_LINK_CREATED",
          entityType: "ShareLink",
          entityId: "share-123",
          entityName: "Test Report Share",
          metadata: {
            shareKey: "abc123def456",
            entityType: "REPORT",
            mode: "PUBLIC",
            hasPassword: false,
            expiresAt: "2024-12-31T00:00:00.000Z",
            notifyOnView: true,
          },
          projectId: 1,
        },
      });
    });

    it("should use entityType as fallback name when title is null", async () => {
      vi.mocked(getServerSession).mockResolvedValue({
        user: {
          id: "user-123",
          email: "user@example.com",
          name: "Test User",
        },
      } as any);

      vi.mocked(baseDb.shareLink.findUnique).mockResolvedValue(
        storedLink({ title: null }) as any
      );
      await auditShareLinkCreation(mockShareLink);

      const call = vi.mocked(baseDb.auditLog.create).mock.calls[0][0];
      expect(call.data.entityName).toBe("REPORT share");
    });

    it("should set hasPassword to true when passwordHash exists", async () => {
      vi.mocked(getServerSession).mockResolvedValue({
        user: {
          id: "user-123",
          email: "user@example.com",
          name: "Test User",
        },
      } as any);

      vi.mocked(baseDb.shareLink.findUnique).mockResolvedValue(
        storedLink({ passwordHash: "$2b$10$hash" }) as any
      );
      await auditShareLinkCreation(mockShareLink);

      const call = vi.mocked(baseDb.auditLog.create).mock.calls[0][0];
      expect(call.data.metadata).toBeDefined();
      expect((call.data.metadata as any).hasPassword).toBe(true);
    });

    it("should handle null expiresAt", async () => {
      vi.mocked(getServerSession).mockResolvedValue({
        user: {
          id: "user-123",
          email: "user@example.com",
          name: "Test User",
        },
      } as any);

      vi.mocked(baseDb.shareLink.findUnique).mockResolvedValue(
        storedLink({ expiresAt: null }) as any
      );
      await auditShareLinkCreation(mockShareLink);

      const call = vi.mocked(baseDb.auditLog.create).mock.calls[0][0];
      expect(call.data.metadata).toBeDefined();
      expect((call.data.metadata as any).expiresAt).toBeNull();
    });

    it("should handle undefined projectId", async () => {
      vi.mocked(getServerSession).mockResolvedValue({
        user: {
          id: "user-123",
          email: "user@example.com",
          name: "Test User",
        },
      } as any);

      vi.mocked(baseDb.shareLink.findUnique).mockResolvedValue(
        storedLink({ projectId: null }) as any
      );
      await auditShareLinkCreation({
        ...mockShareLink,
        projectId: undefined,
      });

      const call = vi.mocked(baseDb.auditLog.create).mock.calls[0][0];
      expect(call.data.projectId).toBeNull();
    });
  });

  describe("revokeShareLink", () => {
    const mockShareLink = {
      id: "share-123",
      shareKey: "abc123def456",
      entityType: "REPORT",
      mode: "PUBLIC",
      title: "Test Report Share",
      projectId: 1,
      createdById: "owner-123",
      viewCount: 42,
      isRevoked: false,
      isDeleted: false,
    };
    const admin = {
      id: "admin-123",
      email: "admin@example.com",
      name: "Admin User",
      access: "ADMIN",
    };

    beforeEach(() => {
      vi.mocked(getServerSession).mockResolvedValue({ user: admin } as any);
      policyDb.shareLink.findUnique.mockResolvedValue(mockShareLink);
      policyDb.shareLink.updateMany.mockResolvedValue({ count: 1 });
    });

    it.each([
      ["no session", null],
      ["a session without a user", {}],
    ])("refuses %s", async (_label, session) => {
      vi.mocked(getServerSession).mockResolvedValue(session as any);

      await expect(revokeShareLink("share-123")).rejects.toThrow(
        "Authentication required"
      );
      expect(policyDb.shareLink.updateMany).not.toHaveBeenCalled();
    });

    it("takes one link id and nothing else", async () => {
      await expect(
        revokeShareLink({ in: ["share-123", "share-456"] } as never)
      ).rejects.toThrow("Share link not found");

      expect(getEnhancedDb).not.toHaveBeenCalled();
      expect(baseDb.auditLog.create).not.toHaveBeenCalled();
    });

    it.each([
      ["the caller cannot read", null],
      ["is in the trash", { ...mockShareLink, isDeleted: true }],
    ])("says not found for a link that %s", async (_label, link) => {
      policyDb.shareLink.findUnique.mockResolvedValue(link);

      await expect(revokeShareLink("share-123")).rejects.toThrow(
        "Share link not found"
      );
      expect(policyDb.shareLink.updateMany).not.toHaveBeenCalled();
      expect(baseDb.auditLog.create).not.toHaveBeenCalled();
    });

    it("revokes through the caller's own access rules, then records it", async () => {
      const order: string[] = [];
      policyDb.shareLink.updateMany.mockImplementation(async () => {
        order.push("revoke");
        return { count: 1 };
      });
      vi.mocked(baseDb.auditLog.create).mockImplementation((async () => {
        order.push("audit");
        return {};
      }) as never);

      const result = await revokeShareLink("share-123");

      expect(result).toEqual({ success: true });
      expect(getEnhancedDb).toHaveBeenCalledWith({ user: admin });
      expect(policyDb.shareLink.updateMany).toHaveBeenCalledWith({
        where: { id: "share-123", isRevoked: false, isDeleted: false },
        data: { isRevoked: true },
      });
      expect(order).toEqual(["revoke", "audit"]);
      // The link itself is never written around the rules.
      expect(baseDb.shareLink.findUnique).not.toHaveBeenCalled();
    });

    it("refuses, and records nothing, when the rules let the caller read the link but not change it", async () => {
      policyDb.shareLink.updateMany.mockResolvedValue({ count: 0 });

      await expect(revokeShareLink("share-123")).rejects.toThrow(
        "You do not have permission to revoke this share link"
      );
      expect(baseDb.auditLog.create).not.toHaveBeenCalled();
    });

    it.each([
      [
        "revoked it meanwhile: done, with no second record",
        { isRevoked: true, isDeleted: false },
        null,
      ],
      [
        "deleted it meanwhile: not found",
        { isRevoked: false, isDeleted: true },
        "Share link not found",
      ],
      ["made it unreadable meanwhile: not found", null, "Share link not found"],
    ])("when someone else %s", async (_label, now, error) => {
      policyDb.shareLink.updateMany.mockResolvedValue({ count: 0 });
      policyDb.shareLink.findUnique
        .mockResolvedValueOnce(mockShareLink)
        .mockResolvedValueOnce(now);

      if (error) {
        await expect(revokeShareLink("share-123")).rejects.toThrow(error);
      } else {
        expect(await revokeShareLink("share-123")).toEqual({ success: true });
      }
      expect(baseDb.auditLog.create).not.toHaveBeenCalled();
    });

    it("leaves a link that is already revoked as it is, without a second record", async () => {
      policyDb.shareLink.findUnique.mockResolvedValue({
        ...mockShareLink,
        isRevoked: true,
      });

      expect(await revokeShareLink("share-123")).toEqual({ success: true });

      expect(policyDb.shareLink.updateMany).not.toHaveBeenCalled();
      expect(baseDb.auditLog.create).not.toHaveBeenCalled();
    });

    it("should create audit log with correct data", async () => {
      await revokeShareLink("share-123");

      expect(baseDb.auditLog.create).toHaveBeenCalledWith({
        data: {
          userId: "admin-123",
          userEmail: "admin@example.com",
          userName: "Admin User",
          action: "SHARE_LINK_REVOKED",
          entityType: "ShareLink",
          entityId: "share-123",
          entityName: "Test Report Share",
          metadata: {
            shareKey: "abc123def456",
            entityType: "REPORT",
            mode: "PUBLIC",
            viewCount: 42,
          },
          projectId: 1,
        },
      });
    });

    it("should use entityType as fallback name when title is null", async () => {
      policyDb.shareLink.findUnique.mockResolvedValue({
        ...mockShareLink,
        title: null,
      });

      await revokeShareLink("share-123");

      const call = vi.mocked(baseDb.auditLog.create).mock.calls[0][0];
      expect(call.data.entityName).toBe("REPORT share");
    });
  });

  describe("unavailableShareLinkIds", () => {
    const creator = { access: "USER", isActive: true, isDeleted: false };
    const link = (id: string, overrides: Record<string, unknown> = {}) => ({
      id,
      entityType: "REPORT",
      entityConfig: { reportType: "test-execution" },
      projectId: 1,
      createdById: "creator-1",
      createdBy: creator,
      snapshot: null,
      ...overrides,
    });

    beforeEach(() => {
      vi.mocked(getServerSession).mockResolvedValue({
        user: { id: "reader-1", access: "USER" },
      } as any);
      vi.mocked(userHasProjectAccess).mockResolvedValue(true);
    });

    it("refuses a caller who is not signed in", async () => {
      vi.mocked(getServerSession).mockResolvedValue(null);

      await expect(unavailableShareLinkIds(["a"])).rejects.toThrow(
        "Authentication required"
      );
    });

    it.each([
      ["no ids", []],
      ["something that is not a list", { in: ["a"] }],
      ["ids that are not strings", [{ in: ["a"] }, 7, null]],
    ])("asks the database nothing for %s", async (_label, ids) => {
      expect(await unavailableShareLinkIds(ids as never)).toEqual([]);

      expect(policyDb.shareLink.findMany).not.toHaveBeenCalled();
      expect(baseDb.shareLink.findMany).not.toHaveBeenCalled();
    });

    it("answers only for links the caller can read", async () => {
      policyDb.shareLink.findMany.mockResolvedValue([{ id: "a" }]);
      vi.mocked(baseDb.shareLink.findMany).mockResolvedValue([
        link("a"),
      ] as never);
      vi.mocked(userHasProjectAccess).mockResolvedValue(false);

      expect(await unavailableShareLinkIds(["a", "b"])).toEqual(["a"]);

      expect(policyDb.shareLink.findMany).toHaveBeenCalledWith({
        where: {
          id: { in: ["a", "b"] },
          entityType: "REPORT",
          isDeleted: false,
        },
        select: { id: true },
      });
      expect(
        vi.mocked(baseDb.shareLink.findMany).mock.calls[0][0]!.where
      ).toEqual({ id: { in: ["a"] } });
    });

    it("reads nothing more when the caller can read none of them", async () => {
      policyDb.shareLink.findMany.mockResolvedValue([]);

      expect(await unavailableShareLinkIds(["a"])).toEqual([]);

      expect(baseDb.shareLink.findMany).not.toHaveBeenCalled();
    });

    it("names the live links whose creator could not run the report now", async () => {
      policyDb.shareLink.findMany.mockResolvedValue([
        { id: "works" },
        { id: "lost-project" },
        { id: "deactivated" },
        { id: "frozen" },
      ]);
      vi.mocked(baseDb.shareLink.findMany).mockResolvedValue([
        link("works"),
        link("lost-project", { createdById: "creator-2" }),
        link("deactivated", {
          createdById: "creator-3",
          createdBy: { ...creator, isActive: false },
        }),
        link("frozen", {
          createdById: "creator-3",
          createdBy: { ...creator, isActive: false },
          snapshot: { id: "snapshot-1" },
        }),
      ] as never);
      vi.mocked(userHasProjectAccess).mockImplementation(
        async (user) => user.id === "creator-1"
      );

      expect(
        await unavailableShareLinkIds([
          "works",
          "lost-project",
          "deactivated",
          "frozen",
        ])
      ).toEqual(["lost-project", "deactivated"]);
    });

    it("gives one answer per creator and project, whatever the reports", async () => {
      policyDb.shareLink.findMany.mockResolvedValue([{ id: "a" }, { id: "b" }]);
      vi.mocked(baseDb.shareLink.findMany).mockResolvedValue([
        link("a", { entityConfig: { reportType: "test-execution" } }),
        link("b", { entityConfig: { reportType: "repository-stats" } }),
      ] as never);
      vi.mocked(userHasProjectAccess).mockResolvedValue(false);

      expect(await unavailableShareLinkIds(["a", "b"])).toEqual(["a", "b"]);

      expect(userHasProjectAccess).toHaveBeenCalledTimes(1);
    });

    it("keeps a creator's cross-project links apart from their project links", async () => {
      policyDb.shareLink.findMany.mockResolvedValue([
        { id: "project" },
        { id: "cross" },
      ]);
      vi.mocked(baseDb.shareLink.findMany).mockResolvedValue([
        link("project", { projectId: null }),
        link("cross", {
          projectId: null,
          entityConfig: { reportType: "cross-project-test-execution" },
          createdBy: { ...creator, access: "ADMIN" },
        }),
      ] as never);

      expect(await unavailableShareLinkIds(["project", "cross"])).toEqual([
        "project",
      ]);
    });

    it("reads no more than a thousand ids in one call", async () => {
      policyDb.shareLink.findMany.mockResolvedValue([]);
      const ids = Array.from({ length: 1200 }, (_, i) => `id-${i}`);

      await unavailableShareLinkIds(ids);

      expect(
        policyDb.shareLink.findMany.mock.calls[0][0].where.id.in
      ).toHaveLength(1000);
    });

    it("checks no more than ten creators at the same time", async () => {
      const ids = Array.from({ length: 25 }, (_, i) => `link-${i}`);
      policyDb.shareLink.findMany.mockResolvedValue(ids.map((id) => ({ id })));
      vi.mocked(baseDb.shareLink.findMany).mockResolvedValue(
        ids.map((id, i) => link(id, { createdById: `creator-${i}` })) as never
      );
      let inFlight = 0;
      let most = 0;
      vi.mocked(userHasProjectAccess).mockImplementation(async () => {
        inFlight += 1;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 1));
        inFlight -= 1;
        return false;
      });

      expect(await unavailableShareLinkIds(ids)).toEqual(ids);

      expect(userHasProjectAccess).toHaveBeenCalledTimes(25);
      expect(most).toBe(10);
    });

    it("works out one creator's access to one project once", async () => {
      policyDb.shareLink.findMany.mockResolvedValue([
        { id: "a" },
        { id: "b" },
        { id: "c" },
      ]);
      vi.mocked(baseDb.shareLink.findMany).mockResolvedValue([
        link("a"),
        link("b"),
        link("c", { projectId: 2 }),
      ] as never);

      await unavailableShareLinkIds(["a", "b", "c"]);

      expect(userHasProjectAccess).toHaveBeenCalledTimes(2);
    });
  });

  describe("auditShareLinkCreation — CTX-02", () => {
    const mockShareLink = {
      id: "share-ctx02",
      shareKey: "ctx02-share-key",
      entityType: "REPORT",
      mode: "PUBLIC",
      title: "CTX-02 Share",
      projectId: 1,
      expiresAt: null,
      notifyOnView: false,
      hasPassword: false,
    };

    beforeEach(async () => {
      // The link as stored, created by the signed-in user below.
      vi.mocked(baseDb.shareLink.findUnique).mockResolvedValue({
        ...mockShareLink,
        passwordHash: null,
        createdById: "user-ctx02",
      } as any);
      const { updateAuditContext } = await import("~/lib/auditContext");
      vi.mocked(getServerSession).mockImplementation(async () => {
        // Mirror the real NextAuth session callback (Plan 01 Task 3):
        // enrich ALS with user identity fields after auth resolves.
        updateAuditContext({
          userId: "user-ctx02",
          userEmail: "ctx02@example.com",
          userName: "CTX02 User",
        });
        return {
          user: {
            id: "user-ctx02",
            email: "ctx02@example.com",
            name: "CTX02 User",
          },
        } as any;
      });
    });

    it("emitted audit row has all 6 actor fields populated", async () => {
      const { expectAuditRowComplete } =
        await import("~/lib/testing/auditAssertions");

      await auditShareLinkCreation(mockShareLink);

      // The spy on baseDb.auditLog.create captured the `data` object —
      // userId/userEmail/userName come from the session (not ALS), but
      // the wrapped action's ALS frame populated the context fields.
      // Because baseDb.auditLog.create's `data` does NOT include
      // ipAddress/userAgent/requestId (those flow through
      // captureAuditEvent/worker metadata in the normal path, but here
      // it's a direct create), synthesize the row by joining the
      // capture with a live read of ALS — the exact pattern the Plan
      // 05 Task 2 shared-mock blueprint uses.
      const { getAuditContext } = await import("~/lib/auditContext");

      // Re-run inside a wrapped scope: the session mock repopulates ALS
      // identity fields. We need to read ALS DURING the action, so
      // capture it from the spy's data and read the headers from the
      // current (still active) call stack won't work — the action has
      // already returned. Instead, make the spy itself read ALS when
      // invoked. We rewire the spy on this test to capture the
      // context synchronously.
      const createSpy = vi.mocked(baseDb.auditLog.create);
      createSpy.mockReset();
      let capturedRow: Record<string, unknown> | null = null;
      createSpy.mockImplementation((async (args: any) => {
        const ctx = getAuditContext();
        capturedRow = {
          ...args.data,
          ipAddress: ctx?.ipAddress ?? null,
          userAgent: ctx?.userAgent ?? null,
          requestId: ctx?.requestId ?? null,
        };
        return {};
      }) as typeof baseDb.auditLog.create);

      // WR-05: Previously this block re-issued the getServerSession mock
      // with the rationale "mockReset above nukes it" — but the mockReset
      // on L558 is against baseDb.auditLog.create, not getServerSession.
      // The beforeEach at L511-529 remains the single source of session
      // mocking for this describe block.

      await auditShareLinkCreation(mockShareLink);

      expect(capturedRow).not.toBeNull();
      expectAuditRowComplete(capturedRow!);
    });
  });
});
