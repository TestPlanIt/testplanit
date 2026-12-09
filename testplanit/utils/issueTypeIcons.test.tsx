import {
  Bug,
  ClipboardCheck,
  FileExclamationPoint,
  FileText,
  Goal,
  ListTodo,
  Ticket,
} from "lucide-react";
import { describe, expect, it } from "vitest";
import { getIssueTypeIcon } from "./issueTypeIcons";

const gitlab = (type?: string | null) =>
  getIssueTypeIcon(type, null, undefined, "GITLAB").icon;

describe("getIssueTypeIcon for GitLab", () => {
  it.each([
    ["Issue", FileText],
    ["Incident", FileExclamationPoint],
    ["task", ListTodo],
    ["objective", Goal],
    ["key_result", ClipboardCheck],
    ["Key Result", ClipboardCheck],
    ["ticket", Ticket],
  ])("gives the %s type its own icon", (type, icon) => {
    expect(gitlab(type)).toBe(icon);
  });

  it.each(["test_case", "requirement", "", null, undefined])(
    "falls back to the document icon for %s",
    (type) => {
      expect(gitlab(type)).toBe(FileText);
    }
  );

  it("reads the provider in any letter case", () => {
    expect(getIssueTypeIcon("Issue", null, undefined, "gitlab").icon).toBe(
      FileText
    );
  });
});

describe("getIssueTypeIcon for other trackers", () => {
  it.each(["JIRA", "GITHUB", "AZURE_DEVOPS", undefined, null])(
    "keeps the shared icons for %s",
    (provider) => {
      expect(getIssueTypeIcon("Issue", null, undefined, provider).icon).toBe(
        ListTodo
      );
      expect(getIssueTypeIcon(null, null, undefined, provider).icon).toBe(Bug);
      expect(
        getIssueTypeIcon("objective", null, undefined, provider).icon
      ).toBe(Bug);
    }
  );

  it("keeps a tracker's own icon image ahead of any mapping", () => {
    expect(
      getIssueTypeIcon(
        "Issue",
        "https://example.com/i.png",
        undefined,
        "GITLAB"
      )
    ).toEqual({ icon: Bug, iconUrl: "https://example.com/i.png" });
  });
});
