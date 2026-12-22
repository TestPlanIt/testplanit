import { describe, expect, it } from "vitest";
import {
  distinctIssueLabels,
  issueLabelColorsAcross,
  issueLabelColorsOf,
  issueLabelConditions,
  issueLabelsOf,
  matchesIssueLabels,
} from "./issueLabels";

describe("issueLabelColorsOf", () => {
  it("reads the colours a sync stored", () => {
    expect(
      issueLabelColorsOf({
        labels: ["bug", "P1"],
        labelColors: { bug: "#d9534f", P1: "ff0000" },
      })
    ).toEqual({ bug: "#d9534f", P1: "ff0000" });
  });

  it("gives no colours for data without them", () => {
    expect(issueLabelColorsOf(null)).toEqual({});
    expect(issueLabelColorsOf({ labels: ["bug"] })).toEqual({});
    expect(issueLabelColorsOf({ labelColors: ["#fff"] })).toEqual({});
    expect(issueLabelColorsOf({ labelColors: { bug: 5 } })).toEqual({});
  });
});

describe("issueLabelColorsAcross", () => {
  it("collects one colour per label from rows that store them", () => {
    expect(
      issueLabelColorsAcross([
        { labels: ["bug"] },
        null,
        { labels: ["bug", "P1"], labelColors: { bug: "#d9534f" } },
        { labels: ["P1"], labelColors: { P1: "#ff0000" } },
      ])
    ).toEqual({ bug: "#d9534f", P1: "#ff0000" });
  });
});

describe("issueLabelsOf", () => {
  it("reads the labels a sync stored", () => {
    expect(
      issueLabelsOf({ labels: ["bug", "backend"], components: [] })
    ).toEqual(["bug", "backend"]);
  });

  it("gives no labels for data without a label list", () => {
    expect(issueLabelsOf(null)).toEqual([]);
    expect(issueLabelsOf("bug")).toEqual([]);
    expect(issueLabelsOf({ jiraKey: "PROJ-1" })).toEqual([]);
    expect(issueLabelsOf({ labels: "bug" })).toEqual([]);
  });

  it("drops blanks, non-strings and repeats", () => {
    expect(issueLabelsOf({ labels: ["bug", "", " ", 7, null, "bug"] })).toEqual(
      ["bug"]
    );
  });
});

describe("distinctIssueLabels", () => {
  it("lists each label once, sorted without regard to case", () => {
    expect(
      distinctIssueLabels([
        { labels: ["regression", "Backend"] },
        null,
        { labels: ["bug", "Backend"] },
      ])
    ).toEqual(["Backend", "bug", "regression"]);
  });

  it("keeps two spellings that differ only by case", () => {
    expect(
      distinctIssueLabels([{ labels: ["Bug"] }, { labels: ["bug"] }])
    ).toEqual(["bug", "Bug"]);
  });
});

describe("issueLabelConditions", () => {
  it("adds nothing when no label is selected", () => {
    expect(issueLabelConditions([], "all")).toEqual([]);
    expect(issueLabelConditions([], "any")).toEqual([]);
  });

  it("asks for every selected label in one containment check", () => {
    expect(issueLabelConditions(["bug", "backend"], "all")).toEqual([
      { data: { path: "$.labels", array_contains: ["bug", "backend"] } },
    ]);
  });

  it("asks for at least one selected label", () => {
    expect(issueLabelConditions(["backend", "mobile"], "any")).toEqual([
      {
        OR: [
          { data: { path: "$.labels", array_contains: ["backend"] } },
          { data: { path: "$.labels", array_contains: ["mobile"] } },
        ],
      },
    ]);
  });

  it("treats a single label the same in both modes", () => {
    expect(issueLabelConditions(["bug"], "any")).toEqual(
      issueLabelConditions(["bug"], "all")
    );
  });
});

describe("matchesIssueLabels", () => {
  const data = { labels: ["bug", "backend", "regression"] };

  it("passes every row when no label is selected", () => {
    expect(matchesIssueLabels(null, [], "all")).toBe(true);
  });

  it("match all: the issue carries every selected label, others allowed", () => {
    expect(matchesIssueLabels(data, ["bug", "backend"], "all")).toBe(true);
    expect(matchesIssueLabels(data, ["bug", "mobile"], "all")).toBe(false);
  });

  it("match any: the issue carries at least one selected label", () => {
    expect(matchesIssueLabels(data, ["mobile", "backend"], "any")).toBe(true);
    expect(matchesIssueLabels(data, ["mobile", "P1"], "any")).toBe(false);
  });

  it("compares label names exactly", () => {
    expect(matchesIssueLabels(data, ["Bug"], "all")).toBe(false);
  });

  it("never matches an issue without labels once a label is selected", () => {
    expect(matchesIssueLabels({ jiraKey: "PROJ-1" }, ["bug"], "any")).toBe(
      false
    );
  });
});
