import crypto from "crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { findUnique, update } = vi.hoisted(() => ({
  findUnique: vi.fn(),
  update: vi.fn(),
}));

vi.mock("@/lib/rawDb", () => ({
  rawDb: { integration: { findUnique, update } },
}));
vi.mock("@/lib/services/auditLog", () => ({ captureAuditEvent: vi.fn() }));

import { AuthenticationService } from "./AuthenticationService";

const hash = (state: string) =>
  crypto.createHash("sha256").update(state).digest("hex");
const inMinutes = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000).toISOString();

describe("AuthenticationService OAuth state", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("stores a state under its hash, never the raw value, and keeps other pending flows", async () => {
    findUnique.mockResolvedValue({
      settings: {
        baseUrl: "https://tracker.example.com",
        oauthState: {
          other: { userId: "u2", expiresAt: inMinutes(5) },
          stale: { userId: "u3", expiresAt: inMinutes(-5) },
        },
      },
    });

    await AuthenticationService.storeOAuthState(
      "u1",
      4,
      "raw-state",
      600,
      "/en-US/projects"
    );

    const settings = update.mock.calls[0][0].data.settings;
    expect(settings.baseUrl).toBe("https://tracker.example.com");
    expect(Object.keys(settings.oauthState).sort()).toEqual(
      [hash("raw-state"), "other"].sort()
    );
    expect(JSON.stringify(settings)).not.toContain("raw-state");
    expect(settings.oauthState[hash("raw-state")]).toMatchObject({
      userId: "u1",
      returnUrl: "/en-US/projects",
    });
  });

  it("verifies a state by its hash, and not by a stored raw key", async () => {
    findUnique.mockResolvedValue({
      settings: {
        oauthState: {
          [hash("raw-state")]: { userId: "u1", expiresAt: inMinutes(5) },
          "old-raw": { userId: "u9", expiresAt: inMinutes(5) },
        },
      },
    });

    await expect(
      AuthenticationService.verifyOAuthState(4, "raw-state")
    ).resolves.toEqual({ valid: true, userId: "u1", returnUrl: undefined });
    await expect(
      AuthenticationService.verifyOAuthState(4, "old-raw")
    ).resolves.toEqual({ valid: false });
  });

  it("removes a used state by its hash", async () => {
    findUnique.mockResolvedValue({
      settings: {
        oauthState: {
          [hash("raw-state")]: { userId: "u1", expiresAt: inMinutes(5) },
          other: { userId: "u2", expiresAt: inMinutes(5) },
        },
      },
    });

    await AuthenticationService.cleanupOAuthState(4, "raw-state");

    expect(update.mock.calls[0][0].data.settings.oauthState).toEqual({
      other: expect.objectContaining({ userId: "u2" }),
    });
  });
});
