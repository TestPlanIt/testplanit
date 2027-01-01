import { describe, expect, it, vi } from "vitest";

vi.mock("~/lib/rawDb", () => ({ rawDb: {} }));

import { BASE_INDEX_NAMES } from "~/services/unifiedElasticsearchService";

import { instanceSearchIndexNames } from "./searchIndexNames";

describe("instanceSearchIndexNames", () => {
  it("names the same indexes the indexer writes", () => {
    expect(instanceSearchIndexNames()).toEqual(
      Object.values(BASE_INDEX_NAMES).map((base) => `testplanit-${base}`)
    );
  });

  it("puts the tenant in each name and uses no wildcard", () => {
    const names = instanceSearchIndexNames("acme");

    expect(names).toContain("testplanit-acme-repository-cases");
    expect(names).toHaveLength(Object.keys(BASE_INDEX_NAMES).length);
    expect(names.join(" ")).not.toContain("*");
    // What a wildcard on "testplanit-acme-" would also have matched.
    expect(names).not.toContain("testplanit-acme-eu-repository-cases");
  });
});
