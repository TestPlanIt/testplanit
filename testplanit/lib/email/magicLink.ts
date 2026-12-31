import nodemailer from "nodemailer";

import {
  getServerTranslation,
  getServerTranslations,
} from "../server-translations";
import { renderActionEmail } from "./actionEmail";

interface SendMagicLinkEmailArgs {
  /** Recipient email address. */
  to: string;
  /** Pre-built sign-in URL with the verification token. */
  url: string;
  /** Recipient's locale (`en_US` / `es_ES` / `fr_FR`). Falls back to en_US. */
  locale?: string | null;
  /** Override the From: address. Defaults to `process.env.EMAIL_FROM`. */
  from?: string;
}

/**
 * Send a localized magic-link sign-in email.
 *
 * Both NextAuth's email provider hook (server/auth.ts) and the
 * trial-admin provisioning route (app/api/auth/send-magic-link/route.ts)
 * call this helper so the rendered email subject/body is consistent and
 * stays in lock-step with the recipient's locale.
 *
 * Errors from the SMTP transport are intentionally NOT propagated —
 * surfacing them to the caller would let an attacker probe whether a
 * user exists by triggering different code paths. The caller is
 * expected to look up the user before invoking this helper.
 */
export async function sendMagicLinkEmail(
  args: SendMagicLinkEmailArgs
): Promise<void> {
  const userLocale = args.locale || "en_US";

  // Pull every key in one batched call to avoid N round-trips through
  // the JSON loader. `getServerTranslations` falls back to en-US per
  // key when the requested locale has no entry.
  const t = await getServerTranslations(userLocale, [
    "email.magicLink.subject",
    "email.magicLink.heading",
    "email.magicLink.intro",
    "email.magicLink.signInButton",
    "email.magicLink.copyPasteIntro",
    "email.magicLink.singleUseNotice",
    "email.magicLink.disclaimer",
    "email.magicLink.textBody",
  ]);

  const text = await getServerTranslation(
    userLocale,
    "email.magicLink.textBody",
    { url: args.url }
  );

  const transport = nodemailer.createTransport({
    host: process.env.EMAIL_SERVER_HOST,
    port: Number(process.env.EMAIL_SERVER_PORT),
    auth: {
      user: process.env.EMAIL_SERVER_USER,
      pass: process.env.EMAIL_SERVER_PASSWORD,
    },
  });

  const html = renderActionEmail({
    heading: t["email.magicLink.heading"],
    intro: t["email.magicLink.intro"],
    buttonLabel: t["email.magicLink.signInButton"],
    url: args.url,
    copyPasteIntro: t["email.magicLink.copyPasteIntro"],
    notice: t["email.magicLink.singleUseNotice"],
    closingLine: t["email.magicLink.disclaimer"],
  });

  await transport.sendMail({
    to: args.to,
    from: args.from ?? process.env.EMAIL_FROM,
    subject: t["email.magicLink.subject"],
    text,
    html,
  });
}

interface SendPasswordlessEmailArgs {
  /** Recipient email address. */
  to: string;
  /** Device-bound callback URL (link token + relay code embedded). */
  url: string;
  /** Human-relay code, shown as text for cross-device completion. */
  code: string;
  /** Recipient's locale. Falls back to en_US. */
  locale?: string | null;
  /** Override the From: address. Defaults to `process.env.EMAIL_FROM`. */
  from?: string;
  /**
   * `newAddress` for an address with no account (Magic Link
   * self-registration): the closing line says no account has been created.
   */
  variant?: "account" | "newAddress";
}

/**
 * Send the device-bound passwordless sign-in email (PASSWORDLESS_DEVICE_BOUND
 * flow): sign-in button plus the relay code for cross-device completion.
 *
 * Unlike the legacy magic-link email there is no "single use" warning — the
 * link is inert without the requesting browser's verifier cookie and is not
 * consumed by being opened, so scanner prefetch or a second open is harmless.
 *
 * Same error posture as sendMagicLinkEmail: the caller checks account
 * existence first and must not let transport errors alter its response.
 */
export async function sendPasswordlessEmail(
  args: SendPasswordlessEmailArgs
): Promise<void> {
  const userLocale = args.locale || "en_US";

  const t = await getServerTranslations(userLocale, [
    "email.magicLink.subject",
    "email.magicLink.heading",
    "email.magicLink.intro",
    "email.magicLink.signInButton",
    "email.magicLink.copyPasteIntro",
    "email.magicLink.disclaimer",
    "email.passwordless.codeIntro",
    "email.passwordless.deviceNotice",
    "email.passwordless.newAddressNotice",
  ]);
  const newAddress = args.variant === "newAddress";
  const closingLine = newAddress
    ? t["email.passwordless.newAddressNotice"]
    : t["email.magicLink.disclaimer"];

  const displayCode =
    args.code.length === 8
      ? `${args.code.slice(0, 4)}-${args.code.slice(4)}`
      : args.code;

  const text = await getServerTranslation(
    userLocale,
    newAddress
      ? "email.passwordless.newAddressTextBody"
      : "email.passwordless.textBody",
    { url: args.url, code: displayCode }
  );

  const transport = nodemailer.createTransport({
    host: process.env.EMAIL_SERVER_HOST,
    port: Number(process.env.EMAIL_SERVER_PORT),
    auth: {
      user: process.env.EMAIL_SERVER_USER,
      pass: process.env.EMAIL_SERVER_PASSWORD,
    },
  });

  const html = renderActionEmail({
    heading: t["email.magicLink.heading"],
    intro: t["email.magicLink.intro"],
    buttonLabel: t["email.magicLink.signInButton"],
    url: args.url,
    code: { intro: t["email.passwordless.codeIntro"], value: displayCode },
    copyPasteIntro: t["email.magicLink.copyPasteIntro"],
    notice: t["email.passwordless.deviceNotice"],
    closingLine,
  });

  await transport.sendMail({
    to: args.to,
    from: args.from ?? process.env.EMAIL_FROM,
    subject: t["email.magicLink.subject"],
    text,
    html,
  });
}
