/**
 * Live-DB integration test for long `in` lists.
 *
 * The unit tests (longListCompiler.test.ts) read the compiled SQL; only a real
 * PostgreSQL can show that it accepts the array parameter for each column
 * type and returns the rows the plain list would.
 *
 * Execution model:
 *   - Skipped by default. Opt in with RUN_DB_INTEGRATION=1.
 *   - Requires DATABASE_URL pointing at a development/test database.
 *   - Read only: nothing is created, changed or deleted.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createAppZenStackClient } from "~/lib/zenstackClientFactory";

import { MAX_SEPARATE_LIST_VALUES } from "./longListCompiler";
import { createDialect } from "./readWriteDialect";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

// More ids than PostgreSQL takes as separate parameters (65,535).
const MANY = 70_000;

describeIntegration("long in lists (live DB)", () => {
  let client: any;
  let caseIds: number[];

  beforeAll(async () => {
    client = createAppZenStackClient({
      dialect: createDialect(process.env.DATABASE_URL as string, []),
    });
    // Real ids first, so the lists match rows whatever the database holds.
    const rows: Array<{ id: number }> = await client.$queryRaw`
      SELECT id FROM "RepositoryCases" ORDER BY id LIMIT ${MANY}`;
    const real = rows.map((row) => row.id);
    const highest = real.length > 0 ? real[real.length - 1] : 0;
    caseIds = [
      ...real,
      ...Array.from(
        { length: MANY - real.length },
        (_, i) => highest + 1_000_000 + i
      ),
    ];
  });

  afterAll(async () => {
    if (client) await client.$disconnect();
  });

  const rawCount = async (ids: number[]): Promise<number> => {
    const [row]: Array<{ n: bigint }> = await client.$queryRaw`
      SELECT COUNT(*) AS n FROM "RepositoryCases" WHERE id = ANY(${ids}::int[])`;
    return Number(row.n);
  };

  it("reads through a list of 70,000 ids", async () => {
    const [count, rows] = await Promise.all([
      client.repositoryCases.count({ where: { id: { in: caseIds } } }),
      client.repositoryCases.findMany({
        where: { id: { in: caseIds } },
        select: { id: true },
      }),
    ]);

    expect(count).toBe(await rawCount(caseIds));
    expect(rows).toHaveLength(count);
  });

  it("answers the same just below and just above the switch", async () => {
    for (const size of [
      MAX_SEPARATE_LIST_VALUES,
      MAX_SEPARATE_LIST_VALUES + 1,
    ]) {
      const ids = caseIds.slice(0, size);
      expect(
        await client.repositoryCases.count({ where: { id: { in: ids } } })
      ).toBe(await rawCount(ids));
    }
  });

  it("excludes a list of 70,000 ids with notIn", async () => {
    const [all, inside, outside] = await Promise.all([
      client.repositoryCases.count(),
      client.repositoryCases.count({ where: { id: { in: caseIds } } }),
      client.repositoryCases.count({ where: { id: { notIn: caseIds } } }),
    ]);

    expect(outside).toBe(all - inside);
  });

  it("takes two long lists and a list inside a relation filter", async () => {
    const half = caseIds.filter((_, index) => index % 2 === 0);
    const [both, viaColumn, viaRelation] = await Promise.all([
      client.repositoryCases.count({
        where: { AND: [{ id: { in: caseIds } }, { id: { in: half } }] },
      }),
      client.caseFieldValues.count({
        where: { testCaseId: { in: caseIds } },
      }),
      client.caseFieldValues.count({
        where: { testCase: { id: { in: caseIds } } },
      }),
    ]);

    expect(both).toBe(await rawCount(half));
    expect(viaRelation).toBe(viaColumn);
  });

  it("matches text values exactly, whatever characters they hold", async () => {
    const users: Array<{ id: string }> = await client.user.findMany({
      select: { id: true },
      take: 50,
    });
    const awkward = [
      'a "quoted" value',
      "back\\slash",
      "comma, brace {x}",
      "NULL",
      "",
      "  spaces  ",
      "it's",
    ];
    const padding = Array.from(
      { length: MAX_SEPARATE_LIST_VALUES + 1 },
      (_, i) => `no-such-user-${i}`
    );

    const found = await client.user.findMany({
      where: {
        id: { in: [...users.map((u) => u.id), ...awkward, ...padding] },
      },
      select: { id: true },
    });

    expect(found.map((u: { id: string }) => u.id).sort()).toEqual(
      users.map((u) => u.id).sort()
    );
  });

  it("takes a long list on an enum column", async () => {
    const [viaList, direct] = await Promise.all([
      client.user.count({
        where: {
          access: {
            in: Array.from(
              { length: MAX_SEPARATE_LIST_VALUES + 1 },
              () => "ADMIN"
            ),
          },
        },
      }),
      client.user.count({ where: { access: "ADMIN" } }),
    ]);

    expect(viaList).toBe(direct);
  });
});
