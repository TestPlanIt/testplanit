import nodemailer from "nodemailer";
import { getAppUrl } from "~/lib/appUrl";
import { baseDb } from "~/lib/db";
import { renderActionEmail } from "~/lib/email/actionEmail";
import { isEmailServerConfigured } from "~/lib/email/emailConfig";
import {
  getServerTranslation,
  getServerTranslations,
} from "~/lib/server-translations";

export const EMAIL_CHANGE_LINK_HOURS = 24;

/** Whether a person's own change of address waits for confirmation: wherever sign-up confirms addresses. */
export async function ownEmailChangeNeedsConfirmation(): Promise<boolean> {
  if (!isEmailServerConfigured()) return false;
  const settings = await baseDb.registrationSettings.findFirst({
    select: { requireEmailVerification: true },
  });
  return settings?.requireEmailVerification ?? true;
}

/** Sends the link that confirms `to` as the new address of an account, in the account's language. */
export async function sendEmailChangeConfirmation(
  to: string,
  token: string,
  locale?: string | null
): Promise<void> {
  const userLocale = locale || "en_US";
  const url = `${getAppUrl()}/verify-email?email=${encodeURIComponent(to)}&token=${token}`;
  const values = { url, hours: EMAIL_CHANGE_LINK_HOURS };

  const t = await getServerTranslations(userLocale, [
    "email.emailChange.subject",
    "email.emailChange.heading",
    "email.emailChange.intro",
    "email.emailChange.confirmButton",
    "email.magicLink.copyPasteIntro",
    "email.magicLink.disclaimer",
  ]);
  const notice = await getServerTranslation(
    userLocale,
    "email.emailChange.expiryNotice",
    values
  );
  const text = await getServerTranslation(
    userLocale,
    "email.emailChange.textBody",
    values
  );

  const transporter = nodemailer.createTransport({
    host: process.env.EMAIL_SERVER_HOST,
    port: Number(process.env.EMAIL_SERVER_PORT) || 0,
    auth: {
      user: process.env.EMAIL_SERVER_USER,
      pass: process.env.EMAIL_SERVER_PASSWORD,
    },
  });

  await transporter.sendMail({
    from: process.env.EMAIL_FROM,
    to,
    subject: t["email.emailChange.subject"],
    text,
    html: renderActionEmail({
      heading: t["email.emailChange.heading"],
      intro: t["email.emailChange.intro"],
      buttonLabel: t["email.emailChange.confirmButton"],
      url,
      copyPasteIntro: t["email.magicLink.copyPasteIntro"],
      notice,
      closingLine: t["email.magicLink.disclaimer"],
    }),
  });
}
