import { describe, expect, it, vi } from "vitest";
import {
  clearAutomationImportCaches,
  importAutomationRunTests,
} from "./automationImports";

describe("automationImports", () => {
  describe("clearAutomationImportCaches", () => {
    it("should be a function", () => {
      expect(typeof clearAutomationImportCaches).toBe("function");
    });

    it("should not throw when called", () => {
      expect(() => clearAutomationImportCaches()).not.toThrow();
    });

    it("should be idempotent (can be called multiple times)", () => {
      expect(() => {
        clearAutomationImportCaches();
        clearAutomationImportCaches();
        clearAutomationImportCaches();
      }).not.toThrow();
    });
  });
});

describe("importAutomationRunTests — run case status", () => {
  const UNTESTED = { id: 1, name: "Untested", systemName: "untested" };
  const PASSED = { id: 2, name: "Passed", systemName: "passed" };

  /** Imports one automated test per row and returns what was written. */
  async function importRows(
    rows: Array<{ status_id: number; status: string }>
  ) {
    const upserts: any[] = [];
    const results: any[] = [];
    const tx = {
      status: {
        findUnique: vi.fn(async ({ where }: any) =>
          where.id === PASSED.id ? { ...PASSED, isSuccess: true } : null
        ),
        // Nothing matches by name; the lookup then falls back to Untested.
        findFirst: vi.fn(async ({ where }: any) =>
          where.systemName?.equals === "untested" ? UNTESTED : null
        ),
      },
      testRunCases: {
        upsert: vi.fn(async (args: any) => {
          upserts.push(args);
          return { id: 500 + upserts.length };
        }),
      },
      jUnitTestResult: {
        create: vi.fn(async (args: any) => {
          results.push(args.data);
          return { id: 900 + results.length };
        }),
      },
    };
    // Runs the import's own transaction; the suite-stats step after it is
    // raw SQL and is left out.
    const db = {
      $transaction: vi
        .fn()
        .mockImplementationOnce((fn: any) => fn(tx))
        .mockResolvedValue(undefined),
    };

    await importAutomationRunTests(
      db as never,
      {} as never,
      new Map([
        [
          "automation_run_tests",
          rows.map((row, index) => ({
            id: 100 + index,
            run_id: 10,
            project_id: 1,
            case_id: 20 + index,
            name: `test ${index}`,
            ...row,
          })),
        ],
      ]),
      new Map(),
      new Map([[10, 1000]]),
      new Map([[10, 3000]]),
      new Map(),
      new Map([[10, 7]]),
      new Map([[10, 1]]),
      new Map([[7, new Map(rows.map((_, index) => [20 + index, 40 + index]))]]),
      // Testmo status 1 maps to Passed; 99 maps to nothing.
      new Map([[1, PASSED.id]]),
      new Map(),
      "importer",
      { activityLog: [], entityProgress: {}, processedCount: 0 } as never,
      vi.fn(),
      { chunkSize: 100 }
    );
    return { upserts, results };
  }

  it("records no status, and leaves the case not completed, when the result falls back to Untested", async () => {
    clearAutomationImportCaches();
    const { upserts, results } = await importRows([
      { status_id: 99, status: "weird" },
      { status_id: 1, status: "passed" },
    ]);

    expect(upserts[0].create).toMatchObject({
      statusId: undefined,
      isCompleted: false,
      completedAt: null,
    });
    expect(results[0].statusId).toBeUndefined();
    expect(upserts[1].create).toMatchObject({
      statusId: PASSED.id,
      isCompleted: true,
    });
    expect(results[1].statusId).toBe(PASSED.id);
  });
});
