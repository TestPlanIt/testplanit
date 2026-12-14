import { describe, expect, it } from "vitest";
import {
  isResultFieldMetricId,
  localizeResultFieldMetricOption,
  parseResultFieldMetricId,
  parseResultFieldNumber,
  RESULT_FIELD_AGGREGATES,
  resultFieldMetricId,
  resultFieldMetricLabel,
  summarizeResultFieldValues,
} from "./resultFieldMetrics";

describe("result field metric ids", () => {
  it("round-trips every figure", () => {
    for (const aggregate of RESULT_FIELD_AGGREGATES) {
      expect(
        parseResultFieldMetricId(resultFieldMetricId(12, aggregate))
      ).toEqual({ fieldId: 12, aggregate });
    }
  });

  it.each([
    "avgElapsedTime",
    "resultField_12",
    "resultField_12_sum",
    "resultField_0_avg",
    "resultField_-3_avg",
    "resultField_1.5_avg",
    "resultField_12_avg ",
    "xresultField_12_avg",
    "",
    null,
    undefined,
  ])("rejects %j", (id) => {
    expect(parseResultFieldMetricId(id)).toBeNull();
    expect(isResultFieldMetricId(id)).toBe(false);
  });

  it("labels a metric by its field and figure", () => {
    expect(resultFieldMetricLabel("Judge score", "avg")).toBe(
      "Avg. Judge score"
    );
    expect(resultFieldMetricLabel("Judge score", "p90")).toBe(
      "P90 Judge score"
    );
    expect(resultFieldMetricLabel("Judge score", "count")).toBe(
      "Judge score count"
    );
  });
});

describe("parseResultFieldNumber", () => {
  it.each([
    [0.91, 0.91],
    ["0.91", 0.91],
    [" 42 ", 42],
    ["-3", -3],
    [0, 0],
    ["0", 0],
    ["1e2", 100],
  ])("reads %j as %j", (stored, expected) => {
    expect(parseResultFieldNumber(stored)).toBe(expected);
  });

  it.each([
    "",
    "   ",
    "n/a",
    "12abc",
    null,
    undefined,
    true,
    NaN,
    Infinity,
    "Infinity",
    [1],
    { value: 1 },
  ])("skips %j", (stored) => {
    expect(parseResultFieldNumber(stored)).toBeNull();
  });
});

describe("summarizeResultFieldValues", () => {
  const scores = [0.9, 0.5, 0.7, 1, 0.6];

  it("averages", () => {
    expect(summarizeResultFieldValues(scores, "avg")).toBe(0.74);
    expect(summarizeResultFieldValues([0.1, 0.2], "avg")).toBe(0.15);
  });

  it("finds the minimum and maximum", () => {
    expect(summarizeResultFieldValues(scores, "min")).toBe(0.5);
    expect(summarizeResultFieldValues(scores, "max")).toBe(1);
  });

  it("takes the median of an odd and an even number of values", () => {
    expect(summarizeResultFieldValues(scores, "median")).toBe(0.7);
    expect(summarizeResultFieldValues([1, 2, 3, 4], "median")).toBe(2.5);
  });

  it("interpolates the 90th percentile", () => {
    // Sorted: 0.5 0.6 0.7 0.9 1 — position 3.6 lies between 0.9 and 1.
    expect(summarizeResultFieldValues(scores, "p90")).toBe(0.96);
    expect(
      summarizeResultFieldValues([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], "p90")
    ).toBe(9.1);
  });

  it("gives a single value for every figure but the count", () => {
    for (const aggregate of ["avg", "median", "p90", "min", "max"] as const) {
      expect(summarizeResultFieldValues([7], aggregate)).toBe(7);
    }
    expect(summarizeResultFieldValues([7], "count")).toBe(1);
  });

  it("has no figure but a count of 0 for no values", () => {
    for (const aggregate of ["avg", "median", "p90", "min", "max"] as const) {
      expect(summarizeResultFieldValues([], aggregate)).toBeNull();
    }
    expect(summarizeResultFieldValues([], "count")).toBe(0);
  });

  it("leaves the values in their order", () => {
    const values = [3, 1, 2];
    summarizeResultFieldValues(values, "median");
    summarizeResultFieldValues(values, "p90");
    expect(values).toEqual([3, 1, 2]);
  });
});

describe("localizeResultFieldMetricOption", () => {
  const t = (key: string, values?: Record<string, unknown>) =>
    `${key}(${JSON.stringify(values)})`;

  it("builds the label from the field's name and keeps the English one for the rows", () => {
    expect(
      localizeResultFieldMetricOption(
        {
          value: "resultField_7_p90",
          label: "P90 Judge score",
          resultField: { id: 7, name: "Judge score" },
          figure: "p90",
        },
        t
      )
    ).toEqual({
      value: "resultField_7_p90",
      label: 'reports.resultFieldMetrics.p90({"field":"Judge score"})',
      apiLabel: "P90 Judge score",
      resultField: { id: 7, name: "Judge score" },
      figure: "p90",
    });
  });

  it("keeps an English label that was already set apart", () => {
    expect(
      localizeResultFieldMetricOption(
        {
          value: "resultField_7_avg",
          label: "Anything",
          apiLabel: "Avg. Judge score",
          resultField: { name: "Judge score" },
        },
        t
      ).apiLabel
    ).toBe("Avg. Judge score");
  });

  it("leaves other metrics, and a result field metric without its field, as they are", () => {
    const fixed = { value: "passRate", label: "Pass Rate (%)" };
    expect(localizeResultFieldMetricOption(fixed, t)).toBe(fixed);
    const bare = { value: "resultField_7_avg", label: "resultField_7_avg" };
    expect(localizeResultFieldMetricOption(bare, t)).toBe(bare);
  });
});
