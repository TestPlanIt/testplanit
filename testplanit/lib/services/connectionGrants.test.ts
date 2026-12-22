import { describe, expect, it } from "vitest";

import {
  externalProjectAllowed,
  normalizeExternalProjectPatterns,
} from "./connectionGrants";

describe("externalProjectAllowed", () => {
  const gitlab = {
    id: "mobile/app",
    key: "mobile/app",
    name: "Mobile / App",
  };

  it("covers every external project when the list is empty", () => {
    expect(externalProjectAllowed([], gitlab)).toBe(true);
  });

  it.each([
    ["a path pattern", ["mobile/*"], true],
    ["the exact path", ["mobile/app"], true],
    ["another case", ["MOBILE/App"], true],
    ["the display name", ["Mobile / App"], true],
    ["a pattern in the middle", ["*/app"], true],
    ["one of several entries", ["backend/*", "mobile/*"], true],
    ["another group's pattern", ["backend/*"], false],
    ["a prefix without a wildcard", ["mobile"], false],
    ["a longer path", ["mobile/app/sub"], false],
  ])("matches %s", (_label, patterns, expected) => {
    expect(externalProjectAllowed(patterns, gitlab)).toBe(expected);
  });

  it("matches a Jira project by key, id or name", () => {
    const jira = { id: "10033", key: "TPIWEB", name: "TestPlanIt Website" };
    expect(externalProjectAllowed(["TPIWEB"], jira)).toBe(true);
    expect(externalProjectAllowed(["tpi*"], jira)).toBe(true);
    expect(externalProjectAllowed(["10033"], jira)).toBe(true);
    expect(externalProjectAllowed(["TPI"], jira)).toBe(false);
  });

  it("reads everything but the wildcard literally", () => {
    expect(
      externalProjectAllowed(["a.b"], { id: "axb", key: "axb", name: "axb" })
    ).toBe(false);
    expect(externalProjectAllowed(["team(1)/*"], { id: "team(1)/app" })).toBe(
      true
    );
  });

  it("covers nothing when the project has no id, key or name", () => {
    expect(externalProjectAllowed(["*"], {})).toBe(false);
  });
});

describe("normalizeExternalProjectPatterns", () => {
  it("trims, and drops blanks and repeats", () => {
    expect(
      normalizeExternalProjectPatterns([" mobile/* ", "", "MOBILE/*", "b"])
    ).toEqual(["mobile/*", "b"]);
  });
});
