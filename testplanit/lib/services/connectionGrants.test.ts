import { describe, expect, it, vi } from "vitest";

import {
  codeRepositoryGranted,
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

describe("codeRepositoryGranted", () => {
  const dbWith = (repository: unknown) => {
    const findUnique = vi.fn().mockResolvedValue(repository);
    return { db: { codeRepository: { findUnique } } as never, findUnique };
  };

  it("lets every project use a connection that is not limited", async () => {
    const { db, findUnique } = dbWith({
      isDeleted: false,
      limitToProjects: false,
      grants: [],
    });

    expect(await codeRepositoryGranted(db, 4, 3)).toBe(true);
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 4 },
      select: {
        isDeleted: true,
        limitToProjects: true,
        grants: { where: { projectId: 3 }, select: { projectId: true } },
      },
    });
  });

  it("lets only the listed projects use a limited connection", async () => {
    expect(
      await codeRepositoryGranted(
        dbWith({ isDeleted: false, limitToProjects: true, grants: [] }).db,
        4,
        3
      )
    ).toBe(false);
    expect(
      await codeRepositoryGranted(
        dbWith({
          isDeleted: false,
          limitToProjects: true,
          grants: [{ projectId: 3 }],
        }).db,
        4,
        3
      )
    ).toBe(true);
  });

  it("lets no project use a deleted connection, listed or not", async () => {
    for (const repository of [
      { isDeleted: true, limitToProjects: false, grants: [] },
      { isDeleted: true, limitToProjects: true, grants: [{ projectId: 3 }] },
    ]) {
      expect(await codeRepositoryGranted(dbWith(repository).db, 4, 3)).toBe(
        false
      );
    }
  });

  it("lets no project use a connection that does not exist", async () => {
    expect(await codeRepositoryGranted(dbWith(null).db, 4, 3)).toBe(false);
  });
});
