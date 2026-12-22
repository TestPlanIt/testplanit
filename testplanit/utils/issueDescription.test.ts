import { describe, expect, it } from "vitest";
import {
  issueDescriptionMarkdownOptions,
  issueDescriptionText,
} from "./issueDescription";

const markdown = `## Steps to reproduce

1. Open the **Settings** page.
2. Click **Save**.`;

const lines = "Expected: saved\nActual: nothing\n\nSecond paragraph";

describe("issueDescriptionMarkdownOptions", () => {
  it.each(["GITHUB", "GITEA", "CLICKUP", "OPENPROJECT", "github"])(
    "reads a %s description as Markdown that keeps single line breaks",
    (provider) => {
      expect(issueDescriptionMarkdownOptions(provider)).toEqual({
        breaks: true,
      });
    }
  );

  it("reads a GitLab description as Markdown that joins single line breaks", () => {
    expect(issueDescriptionMarkdownOptions("GITLAB")).toEqual({
      breaks: false,
    });
  });

  it.each([
    "JIRA",
    "AZURE_DEVOPS",
    "REDMINE",
    "MANTISBT",
    "SIMPLE_URL",
    undefined,
    null,
  ])("does not read a %s description as Markdown", (provider) => {
    expect(issueDescriptionMarkdownOptions(provider)).toBeNull();
  });
});

describe("issueDescriptionText", () => {
  it("reads a Markdown description as plain text", () => {
    expect(issueDescriptionText(markdown, "GITLAB")).toBe(
      "Steps to reproduce\n1. Open the Settings page.\n2. Click Save."
    );
  });

  it.each(["GITHUB", "GITEA", "CLICKUP", "OPENPROJECT"])(
    "keeps single line breaks for %s, as that tracker shows them",
    (provider) => {
      expect(issueDescriptionText(lines, provider)).toBe(
        "Expected: saved\nActual: nothing\nSecond paragraph"
      );
    }
  );

  it("joins single line breaks for GitLab, as GitLab shows them", () => {
    expect(issueDescriptionText(lines, "GITLAB")).toBe(
      "Expected: saved Actual: nothing\nSecond paragraph"
    );
  });

  it("strips the tags of an HTML description", () => {
    expect(issueDescriptionText("<p>Steps &amp; more</p>", "JIRA")).toBe(
      "Steps & more"
    );
  });

  it("keeps a plain-text description, Markdown markers included, for other trackers", () => {
    expect(issueDescriptionText("**not** markdown here", "MANTISBT")).toBe(
      "**not** markdown here"
    );
  });

  it("is empty for a missing description", () => {
    expect(issueDescriptionText(null, "GITLAB")).toBe("");
    expect(issueDescriptionText(undefined, undefined)).toBe("");
  });
});
