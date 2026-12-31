import { describe, expect, it } from "vitest";

import { compareRunCaseData } from "./runCaseDataChanges";

const parameter = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  type: "STRING",
  sensitive: false,
  required: false,
  defaultValue: null,
  order: 0,
  allowedValuesJson: null,
  ...extra,
});

const row = (
  rowIndex: number,
  valuesJson: Record<string, unknown>,
  label: string | null = null
) => ({ sourceRowId: 100 + rowIndex, rowIndex, label, valuesJson });

const copy = (
  parameters: ReturnType<typeof parameter>[],
  rows: ReturnType<typeof row>[]
) => ({ parametersJson: parameters, rowsJson: rows });

describe("compareRunCaseData", () => {
  const parameters = [parameter("username"), parameter("password")];
  const rows = [
    row(0, { username: "alice", password: "a" }, "Good"),
    row(1, { username: "bob", password: "b" }),
  ];

  it("reports nothing when the run's copy is what it would copy now", () => {
    expect(
      compareRunCaseData(copy(parameters, rows), { parameters, rows })
    ).toBeNull();
  });

  it("reports nothing for rows that were replaced by identical ones", () => {
    const replaced = rows.map((r) => ({
      ...r,
      sourceRowId: r.sourceRowId + 50,
    }));
    expect(
      compareRunCaseData(copy(parameters, rows), { parameters, rows: replaced })
    ).toBeNull();
  });

  it("reports nothing when only the order of the parameters changed", () => {
    const reordered = [
      parameter("password", { order: 0 }),
      parameter("username", { order: 1 }),
    ];
    expect(
      compareRunCaseData(copy(parameters, rows), {
        parameters: reordered,
        rows: rows.map((r) => ({
          ...r,
          valuesJson: {
            password: r.valuesJson.password,
            username: r.valuesJson.username,
          },
        })),
      })
    ).toBeNull();
  });

  it("names a parameter that was added to the test case", () => {
    const now = [...parameters, parameter("locale")];
    expect(
      compareRunCaseData(copy(parameters, rows), {
        parameters: now,
        rows: rows.map((r) => ({
          ...r,
          valuesJson: { ...r.valuesJson, locale: "en" },
        })),
      })
    ).toEqual({
      parametersAdded: ["locale"],
      parametersRemoved: [],
      parametersChanged: [],
      rowsBefore: 2,
      rowsNow: 2,
      rowValuesChanged: false,
    });
  });

  it("names a parameter that was removed from the test case", () => {
    const difference = compareRunCaseData(copy(parameters, rows), {
      parameters: [parameters[0]],
      rows: rows.map((r) => ({
        ...r,
        valuesJson: { username: r.valuesJson.username },
      })),
    });
    expect(difference?.parametersRemoved).toEqual(["password"]);
    expect(difference?.rowValuesChanged).toBe(false);
  });

  it.each([
    ["type", { type: "INTEGER" }],
    ["required", { required: true }],
    ["sensitive", { sensitive: true }],
    ["defaultValue", { defaultValue: "guest" }],
    ["allowedValuesJson", { allowedValuesJson: ["a", "b"] }],
  ])("names a parameter whose %s changed", (_property, change) => {
    const difference = compareRunCaseData(copy(parameters, rows), {
      parameters: [parameter("username", change), parameters[1]],
      rows,
    });
    expect(difference?.parametersChanged).toEqual(["username"]);
  });

  it("gives the row counts when rows were added", () => {
    const difference = compareRunCaseData(copy(parameters, rows), {
      parameters,
      rows: [...rows, row(2, { username: "carol", password: "c" })],
    });
    expect(difference).toMatchObject({
      rowsBefore: 2,
      rowsNow: 3,
      rowValuesChanged: false,
    });
  });

  it("says that values changed without giving them", () => {
    const difference = compareRunCaseData(copy(parameters, rows), {
      parameters,
      rows: [rows[0], row(1, { username: "bob", password: "changed" })],
    });
    expect(difference).toEqual({
      parametersAdded: [],
      parametersRemoved: [],
      parametersChanged: [],
      rowsBefore: 2,
      rowsNow: 2,
      rowValuesChanged: true,
    });
    expect(JSON.stringify(difference)).not.toContain('changed"');
  });

  it("counts a changed row label as a changed row", () => {
    const difference = compareRunCaseData(copy(parameters, rows), {
      parameters,
      rows: [{ ...rows[0], label: "Renamed" }, rows[1]],
    });
    expect(difference?.rowValuesChanged).toBe(true);
  });

  it("treats a missing value and an empty one as the same", () => {
    const stored = copy(parameters, [row(0, { username: "alice" })]);
    expect(
      compareRunCaseData(stored, {
        parameters,
        rows: [row(0, { username: "alice", password: null })],
      })
    ).toBeNull();
  });

  it("does not report properties an early copy did not record", () => {
    const early = {
      parametersJson: [
        { name: "username", type: "STRING", sensitive: false },
        { name: "password", type: "STRING", sensitive: false },
      ],
      // Early copies kept the values alone.
      rowsJson: rows.map((r) => r.valuesJson),
    };
    expect(compareRunCaseData(early, { parameters, rows })).toBeNull();
  });

  describe("for someone who is not shown a parameter's values", () => {
    const hidden = new Set(["password"]);

    it("does not count a change of its values", () => {
      expect(
        compareRunCaseData(
          copy(parameters, rows),
          {
            parameters,
            rows: [rows[0], row(1, { username: "bob", password: "changed" })],
          },
          hidden
        )
      ).toBeNull();
    });

    it("still counts a change of another parameter's values", () => {
      const difference = compareRunCaseData(
        copy(parameters, rows),
        {
          parameters,
          rows: [rows[0], row(1, { username: "bobby", password: "changed" })],
        },
        hidden
      );
      expect(difference?.rowValuesChanged).toBe(true);
    });

    it("does not count a change of its default value", () => {
      const stored = copy(
        [parameters[0], parameter("password", { defaultValue: "old" })],
        rows
      );
      const now = {
        parameters: [
          parameters[0],
          parameter("password", { defaultValue: "new" }),
        ],
        rows,
      };
      expect(compareRunCaseData(stored, now, hidden)).toBeNull();
      expect(compareRunCaseData(stored, now)?.parametersChanged).toEqual([
        "password",
      ]);
    });

    it.each([
      ["type", { type: "INTEGER" }],
      ["required", { required: true }],
      ["sensitive", { sensitive: true }],
      ["allowedValuesJson", { allowedValuesJson: ["a", "b"] }],
    ])("still names it when its %s changed", (_property, change) => {
      const difference = compareRunCaseData(
        copy(parameters, rows),
        { parameters: [parameters[0], parameter("password", change)], rows },
        hidden
      );
      expect(difference?.parametersChanged).toEqual(["password"]);
    });
  });
});
