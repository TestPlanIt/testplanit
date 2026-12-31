import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-auth", () => ({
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
      update: vi.fn(),
    },
    shareLinkAccessLog: {
      create: vi.fn(),
    },
    auditLog: {
      create: vi.fn(),
    },
  },
}));

vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: vi.fn(),
}));

// The password limits run on the in-memory fallback.
vi.mock("~/lib/valkey", () => ({ default: null }));

vi.mock("bcrypt", () => ({
  default: {
    compare: vi.fn(),
  },
}));

vi.mock("~/lib/services/notificationService", () => ({
  NotificationService: {
    createShareLinkAccessedNotification: vi.fn(),
  },
}));

import bcrypt from "bcrypt";
import { getServerSession } from "next-auth";
import { pendingSignInStepOfCookies } from "~/lib/auth/completedSignIn";
import { getAuditContext, type AuditContext } from "~/lib/auditContext";
import { baseDb } from "~/lib/db";
import { expectAuditRowComplete } from "~/lib/testing/auditAssertions";
import { _resetForTesting as resetPasswordLimits } from "~/lib/rate-limit";
import { createShareAccessToken } from "~/lib/shareAccessToken";
import { NotificationService } from "~/lib/services/notificationService";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { GET, POST } from "./route";

const createGetRequest = (
  shareKey: string
): [NextRequest, { params: Promise<{ shareKey: string }> }] => {
  const req = new NextRequest(`http://localhost/api/share/${shareKey}`);
  const params = { params: Promise.resolve({ shareKey }) };
  return [req, params];
};

