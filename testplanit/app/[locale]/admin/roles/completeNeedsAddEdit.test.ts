import { describe, expect, it, vi } from "vitest";
import { ApplicationArea } from "~/zenstack/models";

import { setRolePermission } from "./completeNeedsAddEdit";

/** A stand-in for the form: values by field path. */
function form(initial: Record<string, boolean> = {}) {
  const values: Record<string, boolean> = { ...initial };
  const setValue = vi.fn((name: string, value: boolean) => {
    values[name] = value;
  });
  return { values, setValue, getValues: (name: string) => values[name] };
}

const set = (
  f: ReturnType<typeof form>,
  area: ApplicationArea,
  field: string,
  checked: boolean
) =>
  setRolePermission({
    area,
    field,
    checked,
    getValues: f.getValues,
    setValue: f.setValue,
  });

describe("setRolePermission", () => {
  it("turns Add/Edit on with Complete and reports it", () => {
    const f = form();
    expect(set(f, ApplicationArea.TestRuns, "canClose", true)).toBe(
      "addEditTurnedOn"
    );
    expect(f.values).toEqual({
      "permissions.TestRuns.canClose": true,
      "permissions.TestRuns.canAddEdit": true,
    });
    expect(f.setValue).toHaveBeenCalledWith(
      "permissions.TestRuns.canAddEdit",
      true,
      { shouldDirty: true }
    );
  });

  it("reports nothing when Add/Edit is already on", () => {
    const f = form({ "permissions.Sessions.canAddEdit": true });
    expect(set(f, ApplicationArea.Sessions, "canClose", true)).toBeNull();
    expect(f.setValue).toHaveBeenCalledTimes(1);
  });

  it("turns Complete off with Add/Edit and reports it", () => {
    const f = form({
      "permissions.Sessions.canAddEdit": true,
      "permissions.Sessions.canClose": true,
    });
    expect(set(f, ApplicationArea.Sessions, "canAddEdit", false)).toBe(
      "completeTurnedOff"
    );
    expect(f.values).toEqual({
      "permissions.Sessions.canAddEdit": false,
      "permissions.Sessions.canClose": false,
    });
  });

  it("leaves Add/Edit alone when Complete is turned off", () => {
    const f = form({
      "permissions.TestRuns.canAddEdit": true,
      "permissions.TestRuns.canClose": true,
    });
    expect(set(f, ApplicationArea.TestRuns, "canClose", false)).toBeNull();
    expect(f.values["permissions.TestRuns.canAddEdit"]).toBe(true);
  });

  it("only sets the switch itself for other fields and other areas", () => {
    const f = form();
    expect(set(f, ApplicationArea.TestRuns, "canDelete", true)).toBeNull();
    expect(set(f, ApplicationArea.Milestones, "canAddEdit", false)).toBeNull();
    expect(set(f, ApplicationArea.Milestones, "canClose", true)).toBeNull();
    expect(f.setValue).toHaveBeenCalledTimes(3);
  });
});
