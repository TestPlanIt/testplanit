import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from "kysely";
import { describe, expect, it, vi } from "vitest";
import {
  countFlips,
  formatVerdicts,
  getCaseVerdictHistory,
  groupByFingerprint,
  isFlakyCandidate,
  recomputeRunSignatureStats,
  recomputeSignatureStats,
  signatureTitle,
  triageProjectFailures,
  triageRunFailures,
  type UntriagedFailureRow,
} from "./signatures";

const row = (over: Partial<UntriagedFailureRow>): UntriagedFailureRow => ({
  id: 1,
  message: null,
  content: null,
  systemErr: null,
  repositoryCaseId: 10,
  executedAt: null,
  createdAt: new Date("2026-10-01T00:00:00Z"),
  repositoryCase: { name: "Login works" },
  ...over,
});

describe("groupByFingerprint", () => {
  it("groups rows with the same fingerprint and tracks first/last seen", () => {
    const rows = [
      row({
        id: 1,
        message: "Error: boom 1",
        executedAt: new Date("2026-10-02T00:00:00Z"),
      }),
      row({
        id: 2,
        message: "Error: boom 2",
        executedAt: new Date("2026-10-05T00:00:00Z"),
      }),
      row({
        id: 3,
        message: "TimeoutError: slow",
        executedAt: new Date("2026-10-03T00:00:00Z"),
      }),
    ];
    const groups = [...groupByFingerprint(rows).values()];
    expect(groups).toHaveLength(2);
    const boom = groups.find((g) => g.fingerprint.exceptionType === "Error")!;
    expect(boom.rows.map((r) => r.id)).toEqual([1, 2]);
    expect(boom.firstSeenAt.toISOString()).toBe("2026-10-02T00:00:00.000Z");
    expect(boom.lastSeenAt.toISOString()).toBe("2026-10-05T00:00:00.000Z");
  });

  it("falls back to createdAt when executedAt is missing", () => {
    const groups = [
      ...groupByFingerprint([row({ message: "Error: x" })]).values(),
    ];
    expect(groups[0].firstSeenAt.toISOString()).toBe(
      "2026-10-01T00:00:00.000Z"
    );
  });

  it("keeps detail-less failures of different cases apart", () => {
    const groups = groupByFingerprint([
      row({ id: 1, repositoryCaseId: 10 }),
      row({ id: 2, repositoryCaseId: 11 }),
    ]);
    expect(groups.size).toBe(2);
  });
});

describe("signatureTitle", () => {
  it("uses the fingerprint title when there is one", () => {
    const [group] = [
      ...groupByFingerprint([row({ message: "Error: boom" })]).values(),
    ];
    expect(signatureTitle(group.fingerprint, group.rows)).toBe("Error: boom");
  });

  it("names a detail-less signature after its case", () => {
    const [group] = [...groupByFingerprint([row({})]).values()];
    expect(signatureTitle(group.fingerprint, group.rows)).toBe("Login works");
  });
});

describe("flaky heuristic", () => {
  it("counts pass/fail transitions", () => {
    expect(countFlips([])).toBe(0);
    expect(countFlips([false, false, false])).toBe(0);
    expect(countFlips([false, true, false, true])).toBe(3);
  });

  it("needs at least half the sampled cases to flip twice", () => {
    const flaky = [false, true, false, true, true];
    const steady = [false, false, false, false];
    expect(isFlakyCandidate([flaky])).toBe(true);
    expect(isFlakyCandidate([steady])).toBe(false);
    expect(isFlakyCandidate([flaky, steady])).toBe(true);
    expect(isFlakyCandidate([flaky, steady, steady])).toBe(false);
  });

  it("ignores cases with fewer than three verdicts", () => {
    expect(isFlakyCandidate([[false, true]])).toBe(false);
    expect(isFlakyCandidate([])).toBe(false);
  });

  it("renders verdicts newest first", () => {
    expect(formatVerdicts([false, true, true])).toBe("F P P");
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

const LIVE_RUN_JOIN =
  /JOIN "JUnitTestSuite" ts ON ts\.id = r\."testSuiteId"\s+JOIN "TestRuns" tr ON tr\.id = ts\."testRunId"\s+AND tr\."isDeleted" = false/;

describe("results of deleted runs", () => {
  it("are left out of the counters, which fall to zero without live results", async () => {
    const { qb, statements } = recordingQb([[], []]);
    const update = vi.fn(async () => ({}));
    await recomputeSignatureStats(
      { $qb: qb, failureSignature: { update } } as any,
      [4]
    );
    const [counters, cases] = statements;
    expect(counters).toMatch(LIVE_RUN_JOIN);
    expect(counters).toMatch(/FROM "FailureSignature" sig\s+LEFT JOIN \(/);
    expect(counters).toContain("COUNT(r.id)::int AS occurrences");
    expect(counters).toContain(
      '"firstSeenAt" = COALESCE(s.first_seen, fs."firstSeenAt")'
    );
    expect(counters).toContain(
      '"lastSeenAt" = COALESCE(s.last_seen, fs."lastSeenAt")'
    );
    expect(counters).toContain(
      'MIN(COALESCE(r."executedAt", r."createdAt")) AS first_seen'
    );
    expect(counters).toContain(
      'MAX(COALESCE(r."executedAt", r."createdAt")) AS last_seen'
    );
    expect(cases).toMatch(LIVE_RUN_JOIN);
    expect(update).toHaveBeenCalledWith({
      where: { id: 4 },
      data: { flakyCandidate: false },
    });
  });

  it("are left out of a case's verdict history", async () => {
    const { qb, statements } = recordingQb([
      [{ case_id: 10, verdicts: [true, false] }],
    ]);
    const history = await getCaseVerdictHistory({ $qb: qb } as any, [10], 10);
    expect(history.get(10)).toEqual([true, false]);
    expect(statements[0]).toMatch(LIVE_RUN_JOIN);
  });

  it("are not grouped by the run job or the backfill", async () => {
    const findMany = vi.fn(async (_args: any) => []);
    const db = { jUnitTestResult: { findMany } } as any;
    await triageRunFailures(db, { testRunId: 5, projectId: 7 });
    await triageProjectFailures(db, { projectId: 7 });
    expect(findMany.mock.calls[0][0].where.testSuite).toEqual({
      testRunId: 5,
      testRun: { isDeleted: false },
    });
    expect(findMany.mock.calls[1][0].where).toMatchObject({
      repositoryCase: { projectId: 7 },
      testSuite: { testRun: { isDeleted: false } },
    });
  });

  it("recomputes every signature that shares a case with the run, deleted or not", async () => {
    const { qb } = recordingQb([[], []]);
    const findMany = vi.fn(async () => [{ id: 4 }, { id: 9 }]);
    const update = vi.fn(async (_args: any) => ({}));
    await recomputeRunSignatureStats(
      { $qb: qb, failureSignature: { findMany, update } } as any,
      5
    );
    expect(findMany).toHaveBeenCalledWith({
      where: {
        results: {
          some: {
            repositoryCase: {
              junitResults: { some: { testSuite: { testRunId: 5 } } },
            },
          },
        },
      },
      select: { id: true },
    });
    expect(update.mock.calls.map(([args]) => args.where.id)).toEqual([4, 9]);
  });
});