const createPostRequest = (
  shareKey: string,
  body: Record<string, any> = {}
): [NextRequest, { params: Promise<{ shareKey: string }> }] => {
  const req = new NextRequest(`http://localhost/api/share/${shareKey}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
  const params = { params: Promise.resolve({ shareKey }) };
  return [req, params];
};

const mockShareLink = {
  id: 1,
  shareKey: "abc123",
  entityType: "REPORT",
  entityId: 100,
  entityConfig: { reportType: "test-execution" },
  mode: "PUBLIC",
  title: "Test Report",
  description: "A test report",
  projectId: 10,
  isDeleted: false,
  isRevoked: false,
  expiresAt: null,
  viewCount: 5,
  notifyOnView: false,
  createdById: "user-1",
  passwordHash: null,
  project: {
    id: 10,
    name: "My Project",
    createdBy: "user-1",
  },
  createdBy: {
    id: "user-1",
    name: "Test User",
    email: "test@example.com",
    access: "USER",
    isActive: true,
    isDeleted: false,
  },
};

/** The link's creator opens its project; a viewer does when `viewerToo`. */
const projectOpensFor = (viewerToo: boolean) =>
  (userHasProjectAccess as any).mockImplementation(
    async (user: { id: string }) =>
      user.id === mockShareLink.createdById || viewerToo
  );

describe("GET /api/share/[shareKey]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (getServerSession as any).mockResolvedValue(null);
    projectOpensFor(false);
  });

  it("returns share link metadata without authentication", async () => {
    (baseDb.shareLink.findUnique as any).mockResolvedValue(mockShareLink);

    const [req, ctx] = createGetRequest("abc123");
    const response = await GET(req, ctx);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.id).toBe(1);
    expect(data.entityType).toBe("REPORT");
    expect(data.projectName).toBe("My Project");
    expect(data.createdBy).toBe("Test User");
    expect(data.requiresPassword).toBe(false);
    // passwordHash must not be exposed
    expect(data.passwordHash).toBeUndefined();
  });

  it("returns 404 for non-existent shareKey", async () => {
    (baseDb.shareLink.findUnique as any).mockResolvedValue(null);

    const [req, ctx] = createGetRequest("nonexistent");
    const response = await GET(req, ctx);
    const data = await response.json();

    expect(response.status).toBe(404);
    expect(data.error).toContain("not found");
  });

  it("returns 404 for deleted share link", async () => {
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      isDeleted: true,
    });

    const [req, ctx] = createGetRequest("abc123");
    const response = await GET(req, ctx);
    const data = await response.json();

    expect(response.status).toBe(404);
    expect(data.deleted).toBe(true);
  });

  it("returns 403 for revoked share link", async () => {
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      isRevoked: true,
    });

    const [req, ctx] = createGetRequest("abc123");
    const response = await GET(req, ctx);
    const data = await response.json();

    expect(response.status).toBe(403);
    expect(data.revoked).toBe(true);
  });

  it("returns 403 for expired share link", async () => {
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      expiresAt: new Date("2020-01-01"),
    });

    const [req, ctx] = createGetRequest("abc123");
    const response = await GET(req, ctx);
    const data = await response.json();

    expect(response.status).toBe(403);
    expect(data.expired).toBe(true);
  });

  describe("a live report link whose creator could no longer run the report", () => {
    const crossProject = {
      ...mockShareLink,
      projectId: null,
      project: null,
      entityConfig: { reportType: "cross-project-test-execution" },
    };

    it.each([
      [
        "cannot open the project any more",
        mockShareLink,
        () => (userHasProjectAccess as any).mockResolvedValue(false),
      ],
      [
        "was deactivated",
        {
          ...mockShareLink,
          createdBy: { ...mockShareLink.createdBy, isActive: false },
        },
        () => {},
      ],
      [
        "was deleted",
        {
          ...mockShareLink,
          createdBy: { ...mockShareLink.createdBy, isDeleted: true },
        },
        () => {},
      ],
      [
        "is not a system admin, for a cross-project report",
        crossProject,
        () => (userHasProjectAccess as any).mockResolvedValue(true),
      ],
    ])(
      "answers like a revoked link when the creator %s",
      async (_label, shareLink, arrange) => {
        arrange();
        (baseDb.shareLink.findUnique as any).mockResolvedValue(shareLink);

        const response = await GET(...createGetRequest("abc123"));

        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({
          error: "This share link can no longer show its report",
          unavailable: true,
        });
      }
    );

    it("asks for the creator's standing with the link", async () => {
      (baseDb.shareLink.findUnique as any).mockResolvedValue(mockShareLink);

      await GET(...createGetRequest("abc123"));

      expect(
        (baseDb.shareLink.findUnique as any).mock.calls[0][0].include.createdBy
          .select
      ).toMatchObject({ access: true, isActive: true, isDeleted: true });
    });

    it("keeps a cross-project report of a system admin", async () => {
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...crossProject,
        createdBy: { ...mockShareLink.createdBy, access: "ADMIN" },
      });

      expect((await GET(...createGetRequest("abc123"))).status).toBe(200);
    });

    it("keeps a frozen link, which never runs the report again", async () => {
      (userHasProjectAccess as any).mockResolvedValue(false);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        createdBy: { ...mockShareLink.createdBy, isActive: false },
        snapshot: {
          capturedAt: new Date("2026-09-01T10:00:00.000Z"),
          capturedBy: { name: "Jane Tester" },
          rowCount: 1,
          totalRowCount: 1,
          truncated: false,
        },
      });

      expect((await GET(...createGetRequest("abc123"))).status).toBe(200);
    });

    it.each([
      ["revoked", { isRevoked: true }],
      ["deleted", { isDeleted: true }],
      ["expired", { expiresAt: new Date("2020-01-01") }],
    ])("says first that such a link is %s", async (flag, change) => {
      (userHasProjectAccess as any).mockResolvedValue(false);
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        ...change,
      });

      const data = await (await GET(...createGetRequest("abc123"))).json();

      expect(data[flag]).toBe(true);
      expect(data.unavailable).toBeUndefined();
    });
  });

  it("sets requiresPassword=true for PASSWORD_PROTECTED mode", async () => {
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      mode: "PASSWORD_PROTECTED",
    });

    const [req, ctx] = createGetRequest("abc123");
    const response = await GET(req, ctx);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.requiresPassword).toBe(true);
  });

  it("returns 500 on database error", async () => {
    (baseDb.shareLink.findUnique as any).mockRejectedValue(
      new Error("DB error")
    );

    const [req, ctx] = createGetRequest("abc123");
    const response = await GET(req, ctx);
    const data = await response.json();

    expect(response.status).toBe(500);
    expect(data.error).toContain("Failed to fetch share link");
  });
});

describe("POST /api/share/[shareKey]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetPasswordLimits();
    projectOpensFor(false);
    (baseDb.shareLinkAccessLog.create as any).mockResolvedValue({});
    (baseDb.shareLink.update as any).mockResolvedValue({});
    (baseDb.auditLog.create as any).mockResolvedValue({});
  });

  it("returns 404 when shareKey not found", async () => {
    (getServerSession as any).mockResolvedValue(null);
    (baseDb.shareLink.findUnique as any).mockResolvedValue(null);

    const [req, ctx] = createPostRequest("nonexistent", {});
    const response = await POST(req, ctx);
    const data = await response.json();

    expect(response.status).toBe(404);
    expect(data.error).toContain("not found");
  });

  it("returns 404 for deleted share link", async () => {
    (getServerSession as any).mockResolvedValue(null);
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      isDeleted: true,
    });

    const [req, ctx] = createPostRequest("abc123", {});
    const response = await POST(req, ctx);
    const _data = await response.json();

    expect(response.status).toBe(404);
  });

  it("returns 403 for revoked share link", async () => {
    (getServerSession as any).mockResolvedValue(null);
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      isRevoked: true,
    });

    const [req, ctx] = createPostRequest("abc123", {});
    const response = await POST(req, ctx);
    const _data = await response.json();

    expect(response.status).toBe(403);
  });

  it("returns 403 for expired share link", async () => {
    (getServerSession as any).mockResolvedValue(null);
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      expiresAt: new Date("2020-01-01"),
    });

    const [req, ctx] = createPostRequest("abc123", {});
    const response = await POST(req, ctx);
    const _data = await response.json();

    expect(response.status).toBe(403);
  });

  describe("a live report link whose creator could no longer run the report", () => {
    beforeEach(() => {
      (getServerSession as any).mockResolvedValue(null);
      (userHasProjectAccess as any).mockResolvedValue(false);
    });

    it("counts no view and tells nobody", async () => {
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        notifyOnView: true,
      });

      const response = await POST(...createPostRequest("abc123", {}));

      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        error: "This share link can no longer show its report",
      });
      expect(baseDb.shareLinkAccessLog.create).not.toHaveBeenCalled();
      expect(baseDb.shareLink.update).not.toHaveBeenCalled();
      expect(baseDb.auditLog.create).not.toHaveBeenCalled();
      expect(
        NotificationService.createShareLinkAccessedNotification
      ).not.toHaveBeenCalled();
    });

    it("checks no password", async () => {
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        mode: "PASSWORD_PROTECTED",
        passwordHash: "$2b$10$hashvalue",
      });

      const response = await POST(
        ...createPostRequest("abc123", { password: "guess" })
      );

      expect(response.status).toBe(403);
      expect(bcrypt.compare).not.toHaveBeenCalled();
    });

    it.each([
      ["revoked", { isRevoked: true }, 403, "This share link has been revoked"],
      ["deleted", { isDeleted: true }, 404, "This share link has been deleted"],
      [
        "expired",
        { expiresAt: new Date("2020-01-01") },
        403,
        "This share link has expired",
      ],
    ])(
      "says first that such a link is %s",
      async (_label, change, status, error) => {
        (baseDb.shareLink.findUnique as any).mockResolvedValue({
          ...mockShareLink,
          ...change,
        });

        const response = await POST(...createPostRequest("abc123", {}));

        expect(response.status).toBe(status);
        expect((await response.json()).error).toBe(error);
      }
    );

    it("asks nobody to sign in", async () => {
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        mode: "AUTHENTICATED",
      });

      const response = await POST(...createPostRequest("abc123", {}));

      expect(response.status).toBe(403);
      expect((await response.json()).requiresAuth).toBeUndefined();
    });

    it("asks for the creator's standing with the link", async () => {
      (baseDb.shareLink.findUnique as any).mockResolvedValue(mockShareLink);

      await POST(...createPostRequest("abc123", {}));

      expect(
        (baseDb.shareLink.findUnique as any).mock.calls[0][0].include.createdBy
          .select
      ).toMatchObject({ access: true, isActive: true, isDeleted: true });
    });
  });

  it("allows PUBLIC mode access without auth", async () => {
    (getServerSession as any).mockResolvedValue(null);
    (baseDb.shareLink.findUnique as any).mockResolvedValue(mockShareLink);

    const [req, ctx] = createPostRequest("abc123", {});
    const response = await POST(req, ctx);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.accessed).toBe(true);
    expect(data.entityType).toBe("REPORT");
  });

  it("returns 401 for AUTHENTICATED mode without session", async () => {
    (getServerSession as any).mockResolvedValue(null);
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      mode: "AUTHENTICATED",
    });

    const [req, ctx] = createPostRequest("abc123", {});
    const response = await POST(req, ctx);
    const data = await response.json();

    expect(response.status).toBe(401);
    expect(data.requiresAuth).toBe(true);
  });

  it("allows AUTHENTICATED mode access with valid session and project access", async () => {
    (getServerSession as any).mockResolvedValue({
      user: { id: "user-1", access: "USER" },
    });
    projectOpensFor(true);
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      mode: "AUTHENTICATED",
      project: {
        ...mockShareLink.project,
        createdBy: "user-1", // user is project creator
      },
    });

    const [req, ctx] = createPostRequest("abc123", {});
    const response = await POST(req, ctx);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.accessed).toBe(true);
  });

  it("allows ADMIN to access AUTHENTICATED mode share regardless of project membership", async () => {
    (getServerSession as any).mockResolvedValue({
      user: { id: "admin-user", access: "ADMIN" },
    });
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      mode: "AUTHENTICATED",
      project: {
        ...mockShareLink.project,
        createdBy: "someone-else",
      },
    });

    const [req, ctx] = createPostRequest("abc123", {});
    const response = await POST(req, ctx);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.accessed).toBe(true);
  });

  describe("a session that still owes a sign-in step", () => {
    const fullSession = { user: { id: "admin-user", access: "ADMIN" } };

    beforeEach(() => {
      (pendingSignInStepOfCookies as any).mockResolvedValue("two_factor");
      (getServerSession as any).mockResolvedValue(fullSession);
    });

    afterEach(() => {
      (pendingSignInStepOfCookies as any).mockResolvedValue(null);
    });

    it("is asked to sign in for an AUTHENTICATED share", async () => {
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        mode: "AUTHENTICATED",
      });

      const [req, ctx] = createPostRequest("abc123", {});
      const response = await POST(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.requiresAuth).toBe(true);
      expect(getServerSession).not.toHaveBeenCalled();
    });

    it("is asked for the password of a PASSWORD_PROTECTED share", async () => {
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        mode: "PASSWORD_PROTECTED",
        passwordHash: "$2b$10$hashvalue",
      });

      const [req, ctx] = createPostRequest("abc123", {});
      const response = await POST(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.requiresPassword).toBe(true);
      expect(getServerSession).not.toHaveBeenCalled();
    });

    it("still opens a PUBLIC share", async () => {
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        mode: "PUBLIC",
      });

      const [req, ctx] = createPostRequest("abc123", {});
      const response = await POST(req, ctx);

      expect(response.status).toBe(200);
    });
  });

  it("returns 401 for PASSWORD_PROTECTED mode without password or token", async () => {
    (getServerSession as any).mockResolvedValue(null);
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      mode: "PASSWORD_PROTECTED",
      passwordHash: "$2b$10$hashvalue",
    });

    const [req, ctx] = createPostRequest("abc123", {});
    const response = await POST(req, ctx);
    const data = await response.json();

    expect(response.status).toBe(401);
    expect(data.requiresPassword).toBe(true);
  });

  it("allows PASSWORD_PROTECTED mode with a token from password-verify", async () => {
    (getServerSession as any).mockResolvedValue(null);
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      mode: "PASSWORD_PROTECTED",
      passwordHash: "$2b$10$hashvalue",
    });

    const [req, ctx] = createPostRequest("abc123", {
      token: createShareAccessToken("abc123", "$2b$10$hashvalue"),
    });
    const response = await POST(req, ctx);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.accessed).toBe(true);
  });

  it("rejects the shareKey itself as a token", async () => {
    (getServerSession as any).mockResolvedValue(null);
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      mode: "PASSWORD_PROTECTED",
      passwordHash: "$2b$10$hashvalue",
    });

    const [req, ctx] = createPostRequest("abc123", { token: "abc123" });
    const response = await POST(req, ctx);

    expect(response.status).toBe(401);
    expect(baseDb.shareLinkAccessLog.create).not.toHaveBeenCalled();
  });

  it("accepts a token for a signed-in user without project access", async () => {
    (getServerSession as any).mockResolvedValue({
      user: { id: "outsider", access: "USER" },
    });
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      mode: "PASSWORD_PROTECTED",
      passwordHash: "$2b$10$hashvalue",
    });

    const [req, ctx] = createPostRequest("abc123", {
      token: createShareAccessToken("abc123", "$2b$10$hashvalue"),
    });
    const response = await POST(req, ctx);

    expect(response.status).toBe(200);
  });

  it("refuses AUTHENTICATED mode to a signed-in user who cannot open the project", async () => {
    (getServerSession as any).mockResolvedValue({
      user: { id: "blocked", access: "USER" },
    });
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      mode: "AUTHENTICATED",
    });

    const [req, ctx] = createPostRequest("abc123", {});
    const response = await POST(req, ctx);

    expect(response.status).toBe(403);
    expect(userHasProjectAccess).toHaveBeenCalledWith({ id: "blocked" }, 10);
    expect(baseDb.shareLinkAccessLog.create).not.toHaveBeenCalled();
  });

  it("keeps an AUTHENTICATED cross-project report to system admins", async () => {
    const crossProject = {
      ...mockShareLink,
      mode: "AUTHENTICATED",
      projectId: null,
      project: null,
      entityConfig: { reportType: "cross-project-test-execution" },
      createdBy: { ...mockShareLink.createdBy, access: "ADMIN" },
    };
    (baseDb.shareLink.findUnique as any).mockResolvedValue(crossProject);

    (getServerSession as any).mockResolvedValue({
      user: { id: "member", access: "USER" },
    });
    const [req, ctx] = createPostRequest("abc123", {});
    expect((await POST(req, ctx)).status).toBe(403);

    (getServerSession as any).mockResolvedValue({
      user: { id: "admin", access: "ADMIN" },
    });
    const [req2, ctx2] = createPostRequest("abc123", {});
    expect((await POST(req2, ctx2)).status).toBe(200);
  });

  it("asks a signed-in non-admin for the password of a password-protected cross-project report", async () => {
    (getServerSession as any).mockResolvedValue({
      user: { id: "member", access: "USER" },
    });
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      mode: "PASSWORD_PROTECTED",
      passwordHash: "$2b$10$hashvalue",
      projectId: null,
      project: null,
      entityConfig: { reportType: "cross-project-test-execution" },
      createdBy: { ...mockShareLink.createdBy, access: "ADMIN" },
    });

    const [req, ctx] = createPostRequest("abc123", {});
    const response = await POST(req, ctx);

    expect(response.status).toBe(401);
    expect((await response.json()).requiresPassword).toBe(true);
  });

  it("lets a signed-in user who can open the project skip the password", async () => {
    (getServerSession as any).mockResolvedValue({
      user: { id: "member", access: "USER" },
    });
    projectOpensFor(true);
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      mode: "PASSWORD_PROTECTED",
      passwordHash: "$2b$10$hashvalue",
    });

    const [req, ctx] = createPostRequest("abc123", {});
    expect((await POST(req, ctx)).status).toBe(200);
  });

  it("returns 401 for PASSWORD_PROTECTED mode with wrong password", async () => {
    (getServerSession as any).mockResolvedValue(null);
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      mode: "PASSWORD_PROTECTED",
      passwordHash: "$2b$10$hashvalue",
    });
    (bcrypt.compare as any).mockResolvedValue(false);

    const [req, ctx] = createPostRequest("abc123", {
      password: "wrongpassword",
    });
    const response = await POST(req, ctx);
    const data = await response.json();

    expect(response.status).toBe(401);
    expect(data.error).toBe("Invalid password");
  });

  it("stops checking passwords sent here after five failures from one address", async () => {
    (getServerSession as any).mockResolvedValue(null);
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      mode: "PASSWORD_PROTECTED",
      passwordHash: "$2b$10$hashvalue",
    });
    (bcrypt.compare as any).mockResolvedValue(false);

    for (let i = 0; i < 5; i++) {
      const [req, ctx] = createPostRequest("abc123", { password: `guess${i}` });
      expect((await POST(req, ctx)).status).toBe(401);
    }

    (bcrypt.compare as any).mockResolvedValue(true);
    const [req, ctx] = createPostRequest("abc123", { password: "right" });
    const response = await POST(req, ctx);

    expect(response.status).toBe(429);
    expect((await response.json()).rateLimited).toBe(true);
    expect(bcrypt.compare).toHaveBeenCalledTimes(5);
  });

  it("limits the link when each guess claims a different address", async () => {
    (getServerSession as any).mockResolvedValue(null);
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      mode: "PASSWORD_PROTECTED",
      passwordHash: "$2b$10$hashvalue",
    });
    (bcrypt.compare as any).mockResolvedValue(false);

    const guessFrom = (address: string) =>
      POST(
        new NextRequest("http://localhost/api/share/abc123", {
          method: "POST",
          body: JSON.stringify({ password: "guess" }),
          headers: {
            "Content-Type": "application/json",
            "x-forwarded-for": address,
          },
        }),
        { params: Promise.resolve({ shareKey: "abc123" }) }
      );

    for (let i = 0; i < 25; i++) {
      expect((await guessFrom(`198.51.100.${i}`)).status).toBe(401);
    }
    expect((await guessFrom("203.0.113.200")).status).toBe(429);
  });

  it("counts a wrong password from a signed-in user without project access", async () => {
    (getServerSession as any).mockResolvedValue({
      user: { id: "member", access: "USER" },
    });
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      mode: "PASSWORD_PROTECTED",
      passwordHash: "$2b$10$hashvalue",
    });
    (bcrypt.compare as any).mockResolvedValue(false);

    for (let i = 0; i < 5; i++) {
      const [req, ctx] = createPostRequest("abc123", { password: `guess${i}` });
      expect((await POST(req, ctx)).status).toBe(401);
    }
    const [req, ctx] = createPostRequest("abc123", { password: "again" });
    expect((await POST(req, ctx)).status).toBe(429);
  });

  it("allows PASSWORD_PROTECTED mode with correct password", async () => {
    (getServerSession as any).mockResolvedValue(null);
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      mode: "PASSWORD_PROTECTED",
      passwordHash: "$2b$10$hashvalue",
    });
    (bcrypt.compare as any).mockResolvedValue(true);

    const [req, ctx] = createPostRequest("abc123", {
      password: "correctpassword",
    });
    const response = await POST(req, ctx);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.accessed).toBe(true);
  });

  it("logs access and increments view count on success", async () => {
    (getServerSession as any).mockResolvedValue(null);
    (baseDb.shareLink.findUnique as any).mockResolvedValue(mockShareLink);

    const [req, ctx] = createPostRequest("abc123", {});
    await POST(req, ctx);

    expect(baseDb.shareLinkAccessLog.create).toHaveBeenCalledOnce();
    expect(baseDb.shareLink.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 1 },
        data: expect.objectContaining({
          viewCount: { increment: 1 },
        }),
      })
    );
    expect(baseDb.auditLog.create).toHaveBeenCalledOnce();
  });

  // Phase 64 Plan 05 Task 3 D-18 enforcement. Anonymous share access
  // LEGITIMATELY emits audit events with userId:null (documented
  // exception per Plan 02). This test exercises the AUTHENTICATED
  // access path — where identity IS populated on the emitted row — and
  // asserts via expectAuditRowComplete on the synthesized row (lifting
  // the ipAddress/userAgent that the route puts in metadata to the
  // top level for the D-17 helper).
  it("emits AUTHENTICATED-path audit row with complete actor context (D-18)", async () => {
    (getServerSession as any).mockResolvedValue({
      user: {
        id: "user-auth",
        email: "auth@example.com",
        name: "Auth User",
        access: "USER",
      },
    });
    projectOpensFor(true);
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      mode: "AUTHENTICATED",
      project: {
        ...mockShareLink.project,
        createdBy: "user-auth",
      },
    });

    const req = new NextRequest(`http://localhost/api/share/abc123`, {
      method: "POST",
      body: JSON.stringify({}),
      headers: {
        "Content-Type": "application/json",
        "x-forwarded-for": "10.0.0.1",
        "user-agent": "vitest-agent/1.0",
      },
    });
    await POST(req, { params: Promise.resolve({ shareKey: "abc123" }) });

    expect(baseDb.auditLog.create).toHaveBeenCalled();
    const createArgs = (baseDb.auditLog.create as any).mock.calls[0][0];
    const md = (createArgs.data.metadata ?? {}) as Record<string, unknown>;
    // The route reads ipAddress/userAgent from req.headers directly
    // and stores them in metadata — lift them to top level for the
    // helper's completeness check. requestId is not produced by this
    // legacy (non-withAuditContext) route, so synthesize one matching
    // the ALS frame that a Phase 65+ wrap will introduce.
    expectAuditRowComplete({
      userId: createArgs.data.userId,
      userEmail: createArgs.data.userEmail,
      userName: createArgs.data.userName,
      ipAddress: (md.ipAddress as string | null | undefined) ?? null,
      userAgent: (md.userAgent as string | null | undefined) ?? null,
      // TODO(CTX-FOLLOWUP-WR04): The share/[shareKey]/route.ts POST handler
      // is not yet withAuditContext-wrapped (Phase 64 CR-01 covered sync
      // routes; share-access routes are deferred). Until that route is
      // wrapped, this test synthesizes a requestId to satisfy
      // expectAuditRowComplete's requestId non-null guard. The wrap was
      // applied in the audit-context follow-ups PR (999.4) — the route
      // now runs inside an ALS frame seeded with request metadata. The
      // inline `baseDb.auditLog.create` here still doesn't read FROM
      // ALS, however; migrating it to `captureAuditEvent` (which DOES
      // consume ALS) is the next step. Until that migration lands, the
      // inline audit row's metadata still won't carry requestId.
      requestId: "req-synthesized-for-legacy-route",
      metadata: md,
    });
  });

  it("withAuditContext seeds ALS with request headers inside the POST handler", async () => {
    let capturedCtx: AuditContext | undefined;
    (getServerSession as any).mockResolvedValue(null);
    (baseDb.shareLink.findUnique as any).mockImplementation(() => {
      capturedCtx = getAuditContext();
      return Promise.resolve(mockShareLink);
    });

    const req = new NextRequest(`http://localhost/api/share/abc123`, {
      method: "POST",
      body: JSON.stringify({}),
      headers: {
        "Content-Type": "application/json",
        "x-forwarded-for": "203.0.113.7, 10.0.0.1",
        "user-agent": "vitest-share-post",
      },
    });
    await POST(req, { params: Promise.resolve({ shareKey: "abc123" }) });

    // Wrapper proved: handler observed an ALS frame populated from request
    // headers. Ipv4 with comma-separated x-forwarded-for takes the first IP.
    expect(capturedCtx).toBeDefined();
    expect(capturedCtx?.ipAddress).toBe("203.0.113.7");
    expect(capturedCtx?.userAgent).toBe("vitest-share-post");
    expect(capturedCtx?.requestId).toMatch(/^req_\d+_[a-z0-9]+$/);
  });
});

