import { describe, expect, it } from "vitest";
import { buildSimpleUrlLink, resolveIssueExternalUrl } from "./simpleUrl";

describe("buildSimpleUrlLink", () => {
  it("returns null when baseUrl is missing", () => {
    expect(buildSimpleUrlLink(undefined, "ISSUE-1")).toBeNull();
    expect(buildSimpleUrlLink(null, "ISSUE-1")).toBeNull();
    expect(buildSimpleUrlLink("", "ISSUE-1")).toBeNull();
  });

  it("returns null when externalId is missing", () => {
    expect(
      buildSimpleUrlLink("https://tracker.com/{issueId}", undefined)
    ).toBeNull();
    expect(
      buildSimpleUrlLink("https://tracker.com/{issueId}", null)
    ).toBeNull();
    expect(buildSimpleUrlLink("https://tracker.com/{issueId}", "")).toBeNull();
  });

  it("replaces the {issueId} token with the externalId", () => {
    expect(
      buildSimpleUrlLink("https://tracker.com/issues/{issueId}", "ISSUE-123")
    ).toBe("https://tracker.com/issues/ISSUE-123");
  });

  it("returns the template unchanged when it has no {issueId} token", () => {
    // Degenerate input — admin misconfigured the Base URL. We don't invent a
    // placeholder; we just hand back whatever baseUrl they set.
    expect(buildSimpleUrlLink("https://tracker.com/issues", "ISSUE-1")).toBe(
      "https://tracker.com/issues"
    );
  });
});

describe("resolveIssueExternalUrl", () => {
  const simpleUrl = {
    provider: "SIMPLE_URL",
    settings: { baseUrl: "https://linear.app/acme/issue/{issueId}" },
  };

  it("builds a Simple URL issue's link from the integration's pattern", () => {
    expect(
      resolveIssueExternalUrl({
        externalUrl: null,
        externalId: "STO-2",
        integration: simpleUrl,
      })
    ).toBe("https://linear.app/acme/issue/STO-2");
  });

  it("returns a tracker issue's stored URL", () => {
    expect(
      resolveIssueExternalUrl({
        externalUrl: "https://github.com/acme/shop/issues/12",
        externalId: "acme/shop#12",
        integration: { provider: "GITHUB", settings: { baseUrl: "ignored" } },
      })
    ).toBe("https://github.com/acme/shop/issues/12");
  });

  it("returns the stored URL when the integration was not loaded", () => {
    expect(
      resolveIssueExternalUrl({ externalUrl: "https://example.com/1" })
    ).toBe("https://example.com/1");
    expect(resolveIssueExternalUrl({ externalId: "STO-2" })).toBeNull();
  });

  it.each([
    ["no settings", null],
    ["settings that are not an object", "https://tracker.com/{issueId}"],
    ["no pattern", {}],
    ["a pattern that is not text", { baseUrl: 42 }],
  ])("has no link for a Simple URL issue with %s", (_label, settings) => {
    expect(
      resolveIssueExternalUrl({
        externalId: "STO-2",
        integration: { provider: "SIMPLE_URL", settings },
      })
    ).toBeNull();
  });

  it("has no link for a Simple URL issue without an id", () => {
    expect(
      resolveIssueExternalUrl({ externalId: null, integration: simpleUrl })
    ).toBeNull();
  });
});
