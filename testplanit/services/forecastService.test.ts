import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock the raw DB client used by forecastService.
const repoFindUnique = vi.fn();
const repoFindMany = vi.fn();
const repoUpdate = vi.fn();
const trcFindMany = vi.fn();
const trrFindMany = vi.fn();
const junitFindMany = vi.fn();
const runsFindUnique = vi.fn();
const runsUpdate = vi.fn();

vi.mock("../lib/rawDb", () => ({
  rawDb: {
    repositoryCases: {
      findUnique: (...a: any[]) => repoFindUnique(...a),
      findMany: (...a: any[]) => repoFindMany(...a),
      update: (...a: any[]) => repoUpdate(...a),
    },
    testRunCases: { findMany: (...a: any[]) => trcFindMany(...a) },
    testRunResults: { findMany: (...a: any[]) => trrFindMany(...a) },
    jUnitTestResult: { findMany: (...a: any[]) => junitFindMany(...a) },
    testRuns: {
      findUnique: (...a: any[]) => runsFindUnique(...a),
      update: (...a: any[]) => runsUpdate(...a),
    },
  },
}));

import {
  updateRepositoryCaseForecast,
  updateTestRunForecast,
} from "./forecastService";

describe("forecastService — soft-deleted cases are ignored", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("updateRepositoryCaseForecast", () => {
    it("filters soft-deleted cases out of the group and never writes their forecasts", async () => {
      // Seed case 1 is linked to case 2 (which is soft-deleted in the DB).
      repoFindUnique.mockResolvedValue({
        id: 1,
        source: "MANUAL",
        linksFrom: [{ caseBId: 2 }],
        linksTo: [],
      });

      // repositoryCases.findMany is used twice: (a) the group fetch with a
      // `source` selection, (b) the current-forecasts fetch keyed by id.
      repoFindMany.mockImplementation((arg: any) => {
        if (arg?.select?.source) {
          // allCases: the DB returns only the live case (2 is soft-deleted).
          return Promise.resolve([{ id: 1, source: "MANUAL" }]);
        }
        // currentForecasts (keyed off liveCaseIds).
        return Promise.resolve([
          { id: 1, forecastManual: null, forecastAutomated: null },
        ]);
      });

      trcFindMany.mockResolvedValue([]); // no manual results, no affected runs
      junitFindMany.mockResolvedValue([]); // no automated results either
      repoUpdate.mockResolvedValue({});

      await updateRepositoryCaseForecast(1, { skipTestRunUpdate: true });

      // The group query must exclude soft-deleted cases.
      const allCasesCall = repoFindMany.mock.calls.find(
        (c) => c[0]?.select?.source
      );
      expect(allCasesCall?.[0].where).toEqual({
        id: { in: [1, 2] },
        isDeleted: false,
      });

      // Forecast writes are scoped to the live case ids only — case 2 is gone.
      const currentForecastsCall = repoFindMany.mock.calls.find(
        (c) => c[0]?.select?.forecastManual && c[0]?.select?.id
      );
      expect(currentForecastsCall?.[0].where).toEqual({ id: { in: [1] } });

      // The soft-deleted case 2 must never be updated.
      const updatedIds = repoUpdate.mock.calls.map((c) => c[0]?.where?.id);
      expect(updatedIds).not.toContain(2);
    });
  });

  describe("updateRepositoryCaseForecast — HYBRID cases (MANUAL source, automated results attached)", () => {
    it("averages JUnitTestResult durations even when the case's source is MANUAL", async () => {
      repoFindUnique.mockResolvedValue({
        id: 1,
        source: "MANUAL",
        linksFrom: [],
        linksTo: [],
      });

      repoFindMany.mockImplementation((arg: any) => {
        if (arg?.select?.source) {
          return Promise.resolve([{ id: 1, source: "MANUAL" }]);
        }
        return Promise.resolve([
          { id: 1, forecastManual: null, forecastAutomated: null },
        ]);
      });

      trcFindMany.mockResolvedValue([]); // no manual TestRunResults
      junitFindMany.mockResolvedValue([{ time: 50 }, { time: 60 }]);
      repoUpdate.mockResolvedValue({});

      await updateRepositoryCaseForecast(1, { skipTestRunUpdate: true });

      // JUnitTestResult must be queried for the MANUAL-source case, not skipped.
      expect(junitFindMany).toHaveBeenCalledWith({
        where: {
          repositoryCaseId: { in: [1] },
          time: { gt: 0 },
          testSuite: { testRun: { isDeleted: false } },
        },
        select: { time: true },
      });

      expect(repoUpdate).toHaveBeenCalledWith({
        where: { id: 1 },
        data: { forecastManual: null, forecastAutomated: 55 },
      });
    });
  });

  describe("updateRepositoryCaseForecast — deleted test runs", () => {
    it("averages manual and automated durations of live runs only", async () => {
      repoFindUnique.mockResolvedValue({
        id: 1,
        source: "MANUAL",
        linksFrom: [],
        linksTo: [],
      });
      repoFindMany.mockImplementation((arg: any) =>
        Promise.resolve(
          arg?.select?.source
            ? [{ id: 1, source: "MANUAL" }]
            : [{ id: 1, forecastManual: null, forecastAutomated: null }]
        )
      );
      // One run case and one automated result in a live run, one of each in
      // a deleted run; the deleted ones come back only without the filter.
      trcFindMany.mockImplementation((arg: any) =>
        Promise.resolve(
          arg.where.testRun?.isDeleted === false
            ? [{ id: 11 }]
            : [{ id: 11 }, { id: 12 }]
        )
      );
      trrFindMany.mockImplementation((arg: any) =>
        Promise.resolve(
          arg.where.testRunCaseId.in.map((id: number) => ({
            elapsed: id === 11 ? 100 : 900,
          }))
        )
      );
      junitFindMany.mockImplementation((arg: any) =>
        Promise.resolve(
          arg.where.testSuite?.testRun?.isDeleted === false
            ? [{ time: 5 }]
            : [{ time: 5 }, { time: 45 }]
        )
      );
      repoUpdate.mockResolvedValue({});

      await updateRepositoryCaseForecast(1, { skipTestRunUpdate: true });

      expect(trcFindMany).toHaveBeenCalledWith({
        where: {
          repositoryCaseId: { in: [1] },
          testRun: { isDeleted: false },
        },
        select: { id: true },
      });
      expect(repoUpdate).toHaveBeenCalledWith({
        where: { id: 1 },
        data: { forecastManual: 100, forecastAutomated: 5 },
      });
    });
  });

  describe("updateTestRunForecast", () => {
    it("excludes soft-deleted memberships and soft-deleted repository cases from the run total", async () => {
      // Two untested cases in the run; the DB will only return the live one
      // from the forecast-sum query (case 2's repository case is deleted).
      trcFindMany.mockResolvedValue([
        { repositoryCaseId: 1, status: null },
        { repositoryCaseId: 2, status: null },
      ]);
      repoFindMany.mockResolvedValue([
        { forecastManual: 100, forecastAutomated: 50 },
      ]);
      runsFindUnique.mockResolvedValue({
        forecastManual: null,
        forecastAutomated: null,
      });
      runsUpdate.mockResolvedValue({});

      // Pre-seed alreadyRefreshedCaseIds so the function skips the per-case
      // refresh recursion and goes straight to the run-sum logic.
      await updateTestRunForecast(7, {
        alreadyRefreshedCaseIds: new Set([1, 2]),
      });

      // The run-membership query must exclude soft-deleted memberships.
      expect(trcFindMany.mock.calls[0][0].where).toEqual({
        testRunId: 7,
        isDeleted: false,
      });

      // The forecast-sum query must exclude soft-deleted repository cases.
      const sumCall = repoFindMany.mock.calls.find(
        (c) => c[0]?.select?.forecastManual && !c[0]?.select?.id
      );
      expect(sumCall?.[0].where).toEqual({
        id: { in: [1, 2] },
        isDeleted: false,
      });

      // Only the live case's forecast (100/50) lands on the run.
      expect(runsUpdate).toHaveBeenCalledWith({
        where: { id: 7 },
        data: { forecastManual: 100, forecastAutomated: 50 },
      });
    });

    it("counts a case holding the Untested status and leaves out a case with a result", async () => {
      trcFindMany.mockResolvedValue([
        { repositoryCaseId: 1, status: null },
        { repositoryCaseId: 2, status: { systemName: "untested" } },
        { repositoryCaseId: 3, status: { systemName: "passed" } },
      ]);
      repoFindMany.mockResolvedValue([
        { forecastManual: 100, forecastAutomated: null },
        { forecastManual: 40, forecastAutomated: null },
      ]);
      runsFindUnique.mockResolvedValue({
        forecastManual: null,
        forecastAutomated: null,
      });
      runsUpdate.mockResolvedValue({});

      await updateTestRunForecast(7, {
        alreadyRefreshedCaseIds: new Set([1, 2, 3]),
      });

      const sumCall = repoFindMany.mock.calls.find(
        (c) => c[0]?.select?.forecastManual && !c[0]?.select?.id
      );
      expect(sumCall?.[0].where).toEqual({
        id: { in: [1, 2] },
        isDeleted: false,
      });
      expect(runsUpdate).toHaveBeenCalledWith({
        where: { id: 7 },
        data: { forecastManual: 140, forecastAutomated: null },
      });
    });

    // The memberships are read a second time once a case forecast has been
    // refreshed. That read used to drop the filter, so the cases removed from
    // the run came back into its total.
    it("keeps removed cases out of the membership refetch after a case refresh", async () => {
      trcFindMany.mockImplementation((arg: any) =>
        Promise.resolve(
          arg?.where?.testRunId === 7
            ? [{ repositoryCaseId: 1, status: null }]
            : []
        )
      );
      repoFindUnique.mockResolvedValue({
        id: 1,
        source: "MANUAL",
        linksFrom: [],
        linksTo: [],
      });
      repoFindMany.mockImplementation((arg: any) => {
        if (arg?.select?.source) {
          return Promise.resolve([{ id: 1, source: "MANUAL" }]);
        }
        if (arg?.select?.id) {
          return Promise.resolve([
            { id: 1, forecastManual: null, forecastAutomated: null },
          ]);
        }
        return Promise.resolve([{ forecastManual: 100, forecastAutomated: 0 }]);
      });
      trrFindMany.mockResolvedValue([]);
      junitFindMany.mockResolvedValue([]);
      repoUpdate.mockResolvedValue({});
      runsFindUnique.mockResolvedValue({
        forecastManual: null,
        forecastAutomated: null,
      });
      runsUpdate.mockResolvedValue({});

      await updateTestRunForecast(7);

      const membershipReads = trcFindMany.mock.calls
        .map((call) => call[0]?.where)
        .filter((where) => where?.testRunId === 7);
      expect(membershipReads).toHaveLength(2);
      for (const where of membershipReads) {
        expect(where).toEqual({ testRunId: 7, isDeleted: false });
      }
    });
  });
});
