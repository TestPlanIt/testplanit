import { describe, expect, it } from "vitest";
import messages from "~/messages/en-US.json";
import { IntegrationProvider } from "~/zenstack/models";
import { sortByName, typeKeyFor } from "./IntegrationTypeSelector";

describe("the tracker type list", () => {
  const add = messages.admin.integrations.add as unknown as Record<
    string,
    { name?: string }
  >;
  const types = Object.values(IntegrationProvider).map((type) => ({
    type,
    name: add[typeKeyFor(type)]?.name ?? "",
  }));

  it("has a name for every tracker type", () => {
    expect(types.filter((item) => item.name === "")).toEqual([]);
  });

  it("is offered in alphabetical order, whatever order the types were added in", () => {
    expect(sortByName(types, "en-US").map((item) => item.name)).toEqual([
      "Azure DevOps",
      "ClickUp",
      "Gitea / Forgejo / Gogs",
      "GitHub",
      "GitLab",
      "Jira",
      "MantisBT",
      "OpenProject",
      "Redmine",
      "Simple URL",
    ]);
  });

  it("ignores capitals and leaves the list it was given untouched", () => {
    const given = [{ name: "gitlab" }, { name: "GitHub" }, { name: "Azure" }];
    expect(sortByName(given, "en-US").map((item) => item.name)).toEqual([
      "Azure",
      "GitHub",
      "gitlab",
    ]);
    expect(given[0].name).toBe("gitlab");
  });
});
