import { describe, expect, it } from "vitest";

import { isUntestedStatus } from "./untestedStatus";

describe("isUntestedStatus", () => {
  it("treats a missing status as untested", () => {
    expect(isUntestedStatus(null)).toBe(true);
    expect(isUntestedStatus(undefined)).toBe(true);
  });

  it("treats the seeded default status as untested", () => {
    expect(isUntestedStatus({ systemName: "untested" })).toBe(true);
  });

  it("treats every other status as tested, whatever its flags", () => {
    expect(isUntestedStatus({ systemName: "passed" })).toBe(false);
    expect(isUntestedStatus({ systemName: "blocked" })).toBe(false);
    expect(isUntestedStatus({ systemName: null })).toBe(false);
    expect(isUntestedStatus({})).toBe(false);
  });
});
