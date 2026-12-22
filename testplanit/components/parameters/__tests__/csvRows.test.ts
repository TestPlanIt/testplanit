import { describe, expect, it } from "vitest";
import {
  autoMapCsvHeaders,
  csvProblems,
  csvProblemsFromResponse,
  parseCsvText,
} from "../csvRows";

const parameters = [
  { name: "user", type: "STRING" as const, required: true },
  {
    name: "mode",
    type: "SELECT" as const,
    required: false,
    allowedValuesJson: ["a", "b"],
  },
  { name: "count", type: "INTEGER" as const, required: false },
  { name: "active", type: "BOOLEAN" as const, required: false },
];

describe("parseCsvText", () => {
  it("reads the column names from the header line, not from the first row", () => {
    const { headers, rows } = parseCsvText(" user , mode,\nalice\n\n ,\nbob,b");
    expect(headers).toEqual(["user", "mode"]);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ user: "bob", mode: "b" });
  });

  it("reads tab-separated text", () => {
    expect(parseCsvText("user\tmode\nalice\ta")).toEqual({
      headers: ["user", "mode"],
      rows: [{ user: "alice", mode: "a" }],
    });
  });

  it("keeps the header of a file without rows", () => {
    expect(parseCsvText("user,mode\n")).toEqual({
      headers: ["user", "mode"],
      rows: [],
    });
  });
});

describe("autoMapCsvHeaders", () => {
  it("ignores case, skips the rest and takes a label column", () => {
    expect(autoMapCsvHeaders(["USER", "Label", "other"], parameters)).toEqual({
      USER: "user",
      Label: "__label__",
      other: "__skip__",
    });
  });

  it("keeps the order of the file", () => {
    expect(
      Object.keys(autoMapCsvHeaders(["label", "USER", "mode"], parameters))
    ).toEqual(["label", "USER", "mode"]);
  });

  it("prefers an exact match, and gives a parameter one column", () => {
    expect(autoMapCsvHeaders(["User", "user"], [{ name: "user" }])).toEqual({
      User: "__skip__",
      user: "user",
    });
    expect(
      autoMapCsvHeaders(["User", "user"], [{ name: "user" }, { name: "User" }])
    ).toEqual({ User: "User", user: "user" });
  });

  it("maps a label column to the parameter of that name when there is one", () => {
    expect(autoMapCsvHeaders(["label"], [{ name: "label" }])).toEqual({
      label: "label",
    });
  });
});

describe("csvProblems", () => {
  const mapping = { u: "user", m: "mode", c: "count", a: "active" };

  it("accepts empty cells of parameters that are not required", () => {
    expect(
      csvProblems([{ u: "alice", m: "", c: "", a: "" }], mapping, parameters)
    ).toEqual([]);
  });

  it("names the row, the parameter and the reason of each refused cell", () => {
    expect(
      csvProblems(
        [
          { u: "alice", m: "a", c: "1", a: "true" },
          { u: "", m: "z", c: "1.5", a: "maybe" },
        ],
        mapping,
        parameters
      )
    ).toEqual([
      { row: 2, field: "@user", problem: "required" },
      { row: 2, field: "@mode", problem: "select" },
      { row: 2, field: "@count", problem: "integer" },
      { row: 2, field: "@active", problem: "invalid" },
    ]);
  });
});

describe("csvProblemsFromResponse", () => {
  it("reads the server's list, and nothing from another answer", () => {
    expect(
      csvProblemsFromResponse({
        errors: [{ rowIndex: 4, issues: [{ path: ["mode"], message: "No" }] }],
      })
    ).toEqual([{ row: 5, field: "@mode", message: "No" }]);
    expect(csvProblemsFromResponse({ error: "x" })).toEqual([]);
    expect(csvProblemsFromResponse(null)).toEqual([]);
  });
});
