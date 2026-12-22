import type { DbClient } from "~/lib/zenstack";
import type { Access } from "~/zenstack/models";
import { createSelfRegisteredUser } from "~/lib/auth/createSelfRegisteredUser";
import { isEmailDomainAllowed } from "~/lib/utils/email-domain-validation";
import { isUniqueConstraintError } from "~/lib/utils/errors";

export type LdapRegisteredUser = {
  id: string;
  email: string;
  name: string | null;
};

export type LdapRegistrationOutcome =
  { user: LdapRegisteredUser } | { refused: "domain_not_allowed" };

/**
 * Create the account of a person the directory has just accepted and who has
 * none, for a directory set to create accounts at first sign-in. The address
 * is stored trimmed and lowercased, and must pass the email domain
 * restriction when one is on.
 */
export function registerLdapUser(
  db: Pick<DbClient, "registrationSettings" | "roles" | "user">
) {
  return async (person: {
    email: string;
    name: string | null;
    access: Access;
  }): Promise<LdapRegistrationOutcome> => {
    const email = person.email.trim().toLowerCase();
    if (!(await isEmailDomainAllowed(email))) {
      return { refused: "domain_not_allowed" };
    }
    try {
      const created = await createSelfRegisteredUser(db, {
        email,
        name: person.name,
        source: "ldap",
        access: person.access,
      });
      return {
        user: { id: created.id, email: created.email, name: created.name },
      };
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;
      // Another sign-in created the account a moment ago: use that one.
      const existing = await db.user.findFirst({
        where: { email: { equals: email, mode: "insensitive" } },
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
