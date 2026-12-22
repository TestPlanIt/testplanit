// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import enUS from "~/messages/en-US.json";

const { sendMail } = vi.hoisted(() => ({
  sendMail: vi.fn(async (..._args: any[]) => ({})),
}));
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail }) },
}));

import { sendPasswordlessEmail } from "./magicLink";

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
