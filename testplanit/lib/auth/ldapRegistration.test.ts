// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { isEmailDomainAllowed } = vi.hoisted(() => ({
  isEmailDomainAllowed: vi.fn(async (..._args: any[]) => true),
}));
vi.mock("~/lib/utils/email-domain-validation", () => ({
  isEmailDomainAllowed,
}));

const { createSelfRegisteredUser } = vi.hoisted(() => ({
  createSelfRegisteredUser: vi.fn(async (_db: any, args: any) => ({
    id: "user-new",
    email: args.email,
    name: args.name,
    image: null,
    emailVerified: new Date(),
  })),
}));
vi.mock("~/lib/auth/createSelfRegisteredUser", () => ({
  createSelfRegisteredUser,
}));

import { registerLdapUser } from "./ldapRegistration";

const uniqueViolation = () =>
  new Error('duplicate key value violates unique constraint "User_email_key"');
const makeDb = (existing: any = null) =>
  ({ user: { findFirst: vi.fn(async () => existing) } }) as any;
const person = {
  email: " Alice@Example.com ",
  name: "Alice Example",
  access: "NONE" as const,
};

beforeEach(() => {
  vi.clearAllMocks();
  isEmailDomainAllowed.mockResolvedValue(true);
});

describe("registerLdapUser", () => {
  it("creates the account with the directory's access and a normalized address", async () => {
    const db = makeDb();
    expect(await registerLdapUser(db)(person)).toEqual({
      user: {
        id: "user-new",
        email: "alice@example.com",
        name: "Alice Example",
      },
    });
    expect(createSelfRegisteredUser).toHaveBeenCalledWith(db, {
      email: "alice@example.com",
      name: "Alice Example",
      source: "ldap",
      access: "NONE",
    });
  });

  it("refuses an address outside the allowed email domains", async () => {
    isEmailDomainAllowed.mockResolvedValue(false);
    expect(await registerLdapUser(makeDb())(person)).toEqual({
      refused: "domain_not_allowed",
    });
    expect(isEmailDomainAllowed).toHaveBeenCalledWith("alice@example.com");
    expect(createSelfRegisteredUser).not.toHaveBeenCalled();
  });

  it("uses the account another sign-in created a moment ago", async () => {
    createSelfRegisteredUser.mockRejectedValueOnce(uniqueViolation());
    const existing = {
      id: "user-1",
      email: "alice@example.com",
      name: "Alice",
      isActive: true,
      isDeleted: false,
    };
    expect(await registerLdapUser(makeDb(existing))(person)).toEqual({
      user: { id: "user-1", email: "alice@example.com", name: "Alice" },
    });
  });

  it("does not sign in through a deactivated account found that way", async () => {
    createSelfRegisteredUser.mockRejectedValueOnce(uniqueViolation());
    await expect(
      registerLdapUser(
        makeDb({ id: "user-1", email: "a", name: "A", isActive: false })
      )(person)
    ).rejects.toThrow("duplicate key");
  });

  it("passes other failures on", async () => {
    createSelfRegisteredUser.mockRejectedValueOnce(
      new Error("no default role")
    );
    await expect(registerLdapUser(makeDb())(person)).rejects.toThrow(
      "no default role"
    );
  });
});
