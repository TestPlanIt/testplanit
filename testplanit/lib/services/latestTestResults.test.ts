import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ baseDb: { $qb: {} } }));

// The query is raw SQL; capture the statement text and feed rows back.
const mockedRows = vi.fn<() => unknown[]>(() => []);
const statements: string[] = [];
vi.mock("kysely", () => {
  const sql = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const flatten = (v: unknown): string =>
      v && typeof v === "object" && "text" in v
        ? (v as { text: string }).text
        : "?";
    const text = strings.reduce(
      (acc, part, i) =>
        acc + part + (i < values.length ? flatten(values[i]) : ""),
      ""
    );
    return {
      text,
      execute: async () => {
        statements.push(text);
        return { rows: mockedRows() };
      },
    };
  };
  return { sql };
});

import {
  orderCaseIdsByLatestStatus,
  queryLatestTestResults,
} from "./latestTestResults";

/** The manual and automated arms of the captured statement. */
const arms = () => {
  const [combined] = statements[0].split("ranked_results AS (");
  return combined.split("UNION ALL");
};

describe("queryLatestTestResults", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    statements.length = 0;
    mockedRows.mockReturnValue([]);
  });

  it("returns no results of deleted runs, manual or automated", async () => {
    await queryLatestTestResults({ limit: 5, caseIds: [1] });

    const [manual, automated] = arms();
    expect(manual).toContain(
      'INNER JOIN "TestRuns" tr ON tr.id = trc."testRunId" AND tr."isDeleted" = false'
    );
    expect(automated).toContain(
      'INNER JOIN "TestRuns" tr ON tr.id = jts."testRunId" AND tr."isDeleted" = false'
    );
    expect(statements[0]).not.toContain('LEFT JOIN "TestRuns"');
  });

  it("leaves out deleted manual results", async () => {
    await queryLatestTestResults({ limit: 5, caseIds: [1] });

    expect(arms()[0]).toContain('trr."isDeleted" = false');
  });

  it("sorts a case without a returned result last in either direction", async () => {
    mockedRows.mockReturnValue([
      { test_case_id: 2, status_order: 1, executed_at: new Date() },
    ]);

    expect(await orderCaseIdsByLatestStatus([1, 2], "asc")).toEqual([2, 1]);
    expect(await orderCaseIdsByLatestStatus([1, 2], "desc")).toEqual([2, 1]);
    expect(statements[0]).toContain('AND tr."isDeleted" = false');
  });
});
