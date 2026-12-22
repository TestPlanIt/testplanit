import { describe, expect, it } from "vitest";

import {
  configuredExternalProject,
  configuredLinks,
  reachableExternalProject,
  scopeOfLinkedProjects,
  scopeReachesIssue,
  type ExternalProjectScope,
} from "./externalProjectScope";

const everyProject: ExternalProjectScope = {
  unrestricted: true,
  refs: new Set(),
  defaultRef: null,
};
const linkedOnly: ExternalProjectScope = {
  unrestricted: false,
  refs: new Set(["10001", "MOB", "acme/sdk", "sdk"]),
  defaultRef: null,
};

describe("configuredExternalProject", () => {
  it("lists what an older project configuration names, key first", () => {
    expect(
      configuredExternalProject({
        externalProjectId: "10001",
        externalProjectKey: "MOB",
        projectPath: "group/app",
        other: "x",
      })
    ).toEqual(["MOB", "10001", "group/app"]);
  });

  it.each([null, undefined, "MOB", 7, {}, { externalProjectKey: "" }])(
    "lists nothing for %o",
    (config) => {
      expect(configuredExternalProject(config)).toEqual([]);
    }
  );

  it("leaves out a value that is not text", () => {
    expect(
      configuredExternalProject({ externalProjectKey: 7, projectPath: "a/b" })
    ).toEqual(["a/b"]);
  });
});

describe("reachableExternalProject", () => {
  it("reaches a linked external project by id or by key", () => {
    expect(reachableExternalProject(linkedOnly, "10001")).toBe("10001");
    expect(reachableExternalProject(linkedOnly, "MOB")).toBe("MOB");
  });

  it("does not reach any other, nor the same one written differently", () => {
    expect(reachableExternalProject(linkedOnly, "BACKEND")).toBeNull();
    expect(reachableExternalProject(linkedOnly, "mob")).toBeNull();
    expect(reachableExternalProject(linkedOnly, "")).toBeNull();
  });

  it("reaches every external project for a system admin, as named", () => {
    expect(reachableExternalProject(everyProject, "BACKEND")).toBe("BACKEND");
    expect(reachableExternalProject(everyProject, "sdk")).toBe("sdk");
  });

  it("asks the tracker for the linked repository when one is named without its owner", () => {
    const scope = scopeOfLinkedProjects([
      { id: "partner/sdk", key: "sdk" },
      { id: "10001", key: "MOB" },
    ]);

    expect(reachableExternalProject(scope, "sdk")).toBe("partner/sdk");
    expect(reachableExternalProject(scope, "partner/sdk")).toBe("partner/sdk");
    expect(reachableExternalProject(scope, "acme/sdk")).toBeNull();
    expect(reachableExternalProject(scope, "MOB")).toBe("MOB");
  });
});

describe("scopeOfLinkedProjects", () => {
  it("collects every id and key, and skips the names a link does not have", () => {
    const scope = scopeOfLinkedProjects(
      [{ id: "10001", key: "MOB" }, { id: "group/app" }, { key: null }],
      "MOB"
    );

    expect(scope.unrestricted).toBe(false);
    expect([...scope.refs]).toEqual(["10001", "MOB", "group/app"]);
    expect(scope.defaultRef).toBe("MOB");
  });

  it("keeps the first repository when two links share a short name", () => {
    const scope = scopeOfLinkedProjects([
      { id: "acme/sdk", key: "sdk" },
      { id: "partner/sdk", key: "sdk" },
    ]);

    expect(reachableExternalProject(scope, "sdk")).toBe("acme/sdk");
    expect(reachableExternalProject(scope, "partner/sdk")).toBe("partner/sdk");
  });

  it("leaves a key alone when the id is not a path ending in it", () => {
    const scope = scopeOfLinkedProjects([
      { id: "group/app", key: "group/app" },
      { id: "7", key: "tpi-gap-check" },
    ]);

    expect(reachableExternalProject(scope, "group/app")).toBe("group/app");
    expect(reachableExternalProject(scope, "tpi-gap-check")).toBe(
      "tpi-gap-check"
    );
  });
});

describe("configuredLinks", () => {
  it("pairs the id and key an older configuration names, and its path", () => {
    expect(
      configuredLinks({
        externalProjectId: "acme/sdk",
        externalProjectKey: "sdk",
        projectPath: "group/app",
      })
    ).toEqual([{ id: "acme/sdk", key: "sdk" }, { id: "group/app" }]);
  });

  it("is empty of names for a configuration that names nothing", () => {
    expect(configuredLinks(null)).toEqual([]);
    expect(configuredLinks({ externalProjectKey: "", projectPath: 7 })).toEqual(
      [{ id: undefined, key: undefined }, { id: undefined }]
    );
  });
});

describe("scopeReachesIssue", () => {
  it("reaches an issue of a linked external project, named by id or by key", () => {
    expect(scopeReachesIssue(linkedOnly, { project: { id: "10001" } })).toBe(
      true
    );
    expect(scopeReachesIssue(linkedOnly, { project: { key: "MOB" } })).toBe(
      true
    );
    expect(
      scopeReachesIssue(linkedOnly, { project: { id: "999", key: "MOB" } })
    ).toBe(true);
  });

  it("does not reach an issue of another external project", () => {
    expect(
      scopeReachesIssue(linkedOnly, { project: { id: "10002", key: "WEB" } })
    ).toBe(false);
    // Another owner's repository with the same short name as a linked one.
    expect(
      scopeReachesIssue(linkedOnly, { project: { id: "other/sdk" } })
    ).toBe(false);
  });

  it("does not reach an issue whose project the tracker did not give", () => {
    expect(scopeReachesIssue(linkedOnly, {})).toBe(false);
    expect(scopeReachesIssue(linkedOnly, { project: {} })).toBe(false);
  });

  it("reaches every issue for a system admin, project given or not", () => {
    expect(scopeReachesIssue(everyProject, {})).toBe(true);
    expect(scopeReachesIssue(everyProject, { project: { id: "x" } })).toBe(
      true
    );
  });
});
