import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  findUnique: vi.fn(),
  update: vi.fn(),
  verifyTOTP: vi.fn(),
  generateBackupCodes: vi.fn(),
  checkRateLimit: vi.fn(),
  hasCompletedSignIn: vi.fn(),
  auditAuthEvent: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/db", () => ({
  baseDb: { user: { findUnique: mocks.findUnique, update: mocks.update } },
}));
vi.mock("~/lib/two-factor", () => ({
  decryptSecret: () => "secret",
  verifyTOTP: mocks.verifyTOTP,
  generateBackupCodes: mocks.generateBackupCodes,
}));
vi.mock("~/lib/auth-security", () => ({
  checkRateLimit: mocks.checkRateLimit,
}));
vi.mock("~/lib/auth/completedSignIn", () => ({
  hasCompletedSignIn: mocks.hasCompletedSignIn,
  secondFactorAttemptKey: (userId: string) => `2fa-verify-sso:${userId}`,
}));
vi.mock("~/lib/services/auditLog", () => ({
  auditAuthEvent: mocks.auditAuthEvent,
}));
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: unknown) => handler,
}));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));

import { POST } from "./route";

const call = (body: unknown = { token: "123456" }) =>
  POST(
    new NextRequest("http://localhost/api/auth/two-factor/regenerate-codes", {
      method: "POST",
      body: JSON.stringify(body),
    })
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getServerSession.mockResolvedValue({
    user: { id: "user-123", email: "u@example.com", name: "U" },
  });
  mocks.hasCompletedSignIn.mockResolvedValue(true);
  mocks.checkRateLimit.mockResolvedValue(true);
  mocks.findUnique.mockResolvedValue({
    twoFactorEnabled: true,
    twoFactorSecret: "encrypted",
  });
  mocks.verifyTOTP.mockResolvedValue(true);
  mocks.generateBackupCodes.mockReturnValue({
    plainCodes: ["a", "b"],
    hashedCodes: ["ha", "hb"],
  });
});

describe("POST /api/auth/two-factor/regenerate-codes", () => {
  it("answers 403 to a session that has not finished signing in", async () => {
    mocks.hasCompletedSignIn.mockResolvedValue(false);

    const response = await call();

    expect(response.status).toBe(403);
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.findUnique).not.toHaveBeenCalled();
    expect(mocks.verifyTOTP).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("answers 429 after too many attempts, before checking the code", async () => {
    mocks.checkRateLimit.mockResolvedValue(false);

    const response = await call();

    expect(response.status).toBe(429);
    expect(mocks.checkRateLimit).toHaveBeenCalledWith(
      "2fa-verify-sso:user-123",
      {
        windowMs: 60000,
        maxAttempts: 5,
      }
    );
    expect(mocks.verifyTOTP).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("counts a wrong code and stores nothing", async () => {
    mocks.verifyTOTP.mockResolvedValue(false);

    const response = await call();

    expect(response.status).toBe(400);
    expect(mocks.checkRateLimit).toHaveBeenCalledTimes(1);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("returns new codes for the right code", async () => {
    const response = await call();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      backupCodes: ["a", "b"],
    });
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: "user-123" },
      data: { twoFactorBackupCodes: JSON.stringify(["ha", "hb"]) },
    });
  });

  it("answers 400 for a code that is not text, without counting an attempt", async () => {
    const response = await call({ token: { $gt: "" } });

    expect(response.status).toBe(400);
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
  });
});
