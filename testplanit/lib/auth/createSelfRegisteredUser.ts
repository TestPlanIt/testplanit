import { randomBytes } from "crypto";
import { hash } from "bcrypt";
import type { DbClient } from "~/lib/zenstack";
import type { Access } from "~/zenstack/models";
import { NotificationService } from "~/lib/services/notificationService";

export type SelfRegistrationSource = "sso" | "magicLink" | "ldap";

export type SelfRegisteredUser = {
  id: string;
  email: string;
  name: string;
  image: string | null;
  emailVerified: Date | null;
};

/**
 * Create the account of a person who registered themselves through a sign-in
 * provider (Google, Apple, Microsoft, Magic Link, an LDAP directory) after the
 * provider proved they control the address.
 *
 * The account gets the instance's default access (or the one the provider
 * sets for its new users) and default role, verified email,
 * `authMethod: "SSO"` and a random password it never uses. System
 * administrators are told, and one audit event names the source.
 */
export async function createSelfRegisteredUser(
  db: Pick<DbClient, "registrationSettings" | "roles" | "user">,
  args: {
    email: string;
    name?: string | null;
    image?: string | null;
    source: SelfRegistrationSource;
    /** The provider's own access for new users, in place of the instance's. */
    access?: Access;
  }
): Promise<SelfRegisteredUser> {
  // Random password for accounts that sign in through a provider only
  const randomPassword = await hash(randomBytes(24).toString("hex"), 10);

  const defaultAccess =
    args.access ??
    ((await db.registrationSettings.findFirst())?.defaultAccess || "USER");

  const defaultRole =
    (await db.roles.findFirst({
      where: { isDefault: true, isDeleted: false },
    })) ??
    (await db.roles.findFirst({
      where: { name: "user", isDeleted: false },
    }));

  if (!defaultRole) {
    throw new Error(
      "No default role found. Please ensure a default role exists."
    );
  }

  const newUser = await db.user.create({
    data: {
      email: args.email,
      name: args.name || args.email.split("@")[0],
      image: args.image,
      emailVerified: new Date(),
      password: randomPassword,
      authMethod: "SSO",
      access: defaultAccess,
      roleId: defaultRole.id,
      userPreferences: {
        create: {
          theme: "Purple",
          itemsPerPage: "P10",
          locale: "en_US",
          dateFormat: "MM_DD_YYYY_DASH",
          timeFormat: "HH_MM_A",
          timezone: "Etc/UTC",
          notificationMode: "USE_GLOBAL",
        },
      },
    },
    include: {
      userPreferences: true,
    },
  });

  try {
    await NotificationService.createUserRegistrationNotification(
      newUser.name,
      newUser.email,
      newUser.id,
      args.source === "magicLink" ? "magicLink" : "sso"
    );
  } catch (error) {
    console.error("Failed to send user registration notifications:", error);
  }

  try {
    const { captureAuditEvent } = await import("~/lib/services/auditLog");
    await captureAuditEvent({
      action: "CREATE",
      entityType: "User",
      entityId: newUser.id,
      entityName: newUser.name,
      userId: newUser.id,
      userEmail: newUser.email,
      userName: newUser.name,
      metadata: { selfRegistration: args.source },
    });
  } catch (error) {
    console.error("Failed to audit user self-registration:", error);
  }

  return {
    id: newUser.id,
    email: newUser.email,
    name: newUser.name,
    image: newUser.image,
    emailVerified: newUser.emailVerified,
  };
}
