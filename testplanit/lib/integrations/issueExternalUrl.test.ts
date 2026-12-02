import { describe, expect, it } from "vitest";
import { IntegrationProvider } from "~/zenstack/models";
import { constructExternalUrl } from "./issueExternalUrl";

describe("constructExternalUrl", () => {
  it("links a Redmine issue", () => {
    expect(
      constructExternalUrl(
        IntegrationProvider.REDMINE,
        "https://redmine.example.com/",
        "#42"
      )
    ).toBe("https://redmine.example.com/issues/42");
    expect(
      constructExternalUrl(
        IntegrationProvider.REDMINE,
        "https://redmine.example.com",
        "42"
      )
    ).toBe("https://redmine.example.com/issues/42");
  });

  it("links a MantisBT issue", () => {
    expect(
      constructExternalUrl(
        IntegrationProvider.MANTISBT,
        "https://mantis.example.com/mantisbt/",
        "#7"
      )
    ).toBe("https://mantis.example.com/mantisbt/view.php?id=7");
    expect(
      constructExternalUrl(
        IntegrationProvider.MANTISBT,
        "https://mantis.example.com",
        "7"
      )
    ).toBe("https://mantis.example.com/view.php?id=7");
  });

  it("builds no Redmine or MantisBT link from a key that is not an issue number", () => {
    for (const provider of [
      IntegrationProvider.REDMINE,
      IntegrationProvider.MANTISBT,
    ]) {
      expect(
        constructExternalUrl(provider, "https://tracker.example.com", "PROJ-1")
      ).toBeNull();
    }
  });

  it("links an OpenProject work package by number or project-based id", () => {
    expect(
      constructExternalUrl(
        IntegrationProvider.OPENPROJECT,
        "https://openproject.example.com/",
        "#12"
      )
    ).toBe("https://openproject.example.com/work_packages/12");
    expect(
      constructExternalUrl(
        IntegrationProvider.OPENPROJECT,
        "https://openproject.example.com",
        "PROJ-12"
      )
    ).toBe("https://openproject.example.com/work_packages/PROJ-12");
  });

  it("links a ClickUp task without a base URL", () => {
    expect(
      constructExternalUrl(IntegrationProvider.CLICKUP, undefined, "86abc123")
    ).toBe("https://app.clickup.com/t/86abc123");
  });

  it("links a Jira issue", () => {
    expect(
      constructExternalUrl(
        IntegrationProvider.JIRA,
        "https://jira.example.com/",
        "ADM-3095"
      )
    ).toBe("https://jira.example.com/browse/ADM-3095");
  });
});
