import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getToken, cookieStore } = vi.hoisted(() => ({
  getToken: vi.fn(),
  cookieStore: { getAll: () => [] },
}));
vi.mock("next-auth/jwt", () => ({ getToken }));
vi.mock("next/headers", () => ({ cookies: async () => cookieStore }));

import {
  hasCompletedSignIn,
  pendingSignInStepOfCookies,
  secondFactorAttemptKey,
} from "./completedSignIn";

const request = {} as NextRequest;

describe("hasCompletedSignIn", () => {
  beforeEach(() => vi.clearAllMocks());

  it("is false without a session token", async () => {
    getToken.mockResolvedValue(null);
    expect(await hasCompletedSignIn(request)).toBe(false);
  });

  it.each([
    ["a second factor", { twoFactorRequired: true, twoFactorVerified: false }],
    ["the two-factor setup", { twoFactorSetupRequired: true }],
    ["a password change", { mustChangePassword: true }],
  ])("is false for a session that still owes %s", async (_name, claims) => {
    getToken.mockResolvedValue({ sub: "u1", ...claims });
    expect(await hasCompletedSignIn(request)).toBe(false);
  });

  it("is true once every step is passed", async () => {
    getToken.mockResolvedValue({
      sub: "u1",
      twoFactorRequired: true,
      twoFactorVerified: true,
    });
    expect(await hasCompletedSignIn(request)).toBe(true);
  });
});

describe("pendingSignInStepOfCookies", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads the token from the request's own cookies", async () => {
    getToken.mockResolvedValue(null);

    await pendingSignInStepOfCookies();

    expect(getToken).toHaveBeenCalledTimes(1);
    expect(getToken.mock.calls[0][0].req.cookies).toBe(cookieStore);
  });

  it("is null without a session token", async () => {
    getToken.mockResolvedValue(null);
    expect(await pendingSignInStepOfCookies()).toBeNull();
  });

  it.each([
    ["two_factor", { twoFactorRequired: true, twoFactorVerified: false }],
    ["two_factor_setup", { twoFactorSetupRequired: true }],
    ["password_change", { mustChangePassword: true }],
  ])("names %s for a session that still owes it", async (step, claims) => {
    getToken.mockResolvedValue({ sub: "u1", ...claims });
    expect(await pendingSignInStepOfCookies()).toBe(step);
  });

  it("is null once every step is passed", async () => {
    getToken.mockResolvedValue({
      sub: "u1",
      twoFactorRequired: true,
      twoFactorVerified: true,
    });
    expect(await pendingSignInStepOfCookies()).toBeNull();
  });
});

describe("secondFactorAttemptKey", () => {
  it("is one key per account, apart from the password path's own", () => {
    // A session someone else holds must not be able to use up the attempts
    // of the owner's password sign-in.
    expect(secondFactorAttemptKey("u1")).toBe("2fa-verify-sso:u1");
  });
});
