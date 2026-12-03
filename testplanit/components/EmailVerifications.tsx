"use server";

import { randomBytes } from "crypto";
import nodemailer, { type Transporter } from "nodemailer";
import { db } from "~/server/db";
import { getAppUrl } from "~/lib/appUrl";
import { checkRateLimit } from "~/lib/auth-security";

const generateEmailVerificationToken = () => randomBytes(32).toString("hex");

const sendVerificationEmail = async (email: string, token: string) => {
  const transporter: Transporter = nodemailer.createTransport({
    host: process.env.EMAIL_SERVER_HOST,
    port: Number(process.env.EMAIL_SERVER_PORT) || 0,
    auth: {
      user: process.env.EMAIL_SERVER_USER,
      pass: process.env.EMAIL_SERVER_PASSWORD,
    },
  });

  const emailData = {
    from: `"TestPlanIt" <${process.env.EMAIL_FROM}>`,
    to: email,
    subject: "TestPlanIt Email Verification",
    html: `
      <div>Click the link below to verify your email:</div>
      <a href="${getAppUrl()}/verify-email?email=${encodeURIComponent(email)}&token=${token}">Verify Email</a>
      <div>This link will expire in 24 hours.</div>
    `,
  };

  try {
    await transporter.sendMail(emailData);
  } catch (error) {
    console.error("Failed to send email:", error);
    throw error;
  }
};

/**
 * Sends a fresh verification link to an address that still needs one. Anyone
 * can call it (the sign-up and verify-email pages run before sign-in), so it
 * answers true whether or not such an account exists, and each address gets a
 * few sends per window.
 */
export const resendVerificationEmail = async (email: unknown) => {
  if (typeof email !== "string" || email.length === 0) return true;

  const allowed = await checkRateLimit(
    `verify-email:resend:${email.toLowerCase()}`,
    { windowMs: 15 * 60 * 1000, maxAttempts: 5 }
  );
  if (!allowed) return true;

  const emailVerificationToken = generateEmailVerificationToken();

  try {
    await db.user.findFirstOrThrow({
      where: {
        email: email,
        emailVerified: null,
      },
    });
    await db.user.update({
      where: { email },
      data: {
        emailVerifToken: emailVerificationToken,
        emailTokenExpires: new Date(Date.now() + 1000 * 60 * 60 * 24), // 24 hours
      },
    });

    await sendVerificationEmail(email, emailVerificationToken);
  } catch {
    // No such unverified account, or the mail could not be sent: the answer
    // is the same either way.
  }
  return true;
};
