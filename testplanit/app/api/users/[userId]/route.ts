import { randomBytes } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import {
  Access,
  DateFormat,
  DetailsDisplayMode,
  ItemsPerPage,
  Locale,
  NotificationMode,
  NotificationType,
  StepLayout,
  Theme,
  TimeFormat,
} from "~/zenstack/models";
import { updateAuditContext } from "~/lib/auditContext";
import { auditedTransaction } from "~/lib/audit/auditedTransaction";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { checkRateLimit } from "~/lib/auth-security";
import { baseDb } from "~/lib/db";
import {
  EMAIL_CHANGE_LINK_HOURS,
  ownEmailChangeNeedsConfirmation,
  sendEmailChangeConfirmation,
} from "~/lib/email/emailChange";
import { storageKeyForSrc } from "~/lib/storageKeys";
import { isAvatarKeyOf } from "~/lib/storageUploads";
import { isEmailDomainAllowed } from "~/lib/utils/email-domain-validation";
import { isUniqueConstraintError } from "~/lib/utils/errors";
import { getServerAuthSession } from "~/server/auth";
import { invalidateSessionUserCache } from "~/lib/session-cache";
import { withRequestRouting } from "~/lib/db/requestRouting";

/**
 * Dedicated user update API endpoint that bypasses ZenStack access control.
 *
 * ZenStack 2.21+ has a breaking change where access policy evaluation fails
 * for nested update operations (e.g., updating User + UserPreferences together).
 * This endpoint uses Prisma directly to avoid that issue.
 *
 * Security: This endpoint requires authentication and enforces:
 * - Users can only update themselves OR
 * - Admin users can update any user
 * - Only admins can set access, roleId, isApi, isActive, isDeleted and
 *   emailVerified
 */

const updateUserSchema = z.object({
  name: z.string().min(1).optional(),
  email: z.email().optional(),
  emailVerified: z.date().or(z.iso.datetime()).optional(),
  isActive: z.boolean().optional(),
  isApi: z.boolean().optional(),
  isDeleted: z.boolean().optional(),
  image: z.string().nullable().optional(),
  access: z.enum(Access).optional(),
  roleId: z.number().int().optional(),
  userPreferences: z
    .object({
      theme: z.enum(Theme).optional(),
      locale: z.enum(Locale).optional(),
      itemsPerPage: z.enum(ItemsPerPage).optional(),
      dateFormat: z.enum(DateFormat).optional(),
      timeFormat: z.enum(TimeFormat).optional(),
      timezone: z.string().optional(),
      notificationMode: z.enum(NotificationMode).optional(),
      mutedNotificationTypes: z.array(z.enum(NotificationType)).optional(),
      detailsDisplayMode: z.enum(DetailsDisplayMode).optional(),
      stepLayout: z.enum(StepLayout).optional(),
    })
    .optional(),
});

