import { describe, expect, it } from "vitest";

import {
  addedIssueIds,
  changedIssueIds,
  writeMayReachIssues,
} from "./issuePermission";

describe("changedIssueIds", () => {
  it("is empty when the write does not touch the links", () => {
    expect(changedIssueIds([1, 2], undefined)).toEqual([]);
  });

  it("is empty when the write sends the links as they are, in any order", () => {
    expect(changedIssueIds([1, 2], [2, 1])).toEqual([]);
    expect(changedIssueIds([], [])).toEqual([]);
  });

  it("names the issues attached and the issues detached", () => {
    expect(changedIssueIds([1, 2], [2, 3]).sort()).toEqual([1, 3]);
    expect(changedIssueIds([1], [])).toEqual([1]);
    expect(changedIssueIds([], [4, 4])).toEqual([4]);
  });
});

describe("writeMayReachIssues", () => {
  it("says yes to an issue or a link model written directly", () => {
    expect(writeMayReachIssues(["issue", "create"], { data: {} })).toBe(true);
    expect(
      writeMayReachIssues(["repositoryCaseIssue", "deleteMany"], null)
    ).toBe(true);
    expect(writeMayReachIssues(["milestoneIssue", "upsert"], {})).toBe(true);
  });

  it("says yes when issues are written under another model, at any depth", () => {
    expect(
      writeMayReachIssues(["testRuns", "update"], {
        where: { id: 1 },
        data: {
          results: {
            update: {
              where: { id: 2 },
              data: { issues: { connect: [{ id: 3 }] } },
            },
          },
        },
      })
    ).toBe(true);
    expect(
      writeMayReachIssues(["repositoryCases", "update"], {
        where: { id: 1 },
        data: { caseIssues: { deleteMany: {} } },
      })
    ).toBe(true);
  });

  it("says yes to an operation of a transaction that names one", () => {
    expect(
      writeMayReachIssues(
        ["$transaction", "sequential"],
        [{ model: "Issue", op: "create", args: { data: {} } }]
      )
    ).toBe(true);
  });

  it("says yes to a body it cannot read", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(writeMayReachIssues(["testRuns", "update"], circular)).toBe(true);
  });

  it("says no to a write that names none", () => {
    expect(
      writeMayReachIssues(["testRuns", "update"], {
        where: { id: 1 },
        data: { name: "Regression" },
      })
    ).toBe(false);
  });
});

describe("addedIssueIds", () => {
  it("is nothing when the write leaves the links alone", () => {
    expect(addedIssueIds([1, 2], undefined)).toEqual([]);
  });

  it("names the issues the write attaches, once each, and none it removes or keeps", () => {
    expect(addedIssueIds([1, 2], [2, 3, 3, 4])).toEqual([3, 4]);
    expect(addedIssueIds([1, 2], [])).toEqual([]);
    expect(addedIssueIds([], [5])).toEqual([5]);
  });
});
