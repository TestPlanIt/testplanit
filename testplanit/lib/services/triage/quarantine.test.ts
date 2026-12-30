import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from "kysely";
import { describe, expect, it, vi } from "vitest";
import { hasPassStreak, releaseRecoveredQuarantines } from "./quarantine";

describe("hasPassStreak", () => {
  it("needs the configured number of consecutive passes, newest first", () => {
    expect(hasPassStreak([true, true, true], 3)).toBe(true);
    expect(hasPassStreak([true, true, false, true], 3)).toBe(false);
    expect(hasPassStreak([true, true, true, false], 3)).toBe(true);
  });

  it("is not satisfied before enough results exist", () => {
    expect(hasPassStreak([true, true], 3)).toBe(false);
    expect(hasPassStreak([], 1)).toBe(false);
  });

  it("treats a threshold below one as one", () => {
    expect(hasPassStreak([true], 0)).toBe(true);
    expect(hasPassStreak([false], 0)).toBe(false);
  });
});

/** A `$qb` that records the SQL it is asked to run and answers in order. */
function recordingQb(results: unknown[][]) {
  const statements: string[] = [];
  const qb = new Kysely<any>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createIntrospector: (db) => new PostgresIntrospector(db),
      createQueryCompiler: () => new PostgresQueryCompiler(),
      createDriver: () =>
        new (class extends DummyDriver {
          async acquireConnection() {
            return {
              executeQuery: async (query: { sql: string }) => {
                statements.push(query.sql);
                return { rows: (results.shift() ?? []) as any[] };
              },
              streamQuery: async function* () {
                throw new Error("not used");
              },
            } as any;
          }
        })(),
    },
  });
  return { qb, statements };
}

describe("releaseRecoveredQuarantines", () => {
  it("reads the run and the pass streak from live runs only", async () => {
    const { qb, statements } = recordingQb([
      [{ id: 1, caseId: 10, createdAt: new Date("2026-10-01T00:00:00Z") }],
      [{ type: "PASSED" }, { type: "PASSED" }],
    ]);
    const remove = vi.fn(async () => ({}));
    const result = await releaseRecoveredQuarantines(
      {
        $qb: qb,
        projects: {
          findUnique: vi.fn(async () => ({
            quarantineAutoRelease: true,
            quarantineAutoReleasePasses: 2,
          })),
        },
        caseQuarantine: { delete: remove },
      } as any,
      { projectId: 7, testRunId: 5 }
    );
    expect(result.released).toEqual([{ quarantineId: 1, caseId: 10 }]);
    expect(statements).toHaveLength(2);
    for (const statement of statements) {
      expect(statement).toMatch(
        /JOIN "JUnitTestSuite" s ON s\.id = r\."testSuiteId"\s+JOIN "TestRuns" tr ON tr\.id = s\."testRunId"\s+AND tr\."isDeleted" = false/
      );
    }
  });
});
