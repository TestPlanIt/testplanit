import { hash } from "bcrypt";
import { randomBytes } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import { isEmailServerConfigured } from "~/lib/email/emailConfig";
import { isUniqueConstraintError } from "~/lib/utils/errors";
import { isEmailDomainAllowed } from "~/lib/utils/email-domain-validation";
import { isForceSsoEnabled } from "~/lib/utils/force-sso";
import { NotificationService } from "~/lib/services/notificationService";
import { db } from "~/server/db";
import { withRequestRouting } from "~/lib/db/requestRouting";

/**
 * Dedicated signup API endpoint that bypasses ZenStack access control.
 *
 * ZenStack 2.21+ has a breaking change where access policy evaluation fails
 * for unauthenticated users creating nested records. This endpoint uses
 * Prisma directly to avoid that issue during user registration.
 *
 * Security: This endpoint is intentionally public to allow user registration.
 * Access control is handled by:
 * - Email domain restrictions, checked here as well as on the sign-up page
 * - Access level and role resolved server-side from registration settings
 *   and the default role, never taken from the request
 * - No sensitive data exposure in response
 */

const signupSchema = z.object({
  name: z.string().min(1),
  email: z.email(),
  password: z.string().min(4),
});

async function handlePOST(req: NextRequest) {
  try {
    const body = await req.json();

    // Validate input
    const validatedData = signupSchema.parse(body);

    // Force SSO disables local account creation
    if (await isForceSsoEnabled()) {
      return NextResponse.json(
        {
          errorCode: "auth.signup.registrationDisabled",
          error: "Registration is currently disabled",
        },
        { status: 403 }
      );
    }

    // Hash password
    const hashedPassword = await hash(validatedData.password, 10);

    // Check if user already exists (case-insensitive — an address differing
    // only by case is the same account).
    const existingUser = await db.user.findFirst({
      where: { email: { equals: validatedData.email, mode: "insensitive" } },
    });

    if (existingUser) {
      return NextResponse.json(
        {
          errorCode: "common.errors.userExists",
          error: "User with this email already exists",
        },
        { status: 400 }
      );
    }

    const registrationSettings = await db.registrationSettings.findFirst();

    if (!(registrationSettings?.allowOpenRegistration ?? true)) {
      return NextResponse.json(
        {
          errorCode: "auth.signup.registrationDisabled",
          error: "Registration is currently disabled",
        },
        { status: 403 }
      );
    }

    if (!(await isEmailDomainAllowed(validatedData.email))) {
      return NextResponse.json(
        {
          errorCode: "auth.signup.errors.domainRestricted",
          error: "Registration is restricted to approved email domains",
        },
        { status: 403 }
      );
    }

    // Check if email verification is required
    // Email verification is automatically disabled if no email server is configured
    const requireEmailVerification =
      isEmailServerConfigured() &&
      (registrationSettings?.requireEmailVerification ?? true);

    // Resolve roleId: look up default role by isDefault flag / name
    const defaultRole =
      (await db.roles.findFirst({
        where: { isDefault: true, isDeleted: false },
      })) ??
      (await db.roles.findFirst({
        where: { name: "user", isDeleted: false },
      }));

    if (!defaultRole) {
      return NextResponse.json(
        {
          error: "No default role found. Please ensure a default role exists.",
        },
        { status: 500 }
      );
    }
    const roleId = defaultRole.id;

    // Create user with preferences in a transaction
    const user = await db.$transaction(async (tx) => {
      const newUser = await tx.user.create({
        data: {
          name: validatedData.name,
          email: validatedData.email,
          password: hashedPassword,
          emailVerifToken: requireEmailVerification
            ? randomBytes(32).toString("hex")
            : null,
          emailTokenExpires: requireEmailVerification
            ? new Date(Date.now() + 24 * 60 * 60 * 1000)
            : null,
          emailVerified: requireEmailVerification ? null : new Date(),
          access: registrationSettings?.defaultAccess ?? "NONE",
          roleId,
          isActive: true,
          isDeleted: false,
          authMethod: "INTERNAL",
          userPreferences: {
            create: {
              itemsPerPage: "P10",
              dateFormat: "MM_DD_YYYY_DASH",
              timeFormat: "HH_MM_A",
              theme: "Light",
              locale: "en_US",
            },
          },
        },
        select: {
          id: true,
          name: true,
          email: true,
          access: true,
          emailVerified: true,
          createdAt: true,
        },
      });

      return newUser;
    });

    // Tell the administrators. Sent here, where the account is known to
    // exist, rather than by the browser after the fact.
    try {
      await NotificationService.createUserRegistrationNotification(
        user.name,
        user.email,
        user.id,
        "form"
      );
    } catch (error) {
      console.error("[Signup API] Registration notification failed:", error);
    }

    return NextResponse.json({ data: user }, { status: 201 });
  } catch (error: any) {
    console.error("[Signup API] Error creating user:", error);

    // Handle unique constraint violation
    if (isUniqueConstraintError(error)) {
      return NextResponse.json(
        {
          errorCode: "common.errors.userExists",
          error: "User with this email already exists",
        },
        { status: 400 }
      );
    }

    // Handle validation errors
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: "Invalid input", details: error.issues },
        { status: 400 }
      );
    }

    return NextResponse.json(
      { error: "Failed to create user" },
      { status: 500 }
    );
  }
}

export const POST = withRequestRouting(handlePOST);
