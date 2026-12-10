import { describe, expect, it } from "vitest";
import { withIdTiebreaker } from "./stableOrderBy";

describe("withIdTiebreaker", () => {
  it("adds id after a single sort term", () => {
    expect(withIdTiebreaker({ order: "asc" })).toEqual([
      { order: "asc" },
      { id: "asc" },
    ]);
  });

  it("adds id after the last of several sort terms", () => {
    const riskScore = { riskScore: { sort: "desc", nulls: "last" } };
    expect(withIdTiebreaker([riskScore, { order: "asc" }])).toEqual([
      riskScore,
      { order: "asc" },
      { id: "asc" },
    ]);
  });

  it("sorts by id alone when no sort is given", () => {
    expect(withIdTiebreaker(undefined)).toEqual([{ id: "asc" }]);
  });

  it("keeps a sort that already names id", () => {
    expect(withIdTiebreaker({ id: "desc" })).toEqual([{ id: "desc" }]);
  });
});
