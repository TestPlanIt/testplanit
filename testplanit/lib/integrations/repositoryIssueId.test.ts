import { describe, expect, it } from "vitest";
import {
  canonicalRepositoryIssueId,
  hasRepositoryScopedIssueIds,
  parseRepositoryIssueId,
  repositoryIssueId,
} from "./repositoryIssueId";

describe("repositoryIssueId", () => {
  it("joins the lower-cased repository path and the number", () => {
    expect(repositoryIssueId("Acme/App", 7)).toBe("acme/app#7");
    expect(repositoryIssueId(" Group/Sub/Project ", "12")).toBe(
      "group/sub/project#12"
    );
  });
});

describe("parseRepositoryIssueId", () => {
  it("splits a path#number reference, keeping the path as written", () => {
    expect(parseRepositoryIssueId("Acme/App#7")).toEqual({
      repository: "Acme/App",
      number: "7",
    });
    expect(parseRepositoryIssueId("group/sub/project#12")).toEqual({
      repository: "group/sub/project",
      number: "12",
    });
  });

  it.each(["7", "#7", "app#7", "acme/app", "acme/app#", "acme/app#7a", ""])(
    "rejects %j",
    (value) => {
      expect(parseRepositoryIssueId(value)).toBeNull();
    }
  );

  it("rejects a value that is not a string", () => {
    expect(parseRepositoryIssueId(7)).toBeNull();
    expect(parseRepositoryIssueId(null)).toBeNull();
    expect(parseRepositoryIssueId(undefined)).toBeNull();
  });
});

describe("canonicalRepositoryIssueId", () => {
  it("returns the stored id for a reference in any spelling", () => {
    expect(canonicalRepositoryIssueId("Acme/App#7")).toBe("acme/app#7");
    expect(canonicalRepositoryIssueId("acme/app#7")).toBe("acme/app#7");
  });

  it("returns null for anything else", () => {
    expect(canonicalRepositoryIssueId("#7")).toBeNull();
    expect(canonicalRepositoryIssueId("PROJ-7")).toBeNull();
  });
});

describe("hasRepositoryScopedIssueIds", () => {
  it("is true for the trackers that number issues per repository", () => {
    expect(hasRepositoryScopedIssueIds("GITHUB")).toBe(true);
    expect(hasRepositoryScopedIssueIds("GITLAB")).toBe(true);
    expect(hasRepositoryScopedIssueIds("GITEA")).toBe(true);
  });

  it("is false for every other tracker", () => {
    for (const provider of ["JIRA", "REDMINE", "SIMPLE_URL", "", null]) {
      expect(hasRepositoryScopedIssueIds(provider)).toBe(false);
    }
  });
});
