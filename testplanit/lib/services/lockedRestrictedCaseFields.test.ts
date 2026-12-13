import { describe, expect, it, vi } from "vitest";

import {
  applyLockedRestrictedCaseFields,
  leavesLockedFieldUnset,
  loadLockedRestrictedCaseFields,
  type LockedCaseField,
} from "./lockedRestrictedCaseFields";

const reader = (rows: unknown[]) => ({
  caseFields: { findMany: vi.fn(async () => rows as any) },
});

describe("loadLockedRestrictedCaseFields", () => {
  it("asks only for restricted fields among the ids, once each", async () => {
    const db = reader([]);
    await loadLockedRestrictedCaseFields(db, [4, 4, 7, Number.NaN]);

    expect(db.caseFields.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: [4, 7] }, isRestricted: true },
      })
    );
  });

  it("asks nothing when no field is named", async () => {
    const db = reader([]);
    expect((await loadLockedRestrictedCaseFields(db, [])).size).toBe(0);
    expect(db.caseFields.findMany).not.toHaveBeenCalled();
  });

  it("gives each field the value Add Case starts it with", async () => {
    const locked = await loadLockedRestrictedCaseFields(
      reader([
        {
          id: 4,
          displayName: "Owner",
          defaultValue: "nobody",
          isChecked: null,
          type: { type: "Text String" },
          fieldOptions: [],
        },
        {
          id: 5,
          displayName: "Tier",
          defaultValue: null,
          isChecked: null,
          type: { type: "Dropdown" },
          fieldOptions: [
            { fieldOption: { id: 51, name: "Low", isDefault: false } },
            { fieldOption: { id: 52, name: "High", isDefault: true } },
          ],
        },
        {
          id: 6,
          displayName: "Signed off",
          defaultValue: null,
          isChecked: true,
          type: { type: "Checkbox" },
          fieldOptions: [],
        },
        {
          id: 7,
          displayName: "Budget",
          defaultValue: null,
          isChecked: null,
          type: { type: "Integer" },
          fieldOptions: [],
        },
      ]),
      [4, 5, 6, 7]
    );

    expect(locked.get(4)?.defaultValue).toBe("nobody");
    expect(locked.get(5)?.defaultValue).toBe(52);
    expect(locked.get(6)?.defaultValue).toBe(true);
    expect(locked.get(7)?.defaultValue).toBeUndefined();
  });
});

describe("applyLockedRestrictedCaseFields", () => {
  const owner: LockedCaseField = {
    displayName: "Owner",
    fieldType: "Text String",
    defaultValue: "nobody",
  };
  const budget: LockedCaseField = {
    displayName: "Budget",
    fieldType: "Integer",
    defaultValue: undefined,
  };
  const locked = new Map([
    [4, owner],
    [7, budget],
  ]);

  it("leaves everything alone when no field is locked", () => {
    const values = [{ fieldId: 4, value: "Ada" }];
    const versionValues = [{ field: "Owner", value: "Ada" }];
    expect(
      applyLockedRestrictedCaseFields(new Map(), values, versionValues, false)
    ).toEqual({ values, versionValues });
  });

  it("puts a locked field back to its start, in the case and in its version", () => {
    const held = applyLockedRestrictedCaseFields(
      locked,
      [
        { fieldId: 4, value: "Ada" },
        { fieldId: 7, value: 900 },
        { fieldId: 9, value: "kept" },
      ],
      [
        { field: "Owner", value: "Ada" },
        { field: "Budget", value: 900 },
        { field: "Notes", value: "kept" },
      ],
      false
    );

    expect(held.values).toEqual([
      { fieldId: 4, value: "nobody" },
      { fieldId: 9, value: "kept" },
    ]);
    expect(held.versionValues).toEqual([
      { field: "Owner", value: "nobody" },
      { field: "Notes", value: "kept" },
    ]);
  });

  it("keeps a locked field sent blank or at its start", () => {
    const values = [
      { fieldId: 4, value: "nobody" },
      { fieldId: 7, value: "" },
    ];
    expect(
      applyLockedRestrictedCaseFields(locked, values, [], true).values
    ).toEqual(values);
  });

  it("refuses another value in strict mode, by the field's own name", () => {
    expect(() =>
      applyLockedRestrictedCaseFields(
        locked,
        [{ fieldId: 7, value: 900 }],
        [],
        true
      )
    ).toThrow("Custom field 'Budget' is restricted");
  });
});

describe("leavesLockedFieldUnset", () => {
  it("reads rich text by its words and numbers by their value", () => {
    const notes: LockedCaseField = {
      displayName: "Notes",
      fieldType: "Text Long",
      defaultValue: JSON.stringify({
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "TBD" }] },
        ],
      }),
    };
    expect(leavesLockedFieldUnset(notes, "TBD")).toBe(true);
    expect(leavesLockedFieldUnset(notes, "Decided")).toBe(false);

    const count: LockedCaseField = {
      displayName: "Count",
      fieldType: "Integer",
      defaultValue: 3,
    };
    expect(leavesLockedFieldUnset(count, "3")).toBe(true);
    expect(leavesLockedFieldUnset(count, 4)).toBe(false);
  });
});