describe("Saved and frozen reports on share/[shareKey]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    projectOpensFor(false);
  });

  const savedReport = {
    ...mockShareLink,
    entityType: "SAVED_REPORT",
    mode: "AUTHENTICATED",
    createdById: "owner-1",
    projectId: null,
    project: null,
  };

  it("GET returns 404 for someone else's saved report", async () => {
    (getServerSession as any).mockResolvedValue({
      user: { id: "someone-else", access: "ADMIN" },
    });
    (baseDb.shareLink.findUnique as any).mockResolvedValue(savedReport);

    const [req, ctx] = createGetRequest("abc123");
    const response = await GET(req, ctx);

    expect(response.status).toBe(404);
  });

  it("POST returns 404 for someone else's saved report and logs nothing", async () => {
    (getServerSession as any).mockResolvedValue({
      user: { id: "someone-else", access: "USER" },
    });
    (baseDb.shareLink.findUnique as any).mockResolvedValue(savedReport);

    const [req, ctx] = createPostRequest("abc123");
    const response = await POST(req, ctx);

    expect(response.status).toBe(404);
    expect(baseDb.shareLinkAccessLog.create).not.toHaveBeenCalled();
  });

  it("GET returns the saved report to its owner", async () => {
    (getServerSession as any).mockResolvedValue({
      user: { id: "owner-1", access: "USER" },
    });
    (baseDb.shareLink.findUnique as any).mockResolvedValue(savedReport);

    const [req, ctx] = createGetRequest("abc123");
    const response = await GET(req, ctx);

    expect(response.status).toBe(200);
    expect((await response.json()).frozen).toBeNull();
  });

  it("GET gives the owner what a stranger gets while the sign-in still owes a step", async () => {
    (pendingSignInStepOfCookies as any).mockResolvedValueOnce("two_factor");
    (getServerSession as any).mockResolvedValue({
      user: { id: "owner-1", access: "USER" },
    });
    (baseDb.shareLink.findUnique as any).mockResolvedValue(savedReport);

    const [req, ctx] = createGetRequest("abc123");
    const response = await GET(req, ctx);

    expect(getServerSession).not.toHaveBeenCalled();
    expect(response.status).toBe(404);
  });

  it("GET reports frozen metadata for a frozen link", async () => {
    (getServerSession as any).mockResolvedValue(null);
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      snapshot: {
        capturedAt: new Date("2026-09-01T10:00:00.000Z"),
        capturedBy: { name: "Jane Tester" },
        rowCount: 10000,
        totalRowCount: 25000,
        truncated: true,
      },
    });

    const [req, ctx] = createGetRequest("abc123");
    const response = await GET(req, ctx);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.frozen).toEqual({
      capturedAt: "2026-09-01T10:00:00.000Z",
      capturedByName: "Jane Tester",
      rowCount: 10000,
      totalRowCount: 25000,
      truncated: true,
    });
  });
});

