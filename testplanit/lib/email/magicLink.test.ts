// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import enUS from "~/messages/en-US.json";

const { sendMail } = vi.hoisted(() => ({
  sendMail: vi.fn(async (..._args: any[]) => ({})),
}));
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail }) },
}));

import { sendMagicLinkEmail, sendPasswordlessEmail } from "./magicLink";

const args = {
  to: "someone@example.com",
  url: "https://app.example.com/api/auth/passwordless/callback?pid=pa_1",
  code: "ABCD2345",
  locale: "en_US",
};

beforeEach(() => {
  sendMail.mockClear();
});

describe("sendPasswordlessEmail", () => {
  it("closes an existing account's email with the usual disclaimer", async () => {
    await sendPasswordlessEmail(args);

    const mail = sendMail.mock.calls[0][0];
    expect(mail.html).toContain(enUS.email.magicLink.disclaimer);
    expect(mail.html).not.toContain(enUS.email.passwordless.newAddressNotice);
    expect(mail.text).not.toContain("no account has been created");
    expect(mail.html).toContain("ABCD-2345");
  });

  it("tells a new address that no account has been created yet", async () => {
    await sendPasswordlessEmail({ ...args, variant: "newAddress" });

    const mail = sendMail.mock.calls[0][0];
    expect(mail.subject).toBe(enUS.email.magicLink.subject);
    expect(mail.html).toContain(enUS.email.passwordless.newAddressNotice);
    expect(mail.html).not.toContain(enUS.email.magicLink.disclaimer);
    expect(mail.text).toContain("no account has been created");
    expect(mail.text).toContain(args.url);
    expect(mail.text).toContain("ABCD-2345");
    expect(mail.html).not.toMatch(/<img/i);
  });

  it("reads a page locale written with a hyphen", async () => {
    await sendPasswordlessEmail({
      ...args,
      locale: "en-US",
      variant: "newAddress",
    });

    expect(sendMail.mock.calls[0][0].html).toContain(
      enUS.email.passwordless.newAddressNotice
    );
  });
});

describe("the markup of the sign-in mails", () => {
  const { magicLink, passwordless } = enUS.email;

  it("is unchanged for the single-use link", async () => {
    await sendMagicLinkEmail({ to: args.to, url: args.url, locale: "en_US" });

    expect(sendMail.mock.calls[0][0].html).toBe(`
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #333;">${magicLink.heading}</h2>
      <p>${magicLink.intro}</p>
      <a href="${args.url}" style="display: inline-block; background-color: #7c3aed; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; margin: 16px 0;">${magicLink.signInButton}</a>
      <p style="color: #666; font-size: 14px;">${magicLink.copyPasteIntro}</p>
      <p style="color: #666; font-size: 14px; word-break: break-all;">${args.url}</p>
      <p style="color: #666; font-size: 14px; background-color: #f3f0ff; border-left: 3px solid #7c3aed; padding: 12px 16px; border-radius: 4px; margin: 24px 0;">${magicLink.singleUseNotice}</p>
      <p style="color: #999; font-size: 12px; margin-top: 32px;">${magicLink.disclaimer}</p>
    </div>
  `);
  });

  it("is unchanged for the link with a code", async () => {
    await sendPasswordlessEmail(args);

    expect(sendMail.mock.calls[0][0].html).toBe(`
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #333;">${magicLink.heading}</h2>
      <p>${magicLink.intro}</p>
      <a href="${args.url}" style="display: inline-block; background-color: #7c3aed; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; margin: 16px 0;">${magicLink.signInButton}</a>
      <p style="color: #666; font-size: 14px;">${passwordless.codeIntro}</p>
      <p style="font-size: 28px; font-weight: bold; letter-spacing: 4px; font-family: monospace; color: #333; background-color: #f3f0ff; padding: 12px 16px; border-radius: 6px; display: inline-block;">ABCD-2345</p>
      <p style="color: #666; font-size: 14px;">${magicLink.copyPasteIntro}</p>
      <p style="color: #666; font-size: 14px; word-break: break-all;">${args.url}</p>
      <p style="color: #666; font-size: 14px; background-color: #f3f0ff; border-left: 3px solid #7c3aed; padding: 12px 16px; border-radius: 4px; margin: 24px 0;">${passwordless.deviceNotice}</p>
      <p style="color: #999; font-size: 12px; margin-top: 32px;">${magicLink.disclaimer}</p>
    </div>
  `);
  });
});
