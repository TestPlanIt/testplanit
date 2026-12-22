import { describe, expect, it } from "vitest";
import {
  formatNumberMetric,
  isRatioMetric,
  isTotalMetric,
  METRIC_UNITS,
  metricUnit,
} from "./metricUnits";

describe("metricUnits", () => {
  it("maps durations to seconds, rates to percent, dates to date", () => {
    expect(metricUnit("avgElapsedTime")).toBe("seconds");
    expect(metricUnit("totalElapsedTime")).toBe("seconds");
    expect(metricUnit("averageElapsed")).toBe("seconds");
    expect(metricUnit("averageDuration")).toBe("seconds");
    expect(metricUnit("totalDuration")).toBe("seconds");
    expect(metricUnit("passRate")).toBe("percent");
    expect(metricUnit("automationRate")).toBe("percent");
    expect(metricUnit("milestoneCompletion")).toBe("percent");
    expect(metricUnit("percentReady")).toBe("percent");
    expect(metricUnit("lastActiveDate")).toBe("date");
    expect(metricUnit("executionCount")).toBe("count");
    expect(metricUnit("testResultCount")).toBe("count");
  });

  it("returns undefined for unmapped ids so heuristics can classify custom presets", () => {
    expect(metricUnit("someCustomMetric")).toBeUndefined();
  });

  it("takes a result field metric's unit from its figure", () => {
    for (const figure of ["avg", "median", "p90", "min", "max"]) {
      expect(metricUnit(`resultField_12_${figure}`)).toBe("number");
    }
    expect(metricUnit("resultField_12_count")).toBe("count");
    expect(metricUnit("resultField_12_sum")).toBeUndefined();
  });

  it("formats a number metric with up to three decimals, and no value as a dash", () => {
    expect(formatNumberMetric(0.74123, "en-US")).toBe("0.741");
    expect(formatNumberMetric(12, "en-US")).toBe("12");
    expect(formatNumberMetric(1234.5, "en-US")).toBe("1,234.5");
    expect(formatNumberMetric(1234.5, "de-DE")).toBe("1.234,5");
    expect(formatNumberMetric(0, "en-US")).toBe("0");
    expect(formatNumberMetric(null, "en-US")).toBe("\u2014");
    expect(formatNumberMetric(undefined, "en-US")).toBe("\u2014");
    expect(formatNumberMetric(NaN, "en-US")).toBe("\u2014");
    expect(formatNumberMetric("0.5", "en-US")).toBe("\u2014");
  });

  it("readiness count metrics stay counts even though their ids look status-like", () => {
    // "passed"/"failed" contain no unit hints — the map is what keeps them
    // from ever being misclassified by a label heuristic.
    for (const id of ["passed", "failed", "inProgress", "notRun"]) {
      expect(METRIC_UNITS[id]).toBe("count");
    }
  });

  it("tells totals from averages, rates, dates and spans", () => {
    const totals = Object.keys(METRIC_UNITS).filter(isTotalMetric);
    expect(totals).toEqual(
      expect.arrayContaining(["testRunCount", "totalElapsedTime", "totalCost"])
    );
    expect(
      totals.filter((id) => /avg|average|rate|date|span/i.test(id))
    ).toEqual([]);
    expect(isTotalMetric("resultField_7_count")).toBe(true);
    expect(isTotalMetric("resultField_7_avg")).toBe(false);
  });

  it("tells rates and averages per case from everything else", () => {
    expect(Object.keys(METRIC_UNITS).filter(isRatioMetric).sort()).toEqual([
      "automationRate",
      "averageSteps",
      "avgStepsPerCase",
      "milestoneCompletion",
      "passRate",
      "percentReady",
      "selectionPrecision",
      "successRate",
    ]);
  });
});