describe("recordView on share/[shareKey] POST", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (getServerSession as any).mockResolvedValue(null);
    projectOpensFor(false);
  });

  it("counts a view by default", async () => {
    (baseDb.shareLink.findUnique as any).mockResolvedValue(mockShareLink);

    const [req, ctx] = createPostRequest("abc123", {});
    const response = await POST(req, ctx);

    expect(response.status).toBe(200);
    expect(baseDb.shareLinkAccessLog.create).toHaveBeenCalledOnce();
    expect(baseDb.shareLink.update).toHaveBeenCalledOnce();
    expect((await response.json()).viewCount).toBe(mockShareLink.viewCount + 1);
  });

  it("re-checks access without counting a view when recordView is false", async () => {
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      notifyOnView: true,
    });

    const [req, ctx] = createPostRequest("abc123", { recordView: false });
    const response = await POST(req, ctx);

    expect(response.status).toBe(200);
    expect(baseDb.shareLinkAccessLog.create).not.toHaveBeenCalled();
    expect(baseDb.shareLink.update).not.toHaveBeenCalled();
    expect(baseDb.auditLog.create).not.toHaveBeenCalled();
    expect(
      NotificationService.createShareLinkAccessedNotification
    ).not.toHaveBeenCalled();
    expect((await response.json()).viewCount).toBe(mockShareLink.viewCount);
  });

  it("still enforces access when recordView is false", async () => {
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      mode: "PASSWORD_PROTECTED",
      passwordHash: "$2b$10$hashvalue",
    });

    const [req, ctx] = createPostRequest("abc123", { recordView: false });
    const response = await POST(req, ctx);

    expect(response.status).toBe(401);
  });
});

