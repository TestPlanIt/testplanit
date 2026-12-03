import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findFirstOrThrow: vi.fn(),
  update: vi.fn(),
}));

vi.mock("~/lib/db", () => ({
  baseDb: {
    user: { findFirstOrThrow: mocks.findFirstOrThrow, update: mocks.update },
  },
}));

import { verifyEmail } from "./verifyEmail";

describe("verifyEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findFirstOrThrow.mockResolvedValue({ id: "u1" });
    mocks.update.mockResolvedValue({ id: "u1" });
  });

  it.each([
    ["a filter object as the token", "a@b.test", { not: "" }],
    ["a filter object as the email", { contains: "@" }, "tok"],
    ["an empty token", "a@b.test", ""],
    ["a missing email", undefined, "tok"],
  ])("refuses %s without querying", async (_label, email, token) => {
    const result = await verifyEmail(email, token);
    expect(result).toBeInstanceOf(Error);
    expect(mocks.findFirstOrThrow).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("verifies with the matching token and returns only the id", async () => {
    const result = await verifyEmail("A@B.test", "tok-123");

    expect(mocks.findFirstOrThrow).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ emailVerifToken: "tok-123" }),
        select: { id: true },
      })
    );
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "u1", emailVerifToken: "tok-123" },
        select: { id: true },
      })
    );
    expect(result).toEqual({ id: "u1" });
  });
});
