import { describe, expect, it } from "vitest";

import {
  availableToProject,
  grantStateSelect,
  withdrawnFromProject,
} from "./connectionGrantFilter";

describe("availableToProject", () => {
  it("matches connections open to every project and the ones granted to this project", () => {
    expect(availableToProject(7)).toEqual({
      OR: [{ limitToProjects: false }, { grants: { some: { projectId: 7 } } }],
    });
  });
});

describe("grantStateSelect", () => {
  it("reads only this project's grant", () => {
    expect(grantStateSelect(7)).toEqual({
      limitToProjects: true,
      grants: { where: { projectId: 7 }, select: { projectId: true } },
    });
  });
});

describe("withdrawnFromProject", () => {
  it.each([
    ["open to every project", { limitToProjects: false, grants: [] }, false],
    [
      "limited, with this project on the list",
      { limitToProjects: true, grants: [{ projectId: 7 }] },
      false,
    ],
    ["limited to other projects", { limitToProjects: true, grants: [] }, true],
    ["limited, with the grants not loaded", { limitToProjects: true }, true],
    ["not loaded", undefined, false],
    ["missing", null, false],
  ])("a connection that is %s", (_label, connection, expected) => {
    expect(withdrawnFromProject(connection)).toBe(expected);
  });
});
