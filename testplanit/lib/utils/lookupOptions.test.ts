import { describe, expect, it } from "vitest";
import { lookupOptions } from "./lookupOptions";

const rows = [
  { valuesJson: { code: "c1", browser: "Chrome" } },
  { valuesJson: { code: "c2", browser: "Firefox" } },
  { valuesJson: { code: "c1", browser: "" } },
];
const versions = [
  {
    parametersJson: [
      { name: "code", order: 1 },
      { name: "browser", order: 0 },
    ],
  },
];

describe("lookupOptions", () => {
  it("takes the first column, in the order the dataset declares", () => {
    expect(lookupOptions("client", { rows, versions })).toEqual([
      "Chrome",
      "Firefox",
    ]);
  });

  it("takes the column named like the parameter when there is one", () => {
    expect(lookupOptions("code", { rows, versions })).toEqual(["c1", "c2"]);
  });

  it("reads the columns from the rows of a dataset without versions", () => {
    expect(lookupOptions("client", { rows })).toEqual(["c1", "c2"]);
  });

  it("offers no masked value, and nothing without a dataset", () => {
    expect(
      lookupOptions("client", { rows: [{ valuesJson: { a: "[REDACTED]" } }] })
    ).toEqual([]);
    expect(lookupOptions("client", null)).toEqual([]);
  });
});
