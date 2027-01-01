import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  update: vi.fn(),
  getServerAuthSession: vi.fn(),
  invalidateSessionUserCache: vi.fn(),
}));

vi.mock("~/lib/db", () => ({
  baseDb: {
    user: {
      findFirst: mocks.findFirst,
      update: mocks.update,
    },
  },
}));

vi.mock("~/server/auth", () => ({
  getServerAuthSession: mocks.getServerAuthSession,
}));

vi.mock("~/lib/session-cache", () => ({
  invalidateSessionUserCache: mocks.invalidateSessionUserCache,
}));

import { verifyEmail } from "./verifyEmail";

describe("verifyEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findFirst.mockReset();
    mocks.findFirst.mockResolvedValue(null);
    mocks.update.mockResolvedValue({ id: "u1" });
    mocks.getServerAuthSession.mockResolvedValue(null);
  });

  // No change of address is waiting: the second lookup is the first link of a
  // new account.
  function aNewAccountMatches(id = "u1") {
    mocks.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id })
      .mockResolvedValue(null);
  }

  it.each([
    ["a filter object as the token", "a@b.test", { not: "" }],
    ["a filter object as the email", { contains: "@" }, "tok"],
    ["an empty token", "a@b.test", ""],
    ["a missing email", undefined, "tok"],
  ])("refuses %s without querying", async (_label, email, token) => {
    const result = await verifyEmail(email, token);
    expect(result).toBeInstanceOf(Error);
    expect(mocks.findFirst).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("verifies with the matching token and returns only the id", async () => {
    aNewAccountMatches();

    const result = await verifyEmail("A@B.test", "tok-123");

    expect(mocks.findFirst).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({
          email: { equals: "A@B.test", mode: "insensitive" },
          emailVerifToken: "tok-123",
        }),
        select: { id: true },
      })
    );
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "u1", emailVerifToken: "tok-123" },
        data: { emailVerified: expect.any(Date), emailVerifToken: null },
        select: { id: true },
      })
    );
    expect(result).toEqual({ id: "u1" });
  });

  it("answers with an error text when no account matches", async () => {
    const result = await verifyEmail("a@b.test", "tok-123");

    expect(typeof result).toBe("string");
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("answers with an error text when the lookup fails", async () => {
    mocks.findFirst.mockRejectedValue(new Error("connection lost"));

    const result = await verifyEmail("a@b.test", "tok-123");

    expect(typeof result).toBe("string");
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("confirms a new account's first link before it looks at the signed-in account", async () => {
    // An older row can hold the signed-in account's address in another casing.
    aNewAccountMatches("fresh");
    mocks.getServerAuthSession.mockResolvedValue({ user: { id: "u1" } });

    const result = await verifyEmail("bob@x.test", "tok-123");

    expect(result).toEqual({ id: "fresh" });
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "fresh", emailVerifToken: "tok-123" },
      })
    );
    expect(mocks.findFirst).toHaveBeenCalledTimes(2);
    expect(mocks.getServerAuthSession).not.toHaveBeenCalled();
  });

  describe("a change of address", () => {
    beforeEach(() => {
      // The first lookup finds the account that asked for the change, the
      // second finds no other account with the new address.
      mocks.findFirst
        .mockResolvedValueOnce({
          id: "u1",
          pendingEmail: "new@b.test",
          authMethod: "INTERNAL",
          scimGivenName: null,
        })
        .mockResolvedValue(null);
      mocks.getServerAuthSession.mockResolvedValue({ user: { id: "u1" } });
    });

    it("looks the change up by the new address and an unexpired token", async () => {
      await verifyEmail("NEW@b.test", "tok-123");

      expect(mocks.findFirst).toHaveBeenNthCalledWith(1, {
        where: {
          pendingEmail: { equals: "NEW@b.test", mode: "insensitive" },
          pendingEmailToken: "tok-123",
          pendingEmailExpires: { gte: expect.any(Date) },
          isDeleted: false,
        },
        select: {
          id: true,
          pendingEmail: true,
          authMethod: true,
          scimGivenName: true,
        },
      });
    });

    it.each([
      ["signs in through a provider only", { authMethod: "SSO" }],
      ["is provisioned by SCIM", { scimGivenName: "Ada" }],
      ["has SCIM as its sign-in method", { authMethod: "SCIM" }],
    ])("refuses an account that now %s", async (_label, change) => {
      mocks.findFirst.mockReset();
      mocks.findFirst.mockResolvedValueOnce({
        id: "u1",
        pendingEmail: "new@b.test",
        authMethod: "INTERNAL",
        scimGivenName: null,
        ...change,
      });

      const result = await verifyEmail("new@b.test", "tok-123");

      expect(typeof result).toBe("string");
      expect(mocks.update).not.toHaveBeenCalled();
    });

    it("puts the new address in force for the signed-in account", async () => {
      const result = await verifyEmail("new@b.test", "tok-123");

      expect(mocks.update).toHaveBeenCalledWith({
        where: { id: "u1", pendingEmailToken: "tok-123" },
        data: {
          email: "new@b.test",
          emailVerified: expect.any(Date),
          pendingEmail: null,
          pendingEmailToken: null,
          pendingEmailExpires: null,
        },
        select: { id: true },
      });
      expect(mocks.invalidateSessionUserCache).toHaveBeenCalledWith("u1");
      expect(mocks.findFirst).toHaveBeenCalledTimes(2);
      expect(result).toEqual({ id: "u1" });
    });

    it("asks a visitor without a session to sign in and changes nothing", async () => {
      mocks.getServerAuthSession.mockResolvedValue(null);

      const result = await verifyEmail("new@b.test", "tok-123");

      expect(result).toEqual({ signInRequired: true });
      expect(mocks.update).not.toHaveBeenCalled();
    });

    it("tells another signed-in account so and changes nothing", async () => {
      mocks.getServerAuthSession.mockResolvedValue({ user: { id: "u2" } });

      const result = await verifyEmail("new@b.test", "tok-123");

      expect(result).toEqual({ otherAccount: true });
      expect(mocks.update).not.toHaveBeenCalled();
    });

    it("answers the signed-in account again once its link is used, without a write", async () => {
      mocks.findFirst.mockReset();
      mocks.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: "u1" });
      mocks.getServerAuthSession.mockResolvedValue({ user: { id: "u1" } });

      const result = await verifyEmail("NEW@b.test", "tok-123");

      expect(result).toEqual({ id: "u1" });
      expect(mocks.findFirst).toHaveBeenNthCalledWith(3, {
        where: {
          id: "u1",
          email: { equals: "NEW@b.test", mode: "insensitive" },
          emailVerified: { not: null },
          pendingEmail: null,
          isDeleted: false,
        },
        select: { id: true },
      });
      expect(mocks.update).not.toHaveBeenCalled();
    });

    it("answers like the first tab when the same link was confirmed a moment before", async () => {
      mocks.findFirst.mockReset();
      mocks.findFirst
        .mockResolvedValueOnce({
          id: "u1",
          pendingEmail: "new@b.test",
          authMethod: "INTERNAL",
          scimGivenName: null,
        })
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: "u1" });
      mocks.update.mockRejectedValue(new Error("Record not found"));

      const result = await verifyEmail("new@b.test", "tok-123");

      expect(result).toEqual({ id: "u1" });
      expect(mocks.update).toHaveBeenCalledTimes(1);
      expect(mocks.invalidateSessionUserCache).not.toHaveBeenCalled();
    });

    it("reports a write that failed and left the change waiting", async () => {
      mocks.update.mockRejectedValue(new Error("connection lost"));

      const result = await verifyEmail("new@b.test", "tok-123");

      expect(typeof result).toBe("string");
      expect(mocks.invalidateSessionUserCache).not.toHaveBeenCalled();
    });

    it("refuses a used link for another signed-in account", async () => {
      mocks.findFirst.mockReset();
      mocks.findFirst.mockResolvedValue(null);
      mocks.getServerAuthSession.mockResolvedValue({ user: { id: "u2" } });

      const result = await verifyEmail("new@b.test", "tok-123");

      expect(typeof result).toBe("string");
      expect(mocks.update).not.toHaveBeenCalled();
    });

    it("refuses a used link for a visitor without a session, without looking an account up", async () => {
      mocks.findFirst.mockReset();
      mocks.findFirst.mockResolvedValue(null);
      mocks.getServerAuthSession.mockResolvedValue(null);

      const result = await verifyEmail("new@b.test", "tok-123");

      expect(typeof result).toBe("string");
      expect(mocks.findFirst).toHaveBeenCalledTimes(2);
      expect(mocks.update).not.toHaveBeenCalled();
    });

    it("answers a wrong token the same for the account and for another one", async () => {
      mocks.findFirst.mockReset();
      mocks.findFirst.mockResolvedValue(null);

      mocks.getServerAuthSession.mockResolvedValue({ user: { id: "u1" } });
      const own = await verifyEmail("new@b.test", "wrong");
      mocks.getServerAuthSession.mockResolvedValue({ user: { id: "u2" } });
      const other = await verifyEmail("new@b.test", "wrong");

      expect(typeof own).toBe("string");
      expect(other).toEqual(own);
      expect(mocks.update).not.toHaveBeenCalled();
    });

    it("refuses an address another account took in the meantime", async () => {
      mocks.findFirst.mockReset();
      mocks.findFirst
        .mockResolvedValueOnce({
          id: "u1",
          pendingEmail: "new@b.test",
          authMethod: "INTERNAL",
          scimGivenName: null,
        })
        .mockResolvedValueOnce({ id: "u3" });

      const result = await verifyEmail("new@b.test", "tok-123");

      expect(mocks.findFirst).toHaveBeenNthCalledWith(2, {
        where: {
          id: { not: "u1" },
          email: { equals: "new@b.test", mode: "insensitive" },
        },
        select: { id: true },
      });
      expect(typeof result).toBe("string");
      expect(mocks.update).not.toHaveBeenCalled();
    });
  });
});