const handlePATCH = withAuditContext(
  async (
    req: NextRequest,
    context: { params: Promise<{ userId: string }> }
  ) => {
    try {
      const session = await getServerAuthSession();

      if (!session?.user) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }

      updateAuditContext({ userId: session.user.id });

      const params = await context.params;
      const { userId } = params;

      // Check authorization: user can update themselves OR admin can update anyone
      if (session.user.id !== userId && session.user.access !== "ADMIN") {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }

      const body = await req.json();
      const validatedData = updateUserSchema.parse(body);

      // Only admins can change access level, role, API access or account status
      if (session.user.access !== "ADMIN") {
        const adminOnlyFields = [
          "access",
          "roleId",
          "isApi",
          "isActive",
          "isDeleted",
        ] as const;
        const attempted = adminOnlyFields.filter(
          (f) => validatedData[f] !== undefined
        );
        if (attempted.length > 0) {
          return NextResponse.json(
            { error: `Only admins can update: ${attempted.join(", ")}` },
            { status: 403 }
          );
        }
      }

      // Check if user exists
      const existingUser = await baseDb.user.findUnique({
        where: { id: userId },
        include: { userPreferences: true },
      });

      if (!existingUser) {
        return NextResponse.json({ error: "User not found" }, { status: 404 });
      }

      // SCIM-managed users have IdP-owned identity fields. Reject attempts to
      // mutate them via this endpoint; the SCIM service writes via raw baseDb
      // and bypasses this guard. Schema @deny rules cover the enhanced-client
      // paths; this guard covers this dedicated REST endpoint.
      const isScimManaged = existingUser.scimGivenName !== null;
      if (isScimManaged) {
        const lockedFields = ["name", "email", "isActive"] as const;
        const attempted = lockedFields.filter(
          (f) => (validatedData as Record<string, unknown>)[f] !== undefined
        );
        if (attempted.length > 0) {
          return NextResponse.json(
            {
              error: `Cannot update SCIM-managed fields: ${attempted.join(", ")}. Manage these fields from your identity provider.`,
            },
            { status: 403 }
          );
        }
      }

      // A person changing their own address: sign-in finds an account by its
      // address, so the change follows the rules registration follows.
      const changesOwnEmail =
        validatedData.email !== undefined &&
        validatedData.email !== existingUser.email &&
        session.user.access !== "ADMIN";
      if (changesOwnEmail) {
        const email = validatedData.email as string;
        // An account that signs in through a provider takes its address
        // from the provider.
        if (
          existingUser.authMethod === "SSO" ||
          existingUser.authMethod === "SCIM"
        ) {
          return NextResponse.json(
            { error: "Cannot update the email of an SSO account" },
            { status: 403 }
          );
        }
        if (!(await isEmailDomainAllowed(email))) {
          return NextResponse.json(
            { error: "Email is restricted to approved email domains" },
            { status: 403 }
          );
        }
        // Sign-in matches addresses in any casing; so does this check.
        const taken = await baseDb.user.findFirst({
          where: {
            id: { not: userId },
            email: { equals: email, mode: "insensitive" },
          },
          select: { id: true },
        });
        if (taken) {
          return NextResponse.json(
            { error: "Email already exists" },
            { status: 400 }
          );
        }
      }
      // The old address stays in force until the new one is confirmed.
      const confirmsOwnEmail =
        changesOwnEmail && (await ownEmailChangeNeedsConfirmation());
      if (confirmsOwnEmail) {
        const limit = { windowMs: 15 * 60 * 1000, maxAttempts: 5 };
        const recipient = (validatedData.email as string).toLowerCase();
        if (
          !(await checkRateLimit(`email-change:${userId}`, limit)) ||
          !(await checkRateLimit(`email-change-to:${recipient}`, limit))
        ) {
          return NextResponse.json(
            { error: "Too many email change requests. Try again later." },
            { status: 429 }
          );
        }
      }

      // Build the update operations
      const userUpdate: any = {};
      if (validatedData.name !== undefined) {
        userUpdate.name = validatedData.name;
      }
      let confirmation: { email: string; token: string } | null = null;
      if (validatedData.email !== undefined) {
        if (confirmsOwnEmail) {
          confirmation = {
            email: validatedData.email,
            token: randomBytes(32).toString("hex"),
          };
          userUpdate.pendingEmail = confirmation.email;
          userUpdate.pendingEmailToken = confirmation.token;
          userUpdate.pendingEmailExpires = new Date(
            Date.now() + EMAIL_CHANGE_LINK_HOURS * 60 * 60 * 1000
          );
        } else {
          userUpdate.email = validatedData.email;
          if (
            existingUser.pendingEmail &&
            validatedData.email !== existingUser.email
          ) {
            userUpdate.pendingEmail = null;
            userUpdate.pendingEmailToken = null;
            userUpdate.pendingEmailExpires = null;
          }
        }
      }
      // Only admins can update emailVerified - regular users must use the email verification flow
      if (validatedData.emailVerified !== undefined) {
        if (session.user.access !== "ADMIN") {
          return NextResponse.json(
            { error: "Only admins can update email verification status" },
            { status: 403 }
          );
        }
        userUpdate.emailVerified =
          validatedData.emailVerified instanceof Date
            ? validatedData.emailVerified
            : new Date(validatedData.emailVerified);
      }
      if (validatedData.isActive !== undefined) {
        userUpdate.isActive = validatedData.isActive;
      }
      if (validatedData.isApi !== undefined) {
        userUpdate.isApi = validatedData.isApi;
      }
      if (validatedData.isDeleted !== undefined) {
        userUpdate.isDeleted = validatedData.isDeleted;
      }
      if (validatedData.image !== undefined) {
        // A stored file used as an avatar has to be an avatar of this account.
        const imageKey =
          validatedData.image && session.user.access !== "ADMIN"
            ? storageKeyForSrc(validatedData.image)
            : null;
        if (imageKey !== null && !isAvatarKeyOf(userId, imageKey)) {
          return NextResponse.json(
            { error: "The image is not an avatar of this account" },
            { status: 403 }
          );
        }
        userUpdate.image = validatedData.image;
      }
      if (validatedData.access !== undefined) {
        userUpdate.access = validatedData.access;
      }
      if (validatedData.roleId !== undefined) {
        userUpdate.roleId = validatedData.roleId;
      }

      // Update user and preferences in a transaction
      const updatedUser = await auditedTransaction(async (tx) => {
        // Update user basic fields if any
        if (Object.keys(userUpdate).length > 0) {
          await tx.user.update({
            where: { id: userId },
            data: userUpdate,
          });
        }

        // Update preferences if provided
        if (validatedData.userPreferences) {
          // Filter out undefined values to avoid Prisma type errors
          const prefsData = Object.fromEntries(
            Object.entries(validatedData.userPreferences).filter(
              ([_, value]) => value !== undefined
            )
          );

          if (existingUser.userPreferences) {
            // Update existing preferences
            await tx.userPreferences.update({
              where: { userId: userId },
              data: prefsData as any,
            });
          } else {
            // Create preferences if they don't exist
            await tx.userPreferences.create({
              data: {
                userId: userId,
                ...validatedData.userPreferences,
                // Set defaults for required fields not in the update
                theme: validatedData.userPreferences.theme || "Light",
                locale: validatedData.userPreferences.locale || "en_US",
                itemsPerPage:
                  validatedData.userPreferences.itemsPerPage || "P10",
                dateFormat:
                  validatedData.userPreferences.dateFormat || "MM_DD_YYYY_DASH",
                timeFormat:
                  validatedData.userPreferences.timeFormat || "HH_MM_A",
                timezone: validatedData.userPreferences.timezone || "Etc/UTC",
              },
            });
          }
        }

        // Fetch the updated user. Read userPreferences DIRECTLY rather than via
        // a nested `include`: v3 does not translate the ItemsPerPage @map on
        // nested relation includes, so a nested read returns the raw DB value
        // ("25") instead of the enum member ("P25"). A direct read maps it.
        const refreshedUser = await tx.user.findUnique({
          where: { id: userId },
        });
        const refreshedPrefs = await tx.userPreferences.findUnique({
          where: { userId },
        });
        return refreshedUser
          ? { ...refreshedUser, userPreferences: refreshedPrefs }
          : null;
      });

      // Invalidate session cache so header/menu reflect changes immediately
      await invalidateSessionUserCache(userId);

      if (confirmation) {
        try {
          await sendEmailChangeConfirmation(
            confirmation.email,
            confirmation.token,
            updatedUser?.userPreferences?.locale
          );
        } catch (error) {
          console.error(
            "[User Update API] Email change confirmation not sent:",
            error
          );
          await baseDb.user
            .update({
              where: { id: userId, pendingEmailToken: confirmation.token },
              data: {
                pendingEmail: null,
                pendingEmailToken: null,
                pendingEmailExpires: null,
              },
            })
            .catch(() => undefined);
          return NextResponse.json(
            { error: "Failed to send the confirmation email" },
            { status: 502 }
          );
        }
      }

      return NextResponse.json({ data: updatedUser }, { status: 200 });
    } catch (error: any) {
      console.error("[User Update API] Error updating user:", error);

      // Handle unique constraint violation
      if (isUniqueConstraintError(error)) {
        return NextResponse.json(
          { error: "Email already exists" },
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
        { error: "Failed to update user" },
        { status: 500 }
      );
    }
  }
);

export const PATCH = withRequestRouting(handlePATCH);