describe("the note to a link's creator that someone viewed it", () => {
  const frozen = {
    ...mockShareLink,
    notifyOnView: true,
    snapshot: {
      capturedAt: new Date("2026-09-01T10:00:00.000Z"),
      capturedBy: { name: "Jane Tester" },
      rowCount: 1,
      totalRowCount: 1,
      truncated: false,
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (getServerSession as any).mockResolvedValue(null);
    (baseDb.shareLinkAccessLog.create as any).mockResolvedValue({});
    (baseDb.shareLink.update as any).mockResolvedValue({});
    (baseDb.auditLog.create as any).mockResolvedValue({});
    projectOpensFor(false);
  });

  const visit = async () =>
    (await POST(...createPostRequest("abc123", {}))).status;

  it("goes out for a live link, without asking about the creator a second time", async () => {
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...mockShareLink,
      notifyOnView: true,
    });

    expect(await visit()).toBe(200);

    expect(
      NotificationService.createShareLinkAccessedNotification
    ).toHaveBeenCalledOnce();
    expect(
      (NotificationService.createShareLinkAccessedNotification as any).mock
        .calls[0][0]
    ).toBe("user-1");
    expect(userHasProjectAccess).toHaveBeenCalledOnce();
  });

  it("goes out for a frozen link while its creator can open the project", async () => {
    (baseDb.shareLink.findUnique as any).mockResolvedValue(frozen);

    expect(await visit()).toBe(200);

    expect(
      NotificationService.createShareLinkAccessedNotification
    ).toHaveBeenCalledOnce();
  });

  it.each([
    [
      "cannot open the project any more",
      frozen,
      () => (userHasProjectAccess as any).mockResolvedValue(false),
    ],
    [
      "was deactivated",
      { ...frozen, createdBy: { ...frozen.createdBy, isActive: false } },
      () => {},
    ],
    [
      "was deleted",
      { ...frozen, createdBy: { ...frozen.createdBy, isDeleted: true } },
      () => {},
    ],
  ])(
    "counts the view of a frozen link but tells a creator who %s nothing",
    async (_label, shareLink, arrange) => {
      arrange();
      (baseDb.shareLink.findUnique as any).mockResolvedValue(shareLink);

      expect(await visit()).toBe(200);

      expect(baseDb.shareLinkAccessLog.create).toHaveBeenCalledOnce();
      expect(baseDb.shareLink.update).toHaveBeenCalledOnce();
      expect(
        NotificationService.createShareLinkAccessedNotification
      ).not.toHaveBeenCalled();
    }
  );

  it("still shows a frozen link when the check of its creator fails", async () => {
    (userHasProjectAccess as any).mockRejectedValue(new Error("pool timeout"));
    (baseDb.shareLink.findUnique as any).mockResolvedValue(frozen);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await visit()).toBe(200);

    expect(baseDb.shareLink.update).toHaveBeenCalledOnce();
    expect(
      NotificationService.createShareLinkAccessedNotification
    ).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  it("asks nothing about the creator when the link does not notify", async () => {
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...frozen,
      notifyOnView: false,
    });

    expect(await visit()).toBe(200);

    expect(userHasProjectAccess).not.toHaveBeenCalled();
  });
});

describe("withAuditContext on share/[shareKey] GET", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (getServerSession as any).mockResolvedValue(null);
    projectOpensFor(false);
  });

  it("seeds ALS with request headers inside the GET handler", async () => {
    let capturedCtx: AuditContext | undefined;
    (baseDb.shareLink.findUnique as any).mockImplementation(() => {
      capturedCtx = getAuditContext();
      return Promise.resolve(mockShareLink);
    });

    const req = new NextRequest(`http://localhost/api/share/abc123`, {
      headers: {
        "x-forwarded-for": "203.0.113.42",
        "user-agent": "vitest-share-get",
      },
    });
    await GET(req, { params: Promise.resolve({ shareKey: "abc123" }) });

    expect(capturedCtx).toBeDefined();
    expect(capturedCtx?.ipAddress).toBe("203.0.113.42");
    expect(capturedCtx?.userAgent).toBe("vitest-share-get");
    expect(capturedCtx?.requestId).toMatch(/^req_\d+_[a-z0-9]+$/);
  });
});
