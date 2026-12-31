import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enUS from "~/messages/en-US.json";
import esES from "~/messages/es-ES.json";

const mocks = vi.hoisted(() => ({
  findSettings: vi.fn(),
  sendMail: vi.fn(),
  createTransport: vi.fn(),
}));

vi.mock("~/lib/db", () => ({
  baseDb: { registrationSettings: { findFirst: mocks.findSettings } },
}));

vi.mock("nodemailer", () => ({
  default: { createTransport: mocks.createTransport },
}));

vi.mock("~/lib/appUrl", () => ({
  getAppUrl: () => "https://tp.example.test",
}));

import {
  ownEmailChangeNeedsConfirmation,
  sendEmailChangeConfirmation,
} from "./emailChange";

const MAIL_ENV = {
  EMAIL_SERVER_HOST: "smtp.example.test",
  EMAIL_SERVER_PORT: "587",
  EMAIL_SERVER_USER: "mailer",
  EMAIL_SERVER_PASSWORD: "not-a-real-password",
  EMAIL_FROM: "noreply@example.test",
};

describe("a person's own change of address", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv, ...MAIL_ENV };
    mocks.createTransport.mockReturnValue({ sendMail: mocks.sendMail });
    mocks.sendMail.mockResolvedValue({});
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe("ownEmailChangeNeedsConfirmation", () => {
    it("is on when a mail server is set up and sign-up confirms addresses", async () => {
      mocks.findSettings.mockResolvedValue({ requireEmailVerification: true });

      expect(await ownEmailChangeNeedsConfirmation()).toBe(true);
    });

    it("is on when no registration settings were saved yet", async () => {
      mocks.findSettings.mockResolvedValue(null);

      expect(await ownEmailChangeNeedsConfirmation()).toBe(true);
    });

    it("is off when sign-up does not confirm addresses", async () => {
      mocks.findSettings.mockResolvedValue({ requireEmailVerification: false });

      expect(await ownEmailChangeNeedsConfirmation()).toBe(false);
    });

    it("is off without a mail server, and reads no setting", async () => {
      delete process.env.EMAIL_SERVER_HOST;

      expect(await ownEmailChangeNeedsConfirmation()).toBe(false);
      expect(mocks.findSettings).not.toHaveBeenCalled();
    });
  });

  describe("sendEmailChangeConfirmation", () => {
    const LINK =
      "https://tp.example.test/verify-email?email=new%2Btag%40example.test&token=tok123";

    it("sends the link to the new address", async () => {
      await sendEmailChangeConfirmation("new+tag@example.test", "tok123");

      expect(mocks.sendMail).toHaveBeenCalledTimes(1);
      const mail = mocks.sendMail.mock.calls[0][0];
      expect(mail.to).toBe("new+tag@example.test");
      expect(mail.from).toBe("noreply@example.test");
      expect(mail.subject).toBe(enUS.email.emailChange.subject);
      expect(mail.html).toContain(`href="${LINK}"`);
    });

    it("is laid out like the sign-in mail", async () => {
      await sendEmailChangeConfirmation("new+tag@example.test", "tok123");

      const { emailChange, magicLink } = enUS.email;
      expect(mocks.sendMail.mock.calls[0][0].html).toBe(`
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #333;">${emailChange.heading}</h2>
      <p>${emailChange.intro}</p>
      <a href="${LINK}" style="display: inline-block; background-color: #7c3aed; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; margin: 16px 0;">${emailChange.confirmButton}</a>
      <p style="color: #666; font-size: 14px;">${magicLink.copyPasteIntro}</p>
      <p style="color: #666; font-size: 14px; word-break: break-all;">${LINK}</p>
      <p style="color: #666; font-size: 14px; background-color: #f3f0ff; border-left: 3px solid #7c3aed; padding: 12px 16px; border-radius: 4px; margin: 24px 0;">This link expires in 24 hours.</p>
      <p style="color: #999; font-size: 12px; margin-top: 32px;">${magicLink.disclaimer}</p>
    </div>
  `);
    });

    it("carries a plain text part with the link and its lifetime", async () => {
      await sendEmailChangeConfirmation("new+tag@example.test", "tok123");

      const { text } = mocks.sendMail.mock.calls[0][0];
      expect(text).toContain(LINK);
      expect(text).toContain("This link expires in 24 hours.");
      expect(text).not.toContain("{");
    });

    it("uses the account's language where a translation exists", async () => {
      await sendEmailChangeConfirmation(
        "new+tag@example.test",
        "tok123",
        "es_ES"
      );

      expect(mocks.sendMail.mock.calls[0][0].html).toContain(
        esES.email.magicLink.copyPasteIntro
      );
    });

    it("lets a failure to send reach the caller", async () => {
      mocks.sendMail.mockRejectedValue(new Error("smtp down"));

      await expect(
        sendEmailChangeConfirmation("new@example.test", "tok123")
      ).rejects.toThrow("smtp down");
    });
  });
});
