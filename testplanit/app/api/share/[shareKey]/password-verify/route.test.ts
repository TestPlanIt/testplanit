import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/db", () => ({
  baseDb: {
    shareLink: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("bcrypt", () => ({
  default: {
    compare: vi.fn(),
  },
}));

vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: vi.fn(),
}));

vi.mock("~/lib/rate-limit", () => ({
  checkSharePasswordAttempts: vi.fn(),
  clearSharePasswordFailures: vi.fn(),
  recordSharePasswordFailure: vi.fn(),
}));

import bcrypt from "bcrypt";
import { baseDb } from "~/lib/db";
import {
  checkSharePasswordAttempts,
  clearSharePasswordFailures,
  recordSharePasswordFailure,
} from "~/lib/rate-limit";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { verifyShareAccessToken } from "~/lib/shareAccessToken";
import { POST } from "./route";

const createRequest = (
  shareKey: string,
  body: Record<string, any> = {}
): [NextRequest, { params: Promise<{ shareKey: string }> }] => {
  const req = new NextRequest(
    `http://localhost/api/share/${shareKey}/password-verify`,
    {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    }
  );
  const params = { params: Promise.resolve({ shareKey }) };
  return [req, params];
};

const mockShareLink = {
  id: 1,
  passwordHash: "$2b$10$hashedpassword",
  mode: "PASSWORD_PROTECTED",
  isRevoked: false,
  isDeleted: false,
  expiresAt: null,
  entityType: "REPORT",
  entityConfig: { reportType: "test-execution" },
  projectId: 10,
  createdById: "creator-1",
  createdBy: { access: "USER", isActive: true, isDeleted: false },
  snapshot: null,
};

const mockAllowed = {
  allowed: true,
  remainingAttempts: 4,
  resetAt: null,
};

