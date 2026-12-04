import { describe, expect, it } from "vitest";

import { completionStamp, isUntestedStatus } from "./untestedStatus";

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

describe("completionStamp", () => {
  it("completes the row for any status but the Untested one", () => {
    expect(completionStamp({ systemName: "passed" })).toEqual({
      isCompleted: true,
      completedAt: expect.any(Date),
    });
    expect(completionStamp({ systemName: "untested" })).toEqual({
      isCompleted: false,
      completedAt: null,
    });
  });

  it("completes the row when the status could not be read", () => {
    expect(completionStamp(null).isCompleted).toBe(true);
    expect(completionStamp(undefined).isCompleted).toBe(true);
  });

  it("dates the completion from the result when one is given", () => {
    const executedAt = new Date("2026-11-30T10:00:00Z");
    expect(completionStamp({ systemName: "failed" }, executedAt)).toEqual({
      isCompleted: true,
      completedAt: executedAt,
    });
    expect(completionStamp({ systemName: "untested" }, executedAt)).toEqual({
      isCompleted: false,
      completedAt: null,
    });
  });
});
