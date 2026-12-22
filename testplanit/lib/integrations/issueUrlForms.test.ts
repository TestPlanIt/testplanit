import { describe, expect, it } from "vitest";
import { isSameIssueUrl, issueUrlForms } from "./issueUrlForms";

const ISSUES = "https://gitlab.example.com/group/app/-/issues/12";
const WORK_ITEMS = "https://gitlab.example.com/group/app/-/work_items/12";

describe("issueUrlForms", () => {
  it("gives the work item address of a GitLab issue address", () => {
    expect(issueUrlForms(ISSUES)).toEqual([ISSUES, WORK_ITEMS]);
  });

  it("gives the issue address of a GitLab work item address", () => {
    expect(issueUrlForms(WORK_ITEMS)).toEqual([WORK_ITEMS, ISSUES]);
  });

  it("keeps a subgroup path, a port and a relative root", () => {
    expect(
      issueUrlForms("http://git.local:8929/gitlab/a/b/c/app/-/issues/7")
    ).toEqual([
      "http://git.local:8929/gitlab/a/b/c/app/-/issues/7",
      "http://git.local:8929/gitlab/a/b/c/app/-/work_items/7",
    ]);
  });

  it.each([
    "https://github.com/owner/repo/issues/12",
    "https://gitea.example.com/owner/repo/issues/12",
    "https://example.atlassian.net/browse/PROJ-12",
    "https://gitlab.example.com/group/app/-/merge_requests/12",
    "https://gitlab.example.com/group/app/-/milestones/12",
    "https://gitlab.example.com/group/app/-/issues/12/designs",
    "https://gitlab.example.com/group/app/-/issues/12?tab=notes",
    "https://gitlab.example.com/group/app/-/issues/abc",
    "",
  ])("gives only the address itself for %s", (url) => {
    expect(issueUrlForms(url)).toEqual([url]);
  });
});

describe("isSameIssueUrl", () => {
  it("is true for the same address", () => {
    expect(isSameIssueUrl(ISSUES, ISSUES)).toBe(true);
  });

  it("is true for the two GitLab addresses of one issue, either way round", () => {
    expect(isSameIssueUrl(ISSUES, WORK_ITEMS)).toBe(true);
    expect(isSameIssueUrl(WORK_ITEMS, ISSUES)).toBe(true);
  });

  it("is false for another issue, project or host", () => {
    expect(
      isSameIssueUrl(
        ISSUES,
        "https://gitlab.example.com/group/app/-/work_items/13"
      )
    ).toBe(false);
    expect(
      isSameIssueUrl(
        ISSUES,
        "https://gitlab.example.com/group/other/-/work_items/12"
      )
    ).toBe(false);
    expect(
      isSameIssueUrl(
        ISSUES,
        "https://gitlab.other.com/group/app/-/work_items/12"
      )
    ).toBe(false);
  });

  it("is false when either address is missing", () => {
    expect(isSameIssueUrl(ISSUES, null)).toBe(false);
    expect(isSameIssueUrl(undefined, ISSUES)).toBe(false);
    expect(isSameIssueUrl("", "")).toBe(false);
  });
});
