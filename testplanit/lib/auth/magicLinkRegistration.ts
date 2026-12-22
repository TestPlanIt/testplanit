import type { DbClient } from "~/lib/zenstack";
import { createSelfRegisteredUser } from "~/lib/auth/createSelfRegisteredUser";
import { isMagicLinkRegistrationEnabled } from "~/lib/passwordless";
import { isEmailDomainAllowed } from "~/lib/utils/email-domain-validation";
import { isUniqueConstraintError } from "~/lib/utils/errors";

export type RegisteredUser = { id: string; email: string; name: string | null };

export type RegistrationOutcome =
  | { user: RegisteredUser }
  | { refused: "registration_disabled" | "domain_not_allowed" };

/**
 * Create the account for an address that just completed a Magic Link sign-in
 * and has none. Reads the setting again, so turning it off between the request
 * and the click refuses. The address is stored trimmed and lowercased.
 */
export function registerMagicLinkUser(
  db: Pick<DbClient, "ssoProvider" | "registrationSettings" | "roles" | "user">
) {
  return async (email: string): Promise<RegistrationOutcome> => {
    if (!(await isMagicLinkRegistrationEnabled(db))) {
      return { refused: "registration_disabled" };
    }
    const normalized = email.trim().toLowerCase();
    if (!(await isEmailDomainAllowed(normalized))) {
      return { refused: "domain_not_allowed" };
    }

    try {
      const created = await createSelfRegisteredUser(db, {
        email: normalized,
        source: "magicLink",
      });
      return {
        user: { id: created.id, email: created.email, name: created.name },
      };
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;
      // Another sign-in created the account a moment ago: use that one.
      const existing = await db.user.findFirst({
        where: { email: { equals: normalized, mode: "insensitive" } },
        select: {
          id: true,
          email: true,
          name: true,
          isActive: true,
          isDeleted: true,
        },
      });
      if (!existing || !existing.isActive || existing.isDeleted) throw error;
      return {
        user: { id: existing.id, email: existing.email, name: existing.name },
      };
    }
  };
}
