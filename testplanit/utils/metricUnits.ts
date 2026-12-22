/**
 * Single source of truth for each report metric's value unit. Rendering
 * (table cells, charts, CSV) consults this map FIRST and only falls back to
 * the historical id/label heuristics for ids not listed here — so renaming
 * or adding a metric cannot silently change how its values are formatted.
 *
 * Units:
 * - "count":   plain integer
 * - "seconds": duration expressed in seconds (the server-side contract for
 *              ALL durations — TestRunResults.elapsed, JUnitTestResult.time,
 *              and Sessions.elapsed are seconds, and report routes emit
 *              seconds unscaled)
 * - "percent": 0–100 rate; null means "no population" and renders "—"
 * - "date":    a timestamp
 * - "currency": a USD dollar amount (LLM provider costs are priced in USD;
 *              local models record 0)
 * - "number":  a plain number that may have decimals, such as a figure of a
 *              number result field; null means "no value" and renders "—"
 */
import { parseResultFieldMetricId } from "./resultFieldMetrics";

export type MetricUnit =
  "count" | "seconds" | "percent" | "date" | "currency" | "number";

export const METRIC_UNITS: Record<string, MetricUnit> = {
  // test-execution
  testResults: "count",
  testResultCount: "count",
  passRate: "percent",
  impactAnalysisCount: "count",
  affectedCasesSelected: "count",
  selectionPrecision: "percent",
  avgElapsed: "seconds",
  avgElapsedTime: "seconds",
  sumElapsed: "seconds",
  totalElapsedTime: "seconds",
  testRuns: "count",
  testRunCount: "count",
  testCases: "count",
  testCaseCount: "count",
  // user-engagement
  executionCount: "count",
  createdCaseCount: "count",
  sessionResultCount: "count",
  averageElapsed: "seconds",
  lastActiveDate: "date",
  // repository-stats / automation-trends
  automatedCount: "count",
  manualCount: "count",
  totalCount: "count",
  totalSteps: "count",
  averageSteps: "count",
  avgStepsPerCase: "count",
  automationRate: "percent",
  firstCaseCreated: "date",
  lastCaseCreated: "date",
  // Days between a group's earliest and latest case, as a plain number.
  caseCreationSpan: "count",
  // issue-tracking
  issues: "count",
  issueCount: "count",
  linkedCaseCount: "count",
  // session-analysis
  sessionCount: "count",
  activeSessions: "count",
  averageDuration: "seconds",
  totalDuration: "seconds",
  // project-health
  milestoneCompletion: "percent",
  totalMilestones: "count",
  activeMilestones: "count",
  // llm-usage
  llmCallCount: "count",
  promptTokens: "count",
  completionTokens: "count",
  totalTokens: "count",
  totalCost: "currency",
  avgLatency: "seconds",
  successRate: "percent",
  errorCount: "count",
  // milestone-readiness
  percentReady: "percent",
  passed: "count",
  failed: "count",
  inProgress: "count",
  notRun: "count",
  uncovered: "count",
  totalIssues: "count",
};

export function metricUnit(metricId: string): MetricUnit | undefined {
  // Result field metrics are generated per field, so their unit comes from
  // the figure in the id and never from the field's name.
  const resultField = parseResultFieldMetricId(metricId);
  if (resultField) {
    return resultField.aggregate === "count" ? "count" : "number";
  }
  return METRIC_UNITS[metricId];
}

/** Metrics whose values are averages, so they do not add up. */
export const AVERAGE_METRICS = new Set([
  "avgElapsed",
  "avgElapsedTime",
  "averageElapsed",
  "averageSteps",
  "avgStepsPerCase",
  "averageDuration",
  "avgLatency",
]);

/** Days between two moments: the spans of a group's rows do not add up. */
export const SPAN_METRICS = new Set(["caseCreationSpan"]);

/**
 * Rates, and averages per case. The rows of a group rest on different numbers
 * of records, so the group's value is counted again from its records.
 */
export function isRatioMetric(metricId: string): boolean {
  return (
    metricUnit(metricId) === "percent" ||
    metricId === "averageSteps" ||
    metricId === "avgStepsPerCase"
  );
}

/** Whether a group's value is the total of its records: counts and sums. */
export function isTotalMetric(metricId: string): boolean {
  const unit = metricUnit(metricId);
  return (
    (unit === "count" || unit === "seconds" || unit === "currency") &&
    !AVERAGE_METRICS.has(metricId) &&
    !SPAN_METRICS.has(metricId)
  );
}

/** How many decimals a "number" metric shows on screen. */
export const NUMBER_METRIC_MAX_FRACTION_DIGITS = 3;

/** A "number" metric's value for display; "—" when there is none. */
export function formatNumberMetric(value: unknown, locale?: string): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "\u2014";
  return value.toLocaleString(locale, {
    maximumFractionDigits: NUMBER_METRIC_MAX_FRACTION_DIGITS,
  });
}
