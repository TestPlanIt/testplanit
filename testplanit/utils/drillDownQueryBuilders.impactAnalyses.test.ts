import { describe, expect, it } from "vitest";
import type { DrillDownContext } from "~/lib/types/reportDrillDown";
import { buildImpactAnalysesQuery } from "./drillDownQueryBuilders";

const context = (overrides: Partial<DrillDownContext>): DrillDownContext => ({
  metricId: "impactAnalysisCount",
  metricLabel: "Impact Analysis Count",
  metricValue: 3,
  reportType: "test-execution",
  mode: "project",
  projectId: 1,
  dimensions: {},
  ...overrides,
});

describe("buildImpactAnalysesQuery", () => {
  it("lists only analyses whose run is live and executed for Selection Precision", () => {
    const { where } = buildImpactAnalysesQuery(
      context({ metricId: "selectionPrecision" }),
      0,
      50
    );

    expect(where.testRun).toEqual({
      isDeleted: false,
      testCases: {
        some: { isDeleted: false, status: { isCompleted: true } },
      },
    });
  });

  it.each(["impactAnalysisCount", "affectedCasesSelected"])(
    "lists every analysis of the group for %s",
    (metricId) => {
      const { where } = buildImpactAnalysesQuery(context({ metricId }), 0, 50);

      expect(where.testRun).toBeUndefined();
      expect(where).toMatchObject({ isDeleted: false, projectId: 1 });
    }
  );
});
