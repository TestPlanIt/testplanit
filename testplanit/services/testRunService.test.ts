import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock rawDb
const mockFindMany = vi.fn();
const mockUpdate = vi.fn();
const mockRunFindUnique = vi.fn();
const mockActionUserInProject = vi.fn();

vi.mock("~/lib/rawDb", () => ({
  rawDb: {
    testRunCases: {
      findMany: (...args: any[]) => mockFindMany(...args),
    },
    testRuns: {
      findUnique: (...args: any[]) => mockRunFindUnique(...args),
      update: (...args: any[]) => mockUpdate(...args),
    },
  },
}));

vi.mock("~/lib/auth/actionAccess", () => ({
  actionUserInProject: (...args: any[]) => mockActionUserInProject(...args),
}));

vi.mock("./testRunSearch", () => ({
  syncTestRunToElasticsearch: vi.fn().mockResolvedValue(undefined),
}));

import { updateTestRunForecast } from "./testRunService";

describe("testRunService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRunFindUnique.mockResolvedValue({ projectId: 7 });
    mockActionUserInProject.mockResolvedValue({ id: "user-1" });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("caller checks", () => {
    it("does nothing for a caller who cannot open the run's project", async () => {
      mockActionUserInProject.mockResolvedValue(null);

      await updateTestRunForecast(1);

      expect(mockRunFindUnique).toHaveBeenCalledWith({
        where: { id: 1 },
        select: { projectId: true },
      });
      expect(mockActionUserInProject).toHaveBeenCalledWith(7);
      expect(mockFindMany).not.toHaveBeenCalled();
      expect(mockUpdate).not.toHaveBeenCalled();
    });

    it("does nothing for a run that does not exist", async () => {
      mockRunFindUnique.mockResolvedValue(null);

      await updateTestRunForecast(1);

      expect(mockActionUserInProject).not.toHaveBeenCalled();
      expect(mockUpdate).not.toHaveBeenCalled();
    });

    it("ignores a run id that is not an integer", async () => {
      await updateTestRunForecast({ gt: 0 } as unknown as number);

      expect(mockRunFindUnique).not.toHaveBeenCalled();
      expect(mockUpdate).not.toHaveBeenCalled();
    });
  });

  describe("updateTestRunForecast", () => {
    it("should calculate and update forecast from test run cases", async () => {
      mockFindMany.mockResolvedValue([
        {
          id: 1,
          testRunId: 1,
          repositoryCase: {
            forecastManual: 100,
            forecastAutomated: 50,
          },
        },
        {
          id: 2,
          testRunId: 1,
          repositoryCase: {
            forecastManual: 200,
            forecastAutomated: 100,
          },
        },
      ]);
      mockUpdate.mockResolvedValue({});
      const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});

      await updateTestRunForecast(1);

      expect(mockFindMany).toHaveBeenCalledWith({
        where: { testRunId: 1, isDeleted: false },
        include: {
          repositoryCase: {
            select: {
              isDeleted: true,
              forecastManual: true,
              forecastAutomated: true,
            },
          },
        },
      });
      expect(mockUpdate).toHaveBeenCalledWith({
        where: { id: 1 },
        data: {
          forecastManual: 300, // 100 + 200
          forecastAutomated: 150, // 50 + 100
        },
      });

      consoleSpy.mockRestore();
    });

    it("should treat null forecasts as 0", async () => {
      mockFindMany.mockResolvedValue([
        {
          id: 1,
          testRunId: 1,
          repositoryCase: {
            forecastManual: null,
            forecastAutomated: 50,
          },
        },
        {
          id: 2,
          testRunId: 1,
          repositoryCase: {
            forecastManual: 100,
            forecastAutomated: null,
          },
        },
      ]);
      mockUpdate.mockResolvedValue({});
      const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});

      await updateTestRunForecast(1);

      expect(mockUpdate).toHaveBeenCalledWith({
        where: { id: 1 },
        data: {
          forecastManual: 100, // 0 + 100
          forecastAutomated: 50, // 50 + 0
        },
      });

      consoleSpy.mockRestore();
    });

    it("should handle cases with no repository case", async () => {
      mockFindMany.mockResolvedValue([
        {
          id: 1,
          testRunId: 1,
          repositoryCase: null,
        },
        {
          id: 2,
          testRunId: 1,
          repositoryCase: {
            forecastManual: 100,
            forecastAutomated: 50,
          },
        },
      ]);
      mockUpdate.mockResolvedValue({});
      const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});

      await updateTestRunForecast(1);

      expect(mockUpdate).toHaveBeenCalledWith({
        where: { id: 1 },
        data: {
          forecastManual: 100,
          forecastAutomated: 50,
        },
      });

      consoleSpy.mockRestore();
    });

    it("should exclude soft-deleted repository cases from the forecast", async () => {
      mockFindMany.mockResolvedValue([
        {
          id: 1,
          testRunId: 1,
          repositoryCase: {
            isDeleted: false,
            forecastManual: 100,
            forecastAutomated: 50,
          },
        },
        {
          id: 2,
          testRunId: 1,
          // Soft-deleted repository case — must not contribute to the total.
          repositoryCase: {
            isDeleted: true,
            forecastManual: 999,
            forecastAutomated: 999,
          },
        },
      ]);
      mockUpdate.mockResolvedValue({});
      const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});

      await updateTestRunForecast(1);

      expect(mockUpdate).toHaveBeenCalledWith({
        where: { id: 1 },
        data: {
          forecastManual: 100, // only the live case counts
          forecastAutomated: 50,
        },
      });

      consoleSpy.mockRestore();
    });

    it("should handle empty test run cases", async () => {
      mockFindMany.mockResolvedValue([]);
      mockUpdate.mockResolvedValue({});
      const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});

      await updateTestRunForecast(1);

      expect(mockUpdate).toHaveBeenCalledWith({
        where: { id: 1 },
        data: {
          forecastManual: 0,
          forecastAutomated: 0,
        },
      });

      consoleSpy.mockRestore();
    });

    it("should log success message", async () => {
      mockFindMany.mockResolvedValue([
        {
          id: 1,
          testRunId: 1,
          repositoryCase: {
            forecastManual: 100,
            forecastAutomated: 50,
          },
        },
      ]);
      mockUpdate.mockResolvedValue({});
      const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});

      await updateTestRunForecast(42);

      expect(consoleSpy).toHaveBeenCalledWith(
        "Updated forecast for TestRun 42 to forecastManual=100, forecastAutomated=50"
      );

      consoleSpy.mockRestore();
    });

    it("should handle database errors gracefully", async () => {
      mockFindMany.mockRejectedValue(new Error("Database error"));
      const consoleSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});

      await updateTestRunForecast(1);

      expect(consoleSpy).toHaveBeenCalledWith(
        "Error updating forecast for TestRun %s:",
        1,
        expect.any(Error)
      );
      expect(mockUpdate).not.toHaveBeenCalled();

      consoleSpy.mockRestore();
    });

    it("should handle update errors gracefully", async () => {
      mockFindMany.mockResolvedValue([]);
      mockUpdate.mockRejectedValue(new Error("Update failed"));
      const consoleSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});

      await updateTestRunForecast(1);

      expect(consoleSpy).toHaveBeenCalledWith(
        "Error updating forecast for TestRun %s:",
        1,
        expect.any(Error)
      );

      consoleSpy.mockRestore();
    });

    it("should handle decimal forecast values", async () => {
      mockFindMany.mockResolvedValue([
        {
          id: 1,
          testRunId: 1,
          repositoryCase: {
            forecastManual: 10.5,
            forecastAutomated: 20.25,
          },
        },
        {
          id: 2,
          testRunId: 1,
          repositoryCase: {
            forecastManual: 5.5,
            forecastAutomated: 9.75,
          },
        },
      ]);
      mockUpdate.mockResolvedValue({});
      const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});

      await updateTestRunForecast(1);

      expect(mockUpdate).toHaveBeenCalledWith({
        where: { id: 1 },
        data: {
          forecastManual: 16, // 10.5 + 5.5
          forecastAutomated: 30, // 20.25 + 9.75
        },
      });

      consoleSpy.mockRestore();
    });

    it("should handle large number of test run cases", async () => {
      const cases = Array.from({ length: 100 }, (_, i) => ({
        id: i + 1,
        testRunId: 1,
        repositoryCase: {
          forecastManual: 10,
          forecastAutomated: 5,
        },
      }));
      mockFindMany.mockResolvedValue(cases);
      mockUpdate.mockResolvedValue({});
      const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});

      await updateTestRunForecast(1);

      expect(mockUpdate).toHaveBeenCalledWith({
        where: { id: 1 },
        data: {
          forecastManual: 1000, // 100 * 10
          forecastAutomated: 500, // 100 * 5
        },
      });

      consoleSpy.mockRestore();
    });
  });
});
