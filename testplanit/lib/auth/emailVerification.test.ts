import { describe, expect, it } from "vitest";
import {
  needsEmailVerification,
  providerLinkUpdate,
} from "./emailVerification";

describe("needsEmailVerification", () => {
  it("holds for a password account with an unconfirmed address", () => {
    expect(
      needsEmailVerification({ emailVerified: null, authMethod: "INTERNAL" })
    ).toBe(true);
    expect(
      needsEmailVerification({ emailVerified: null, authMethod: null })
    ).toBe(true);
  });

  it("does not hold once the address is confirmed, or for SSO and SCIM accounts", () => {
    expect(
      needsEmailVerification({
        emailVerified: "2026-01-01T00:00:00.000Z",
        authMethod: "INTERNAL",
      })
    ).toBe(false);
    for (const authMethod of ["SSO", "BOTH", "SCIM"]) {
      expect(needsEmailVerification({ emailVerified: null, authMethod })).toBe(
        false
      );
    }
  });
});

describe("providerLinkUpdate", () => {
  it("keeps the password of a confirmed password account next to the provider", () => {
    expect(
      providerLinkUpdate({
        emailVerified: new Date("2026-01-01T00:00:00.000Z"),
        authMethod: "INTERNAL",
      })
    ).toEqual({ authMethod: "BOTH" });
  });

  it("takes over a password account whose address was never confirmed", () => {
    expect(
      providerLinkUpdate({ emailVerified: null, authMethod: "INTERNAL" })
    ).toEqual({
      authMethod: "SSO",
      password: null,
      emailVerified: expect.any(Date),
    });
  });

  it("takes over an account linked to a provider earlier whose address was never confirmed", () => {
    expect(
      providerLinkUpdate({ emailVerified: null, authMethod: "BOTH" })
    ).toEqual({
      authMethod: "SSO",
      password: null,
      emailVerified: expect.any(Date),
    });
  });

  it("changes nothing for a confirmed account that already has both", () => {
    expect(
      providerLinkUpdate({
        emailVerified: new Date("2026-01-01T00:00:00.000Z"),
        authMethod: "BOTH",
      })
    ).toBeNull();
  });

  it("changes nothing for an account without a password of its own", () => {
    for (const authMethod of ["SSO", "SCIM", null]) {
      for (const emailVerified of [
        null,
        new Date("2026-01-01T00:00:00.000Z"),
      ]) {
        expect(providerLinkUpdate({ emailVerified, authMethod })).toBeNull();
      }
    }
  });
});
