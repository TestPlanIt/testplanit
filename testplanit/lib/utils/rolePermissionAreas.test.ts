import { describe, expect, it } from "vitest";
import { ApplicationArea } from "~/zenstack/models";
import enUS from "~/messages/en-US.json";
import {
  completeNeedsAddEdit,
  permissionAppliesToArea,
  ROLE_PERMISSION_FIELDS,
  ROLE_PERMISSION_GROUPS,
} from "./rolePermissionAreas";

const grouped = ROLE_PERMISSION_GROUPS.flatMap((group) => group.areas);

describe("role permission areas", () => {
  it("lists every application area once, so a new area cannot be left out of the role editor", () => {
    expect([...grouped].sort()).toEqual(Object.values(ApplicationArea).sort());
    expect(new Set(grouped).size).toBe(grouped.length);
  });

  it("ties Complete to Add/Edit on exactly the areas that have both switches", () => {
    const tied = grouped.filter(completeNeedsAddEdit);
    expect(tied.sort()).toEqual(
      [
        ApplicationArea.Milestones,
        ApplicationArea.Sessions,
        ApplicationArea.TestRuns,
      ].sort()
    );
    for (const area of tied) {
      expect(permissionAppliesToArea("canClose", area)).toBe(true);
      expect(permissionAppliesToArea("canAddEdit", area)).toBe(true);
    }
  });

  it("gives every area at least one permission to switch", () => {
    for (const area of grouped) {
      expect(
        ROLE_PERMISSION_FIELDS.some((field) =>
          permissionAppliesToArea(field, area)
        ),
        area
      ).toBe(true);
    }
  });

  it("has a help text and a label for every area", () => {
    const help = (enUS as any).help.role.areas as Record<string, string>;
    const labels = (enUS as any).enums.ApplicationArea as Record<
      string,
      string
    >;
    for (const area of grouped) {
      expect(labels[area], `label for ${area}`).toBeTruthy();
      expect(help[area], `help for ${area}`).toMatch(/^## /);
    }
  });

  it("shows only the bits that mean something on an area", () => {
    const shown = (area: ApplicationArea) =>
      ROLE_PERMISSION_FIELDS.filter((field) =>
        permissionAppliesToArea(field, area)
      );
    expect(shown(ApplicationArea.TestRuns)).toEqual([
      "canAddEdit",
      "canDelete",
      "canClose",
      "canApprove",
    ]);
    expect(shown(ApplicationArea.ClosedTestRuns)).toEqual(["canDelete"]);
    expect(shown(ApplicationArea.TestCaseRestrictedFields)).toEqual([
      "canAddEdit",
      "canReadSensitive",
    ]);
    expect(shown(ApplicationArea.SessionsRestrictedFields)).toEqual([
      "canAddEdit",
    ]);
    expect(shown(ApplicationArea.Tags)).toEqual(["canAddEdit"]);
    expect(shown(ApplicationArea.Issues)).toEqual(["canAddEdit"]);
    expect(shown(ApplicationArea.ProjectAccessControl)).toEqual(["canAddEdit"]);
    expect(shown(ApplicationArea.Settings)).toEqual([
      "canAddEdit",
      "canDelete",
    ]);
  });
});
