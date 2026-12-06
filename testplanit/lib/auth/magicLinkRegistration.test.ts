// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { isMagicLinkRegistrationEnabled } = vi.hoisted(() => ({
  isMagicLinkRegistrationEnabled: vi.fn(async (..._args: any[]) => true),
}));
vi.mock("~/lib/passwordless", () => ({ isMagicLinkRegistrationEnabled }));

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
    name: "new",
    image: null,
    emailVerified: new Date(),
  })),
}));
vi.mock("~/lib/auth/createSelfRegisteredUser", () => ({
  createSelfRegisteredUser,
}));

import { registerMagicLinkUser } from "./magicLinkRegistration";

const uniqueViolation = () =>
  new Error('duplicate key value violates unique constraint "User_email_key"');

function makeDb(existing: any = null) {
  return {
    user: { findFirst: vi.fn(async () => existing) },
  } as any;
}

beforeEach(() => {
  isMagicLinkRegistrationEnabled.mockResolvedValue(true);
  isEmailDomainAllowed.mockResolvedValue(true);
  createSelfRegisteredUser.mockClear();
});

describe("registerMagicLinkUser", () => {
  it("creates the account with the trimmed, lowercased address", async () => {
    const outcome = await registerMagicLinkUser(makeDb())(" New@Example.COM ");

    expect(createSelfRegisteredUser).toHaveBeenCalledWith(expect.anything(), {
      email: "new@example.com",
      source: "magicLink",
    });
    expect(outcome).toEqual({
      user: { id: "user-new", email: "new@example.com", name: "new" },
    });
  });

  it("refuses when the setting was turned off after the request", async () => {
    isMagicLinkRegistrationEnabled.mockResolvedValue(false);

    expect(await registerMagicLinkUser(makeDb())("a@example.com")).toEqual({
      refused: "registration_disabled",
    });
    expect(createSelfRegisteredUser).not.toHaveBeenCalled();
  });

  it("refuses an address outside the allowed domains", async () => {
    isEmailDomainAllowed.mockResolvedValue(false);

    expect(await registerMagicLinkUser(makeDb())("a@other.test")).toEqual({
      refused: "domain_not_allowed",
    });
    expect(isEmailDomainAllowed).toHaveBeenCalledWith("a@other.test");
    expect(createSelfRegisteredUser).not.toHaveBeenCalled();
  });

  it("uses the account another sign-in created a moment earlier", async () => {
    createSelfRegisteredUser.mockRejectedValueOnce(uniqueViolation());
    const db = makeDb({
      id: "user-race",
      email: "a@example.com",
      name: "a",
      isActive: true,
      isDeleted: false,
    });

    expect(await registerMagicLinkUser(db)("a@example.com")).toEqual({
      user: { id: "user-race", email: "a@example.com", name: "a" },
    });
  });

  it("does not hand over an inactive or deleted account after a race", async () => {
    for (const account of [
      { isActive: false, isDeleted: false },
      { isActive: true, isDeleted: true },
      null,
    ]) {
      createSelfRegisteredUser.mockRejectedValueOnce(uniqueViolation());
      const db = makeDb(
        account && { id: "u", email: "a@example.com", name: "a", ...account }
      );
      await expect(registerMagicLinkUser(db)("a@example.com")).rejects.toThrow(
        "duplicate key"
      );
    }
  });

  it("passes other errors through", async () => {
    createSelfRegisteredUser.mockRejectedValueOnce(new Error("db down"));

    await expect(
      registerMagicLinkUser(makeDb())("a@example.com")
    ).rejects.toThrow("db down");
  });
});
