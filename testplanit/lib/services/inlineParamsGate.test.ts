import { describe, expect, it } from "vitest";

import {
  inlineParameterChips,
  pickInlinePayload,
  templateHasStepsField,
} from "./inlineParamsGate";

describe("templateHasStepsField", () => {
  it("returns true when caseFields contains a field with displayName 'Steps'", () => {
    expect(
      templateHasStepsField({
        caseFields: [
          { caseField: { displayName: "Name" } },
          { caseField: { displayName: "Steps" } },
        ],
      })
    ).toBe(true);
  });

  it("returns false when no caseField has displayName 'Steps'", () => {
    expect(
      templateHasStepsField({
        caseFields: [
          { caseField: { displayName: "Name" } },
          { caseField: { displayName: "Description" } },
        ],
      })
    ).toBe(false);
  });

  it("is case-sensitive on displayName (matches the canonical 'Steps')", () => {
    expect(
      templateHasStepsField({
        caseFields: [{ caseField: { displayName: "steps" } }],
      })
    ).toBe(false);
    expect(
      templateHasStepsField({
        caseFields: [{ caseField: { displayName: "STEPS" } }],
      })
    ).toBe(false);
  });

  it("returns false for null / undefined templates (defensive)", () => {
    expect(templateHasStepsField(null)).toBe(false);
    expect(templateHasStepsField(undefined)).toBe(false);
  });

  it("returns false when caseFields is missing or empty", () => {
    expect(templateHasStepsField({})).toBe(false);
    expect(templateHasStepsField({ caseFields: null })).toBe(false);
    expect(templateHasStepsField({ caseFields: [] })).toBe(false);
  });

  it("ignores caseFields entries with no nested caseField", () => {
    expect(
      templateHasStepsField({
        caseFields: [
          { caseField: null },
          { caseField: { displayName: undefined } },
        ],
      })
    ).toBe(false);
  });
});

describe("pickInlinePayload", () => {
  it("returns both undefined when no parameters declared (non-parameterized branch)", () => {
    expect(pickInlinePayload([], [])).toEqual({
      parameters: undefined,
      datasetRows: undefined,
    });
  });

  it("returns both undefined when parameters declared but every name is empty / whitespace", () => {
    expect(
      pickInlinePayload(
        [
          { name: "", type: "STRING" },
          { name: "   ", type: "INTEGER" },
        ],
        [{ rowIndex: 0, values: {} }]
      )
    ).toEqual({ parameters: undefined, datasetRows: undefined });
  });

  it("forwards trimmed (non-empty-name) parameters and rows when at least one valid param exists", () => {
    const params = [
      { name: "user", type: "STRING" as const },
      { name: "", type: "INTEGER" as const },
    ];
    const rows = [{ rowIndex: 0, label: "happy", values: { user: "alice" } }];
    const out = pickInlinePayload(params, rows);
    expect(out.parameters).toEqual([{ name: "user", type: "STRING" }]);
    expect(out.datasetRows).toEqual(rows);
  });

  it("trims names in the parameters and in the rows alike", () => {
    const out = pickInlinePayload(
      [{ name: " user ", type: "STRING" as const }],
      [{ rowIndex: 0, values: { " user ": "alice" } }]
    );
    expect(out.parameters).toEqual([{ name: "user", type: "STRING" }]);
    expect(out.datasetRows).toEqual([
      { rowIndex: 0, values: { user: "alice" } },
    ]);
  });

  it("sends the values of a SELECT as a list, and of no other type", () => {
    const out = pickInlinePayload(
      [
        { name: "a", type: "SELECT", allowedValuesText: "x\n\n y \nx" },
        { name: "b", type: "STRING", allowedValuesText: "left over" },
      ],
      []
    );
    expect(out.parameters).toEqual([
      { name: "a", type: "SELECT", allowedValuesJson: ["x", "y"] },
      { name: "b", type: "STRING" },
    ]);
  });

  it("does not mutate the input arrays", () => {
    const params = [{ name: "a", type: "STRING" as const }];
    const rows = [{ rowIndex: 0, values: { a: "x" } }];
    pickInlinePayload(params, rows);
    expect(params).toEqual([{ name: "a", type: "STRING" }]);
    expect(rows).toEqual([{ rowIndex: 0, values: { a: "x" } }]);
  });

  it("forwards rows even when there are zero rows (parameters declared but no rows yet is a valid intermediate state)", () => {
    const params = [{ name: "a", type: "STRING" as const }];
    const out = pickInlinePayload(params, []);
    expect(out.parameters).toEqual([{ name: "a", type: "STRING" }]);
    expect(out.datasetRows).toEqual([]);
  });
});

describe("inlineParameterChips", () => {
  it("offers each named parameter once, with an id that cannot be a saved one", () => {
    const chips = inlineParameterChips([
      { name: " count ", type: "INTEGER" },
      { name: "", type: "STRING" },
      { name: "count", type: "STRING" },
      { name: "token", type: "STRING", sensitive: true },
    ]);

    expect(chips.map(({ name, type }) => [name, type])).toEqual([
      ["count", "INTEGER"],
      ["token", "STRING"],
    ]);
    expect(chips.every((chip) => chip.id < 0)).toBe(true);
    expect(new Set(chips.map((chip) => chip.id)).size).toBe(2);
    expect(chips[1].sensitive).toBe(true);
  });
});