describe("POST /api/share/[shareKey]/password-verify", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Resolved, not returned: these limiters are Valkey-backed and async.
    (checkSharePasswordAttempts as any).mockResolvedValue(mockAllowed);
    (clearSharePasswordFailures as any).mockResolvedValue(undefined);
    (recordSharePasswordFailure as any).mockResolvedValue(undefined);
    (userHasProjectAccess as any).mockResolvedValue(true);
  });

  describe("Input validation", () => {
    it("returns 400 when password is missing", async () => {
      const [req, ctx] = createRequest("abc123", {});
      const response = await POST(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("Password is required");
    });
  });

  describe("Rate limiting", () => {
    it("returns 429 when rate limited", async () => {
      (checkSharePasswordAttempts as any).mockResolvedValue({
        allowed: false,
        remainingAttempts: 0,
        resetAt: new Date("2030-01-01"),
      });

      const [req, ctx] = createRequest("abc123", { password: "test" });
      const response = await POST(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(429);
      expect(data.rateLimited).toBe(true);
      expect(data.resetAt).toBeDefined();
    });
  });

  describe("Share link validation", () => {
    it("returns 404 for non-existent share link", async () => {
      (baseDb.shareLink.findUnique as any).mockResolvedValue(null);

      const [req, ctx] = createRequest("nonexistent", { password: "pass" });
      const response = await POST(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(404);
      expect(data.error).toContain("not found");
    });

    it("returns 403 for revoked share link", async () => {
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        isRevoked: true,
      });

      const [req, ctx] = createRequest("abc123", { password: "pass" });
      const response = await POST(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(403);
      expect(data.error).toContain("revoked");
    });

    it("returns 403 for expired share link", async () => {
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        expiresAt: new Date("2020-01-01"),
      });

      const [req, ctx] = createRequest("abc123", { password: "pass" });
      const response = await POST(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(403);
      expect(data.error).toContain("expired");
    });

    it.each([
      ["a deleted link", { isDeleted: true }],
      ["a saved report", { entityType: "SAVED_REPORT" }],
    ])(
      "answers not found for %s and checks no password",
      async (_l, change) => {
        (baseDb.shareLink.findUnique as any).mockResolvedValue({
          ...mockShareLink,
          ...change,
        });

        const [req, ctx] = createRequest("abc123", { password: "pass" });
        const response = await POST(req, ctx);

        expect(response.status).toBe(404);
        expect((await response.json()).error).toBe("Share link not found");
        expect(bcrypt.compare).not.toHaveBeenCalled();
        expect(recordSharePasswordFailure).not.toHaveBeenCalled();
      }
    );

    it.each([
      ["revoked", { isRevoked: true }, 403, "This share link has been revoked"],
      ["deleted", { isDeleted: true }, 404, "Share link not found"],
      [
        "expired",
        { expiresAt: new Date("2020-01-01") },
        403,
        "This share link has expired",
      ],
    ])(
      "says first that a link is %s, whatever became of its creator",
      async (_label, change, status, error) => {
        (userHasProjectAccess as any).mockResolvedValue(false);
        (baseDb.shareLink.findUnique as any).mockResolvedValue({
          ...mockShareLink,
          ...change,
        });

        const [req, ctx] = createRequest("abc123", { password: "pass" });
        const response = await POST(req, ctx);

        expect(response.status).toBe(status);
        expect((await response.json()).error).toBe(error);
      }
    );

    it("checks no password for a link whose creator can no longer open the project", async () => {
      (userHasProjectAccess as any).mockResolvedValue(false);
      (baseDb.shareLink.findUnique as any).mockResolvedValue(mockShareLink);

      const [req, ctx] = createRequest("abc123", { password: "pass" });
      const response = await POST(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(403);
      expect(data).toEqual({
        error: "This share link can no longer show its report",
      });
      expect(userHasProjectAccess).toHaveBeenCalledWith(
        { id: "creator-1" },
        10
      );
      expect(bcrypt.compare).not.toHaveBeenCalled();
      expect(recordSharePasswordFailure).not.toHaveBeenCalled();
    });

    it("asks for what the rule reads of the link and its creator", async () => {
      (baseDb.shareLink.findUnique as any).mockResolvedValue(mockShareLink);

      const [req, ctx] = createRequest("abc123", { password: "pass" });
      await POST(req, ctx);

      expect(
        (baseDb.shareLink.findUnique as any).mock.calls[0][0].select
      ).toMatchObject({
        isDeleted: true,
        entityType: true,
        entityConfig: true,
        projectId: true,
        createdById: true,
        createdBy: {
          select: { access: true, isActive: true, isDeleted: true },
        },
        snapshot: { select: { id: true } },
      });
    });

    it("returns 400 when share link is not PASSWORD_PROTECTED", async () => {
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        mode: "PUBLIC",
      });

      const [req, ctx] = createRequest("abc123", { password: "pass" });
      const response = await POST(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toContain("does not require a password");
    });

    it("returns 500 when passwordHash is missing on a PASSWORD_PROTECTED link", async () => {
      (baseDb.shareLink.findUnique as any).mockResolvedValue({
        ...mockShareLink,
        passwordHash: null,
      });

      const [req, ctx] = createRequest("abc123", { password: "pass" });
      const response = await POST(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(500);
      expect(data.error).toContain("not configured");
    });
  });

  describe("Password verification", () => {
    it("returns 401 for wrong password and records failed attempt", async () => {
      (baseDb.shareLink.findUnique as any).mockResolvedValue(mockShareLink);
      (bcrypt.compare as any).mockResolvedValue(false);
      (checkSharePasswordAttempts as any)
        .mockResolvedValueOnce(mockAllowed) // initial check
        .mockResolvedValueOnce({
          allowed: true,
          remainingAttempts: 3,
          resetAt: null,
        }); // after recording

      const [req, ctx] = createRequest("abc123", { password: "wrongpassword" });
      const response = await POST(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toBe("Invalid password");
      expect(data.remainingAttempts).toBeDefined();
      expect(recordSharePasswordFailure).toHaveBeenCalledOnce();
    });

    it("limits by share link as well as by the client address", async () => {
      (baseDb.shareLink.findUnique as any).mockResolvedValue(mockShareLink);
      (bcrypt.compare as any).mockResolvedValue(false);

      const req = new NextRequest(
        "http://localhost/api/share/abc123/password-verify",
        {
          method: "POST",
          body: JSON.stringify({ password: "wrongpassword" }),
          headers: {
            "Content-Type": "application/json",
            "x-forwarded-for": "203.0.113.9, 10.0.0.1",
          },
        }
      );
      await POST(req, { params: Promise.resolve({ shareKey: "abc123" }) });

      expect(checkSharePasswordAttempts).toHaveBeenCalledWith(
        "abc123",
        "203.0.113.9"
      );
      expect(recordSharePasswordFailure).toHaveBeenCalledWith(
        "abc123",
        "203.0.113.9"
      );
    });

    it("returns success token for correct password", async () => {
      (baseDb.shareLink.findUnique as any).mockResolvedValue(mockShareLink);
      (bcrypt.compare as any).mockResolvedValue(true);

      const [req, ctx] = createRequest("abc123", {
        password: "correctpassword",
      });
      const response = await POST(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(true);
      // A signed token, never the shareKey (which every link holder knows).
      expect(data.token).not.toBe("abc123");
      expect(
        verifyShareAccessToken(data.token, "abc123", mockShareLink.passwordHash)
      ).toBe(true);
      expect(data.expiresIn).toBe(3600);
    });

    it("clears rate limit after successful verification", async () => {
      (baseDb.shareLink.findUnique as any).mockResolvedValue(mockShareLink);
      (bcrypt.compare as any).mockResolvedValue(true);

      const [req, ctx] = createRequest("abc123", {
        password: "correctpassword",
      });
      await POST(req, ctx);

      expect(clearSharePasswordFailures).toHaveBeenCalledOnce();
      expect(recordSharePasswordFailure).not.toHaveBeenCalled();
    });

    it("calls bcrypt.compare with provided password and stored hash", async () => {
      (baseDb.shareLink.findUnique as any).mockResolvedValue(mockShareLink);
      (bcrypt.compare as any).mockResolvedValue(true);

      const [req, ctx] = createRequest("abc123", { password: "mypassword" });
      await POST(req, ctx);

      expect(bcrypt.compare).toHaveBeenCalledWith(
        "mypassword",
        "$2b$10$hashedpassword"
      );
    });
  });

  describe("Error handling", () => {
    it("returns 500 when database throws", async () => {
      (baseDb.shareLink.findUnique as any).mockRejectedValue(
        new Error("DB error")
      );

      const [req, ctx] = createRequest("abc123", { password: "pass" });
      const response = await POST(req, ctx);
      const data = await response.json();

      expect(response.status).toBe(500);
      expect(data.error).toContain("Failed to verify password");
    });
  });
});
