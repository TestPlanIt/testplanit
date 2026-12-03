// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/valkey", () => ({ default: null }));

const { findFirstOrThrow, update, sendMail } = vi.hoisted(() => ({
  findFirstOrThrow: vi.fn(),
  update: vi.fn(),
  sendMail: vi.fn(),
}));

vi.mock("~/server/db", () => ({
  db: { user: { findFirstOrThrow, update } },
}));

vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail }) },
}));

vi.mock("~/lib/appUrl", () => ({
  getAppUrl: () => "https://app.example.com",
}));

import { _resetRateLimitForTesting } from "~/lib/auth-security";
import { resendVerificationEmail } from "./EmailVerifications";

describe("resendVerificationEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetRateLimitForTesting();
    findFirstOrThrow.mockResolvedValue({ id: "user-1" });
    update.mockResolvedValue({});
    sendMail.mockResolvedValue({});
  });

  it("sends a link to an unverified account", async () => {
    expect(await resendVerificationEmail("new@example.com")).toBe(true);

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: "new@example.com" } })
    );
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ to: "new@example.com" })
    );
  });

  it("answers the same when there is no such unverified account", async () => {
    findFirstOrThrow.mockRejectedValue(new Error("No User found"));

    expect(await resendVerificationEmail("nobody@example.com")).toBe(true);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("answers the same when the mail cannot be sent", async () => {
    sendMail.mockRejectedValue(new Error("SMTP down"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await resendVerificationEmail("new@example.com")).toBe(true);
  });

  it("stops sending to one address after five requests in the window", async () => {
    for (let i = 0; i < 5; i++) {
      await resendVerificationEmail("new@example.com");
    }
    expect(sendMail).toHaveBeenCalledTimes(5);

    expect(await resendVerificationEmail("NEW@example.com")).toBe(true);
    expect(sendMail).toHaveBeenCalledTimes(5);

    await resendVerificationEmail("other@example.com");
    expect(sendMail).toHaveBeenCalledTimes(6);
  });

  it("ignores an address that is not a string", async () => {
    expect(
      await resendVerificationEmail({ contains: "@" } as unknown as string)
    ).toBe(true);
    expect(findFirstOrThrow).not.toHaveBeenCalled();
  });
});
