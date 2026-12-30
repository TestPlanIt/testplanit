import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from "kysely";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ qb: undefined as unknown }));

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(async () => ({ user: { id: "u1" } })),
}));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/auth/utils", () => ({
  getEnhancedDb: vi.fn(async () => ({
    failureSignature: { findFirst: vi.fn(async () => ({ id: 42 })) },
  })),
}));
vi.mock("~/lib/db", () => ({
  baseDb: {
    get $qb() {
      return mocks.qb;
    },
  },
}));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));

import { GET } from "./route";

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

describe("GET /api/projects/[projectId]/triage/signatures/[signatureId]/cases", () => {
  let statements: string[];
  beforeEach(() => {
    const recording = recordingQb([
      [{ case_id: 10, occurrences: 2, run_count: 1, last_seen_at: null }],
    ]);
    mocks.qb = recording.qb;
    statements = recording.statements;
  });

  it("counts results of live runs only", async () => {
    const res = await GET(new NextRequest("http://localhost/x"), {
      params: Promise.resolve({ projectId: "5", signatureId: "42" }),
    });
    expect(await res.json()).toEqual({
      cases: [{ caseId: 10, occurrences: 2, runCount: 1, lastSeenAt: null }],
    });
    expect(statements[0]).toMatch(
      /JOIN "JUnitTestSuite" ts ON ts\.id = r\."testSuiteId"\s+JOIN "TestRuns" tr ON tr\.id = ts\."testRunId"\s+AND tr\."isDeleted" = false/
    );
  });
});
