import {
  type Dialect,
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  sql,
} from "kysely";
import { describe, expect, it, vi } from "vitest";

import { createAppZenStackClient } from "~/lib/zenstackClientFactory";

import {
  MAX_SEPARATE_LIST_VALUES,
  withLongListParameters,
} from "./longListCompiler";

// No database: the dummy driver never connects, and only the compiled SQL and
// its parameters are read.
function stockDialect(): Dialect {
  return {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (db) => new PostgresIntrospector(db),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  };
}

const db = new Kysely<any>({ dialect: withLongListParameters(stockDialect()) });
const stock = new Kysely<any>({ dialect: stockDialect() });

const numbers = (count: number) =>
  Array.from({ length: count }, (_, i) => i + 1);
const LONG = MAX_SEPARATE_LIST_VALUES + 1;

describe("long list compiler", () => {
  it("leaves a list at the limit exactly as the stock compiler writes it", () => {
    const ids = numbers(MAX_SEPARATE_LIST_VALUES);
    const build = (kysely: Kysely<any>) =>
      kysely.selectFrom("Cases").select("id").where("id", "in", ids).compile();

    expect(build(db).sql).toBe(build(stock).sql);
    expect(build(db).parameters).toEqual(ids);
  });

  it("sends a longer list of numbers as one array parameter", () => {
    const ids = numbers(LONG);
    const query = db
      .selectFrom("Cases")
      .select("id")
      .where("id", "in", ids)
      .compile();

    expect(query.sql).toBe('select "id" from "Cases" where "id" = any($1)');
    expect(query.parameters).toEqual([ids]);
  });

  it("sends a longer list of strings as one array parameter", () => {
    const ids = numbers(LONG).map((n) => `user-${n}`);
    const query = db
      .selectFrom("User")
      .select("id")
      .where("id", "in", ids)
      .compile();

    expect(query.sql).toBe('select "id" from "User" where "id" = any($1)');
    expect(query.parameters).toEqual([ids]);
  });

  it("works whatever the number of values: 70,000 ids are one parameter", () => {
    const query = db
      .selectFrom("Cases")
      .select("id")
      .where("id", "in", numbers(70_000))
      .compile();

    expect(query.parameters).toHaveLength(1);
  });

  it("writes not in as <> all", () => {
    const ids = numbers(LONG);
    const query = db
      .selectFrom("Cases")
      .select("id")
      .where("id", "not in", ids)
      .compile();

    expect(query.sql).toBe('select "id" from "Cases" where "id" <> all($1)');
    expect(query.parameters).toEqual([ids]);
  });

  it("covers the ORM's notIn, which is a negated in", () => {
    const ids = numbers(LONG);
    const query = db
      .selectFrom("Cases")
      .select("id")
      .where((eb) => eb.not(eb("id", "in", ids)))
      .compile();

    expect(query.sql).toBe('select "id" from "Cases" where not "id" = any($1)');
    expect(query.parameters).toEqual([ids]);
  });

  it("covers a list of value expressions, the form the ORM builds", () => {
    const ids = numbers(LONG);
    const query = db
      .selectFrom("Cases")
      .select("id")
      .where((eb) =>
        eb(
          "id",
          "in",
          ids.map((id) => eb.val(id))
        )
      )
      .compile();

    expect(query.sql).toBe('select "id" from "Cases" where "id" = any($1)');
    expect(query.parameters).toEqual([ids]);
  });

  it("numbers the parameters around the array in order", () => {
    const ids = numbers(LONG);
    const other = numbers(LONG).map((n) => n * 2);
    const query = db
      .selectFrom("Cases")
      .select("id")
      .where("projectId", "=", 7)
      .where("id", "in", ids)
      .where("name", "=", "x")
      .where("folderId", "in", other)
      .where("stateId", "in", [1, 2])
      .compile();

    expect(query.sql).toBe(
      'select "id" from "Cases" where "projectId" = $1 and "id" = any($2) and "name" = $3 and "folderId" = any($4) and "stateId" in ($5, $6)'
    );
    expect(query.parameters).toEqual([7, ids, "x", other, 1, 2]);
  });

  it("covers updates and deletes", () => {
    const ids = numbers(LONG);
    const update = db
      .updateTable("Cases")
      .set({ isDeleted: true })
      .where("id", "in", ids)
      .compile();
    const remove = db.deleteFrom("Cases").where("id", "in", ids).compile();

    expect(update.sql).toBe(
      'update "Cases" set "isDeleted" = $1 where "id" = any($2)'
    );
    expect(update.parameters).toEqual([true, ids]);
    expect(remove.sql).toBe('delete from "Cases" where "id" = any($1)');
  });

  it.each([
    ["numbers mixed with strings", [...numbers(LONG), "x"]],
    ["a null among the values", [...numbers(LONG), null]],
    ["dates", numbers(LONG).map((n) => new Date(n))],
    ["a number that is not finite", [...numbers(LONG), Number.NaN]],
    ["booleans", numbers(LONG).map((n) => n % 2 === 0)],
  ])("keeps one parameter per value for %s", (_label, values) => {
    const build = (kysely: Kysely<any>) =>
      kysely
        .selectFrom("Cases")
        .select("id")
        .where("id", "in", values as any)
        .compile();

    expect(build(db).sql).toBe(build(stock).sql);
    expect(build(db).parameters).toHaveLength(values.length);
  });

  it("leaves a list holding an expression or an inlined value alone", () => {
    const ids = numbers(LONG);
    const withExpression = (kysely: Kysely<any>) =>
      kysely
        .selectFrom("Cases")
        .select("id")
        .where((eb) =>
          eb("id", "in", [...ids.map((id) => eb.val(id)), sql`1 + 1`])
        )
        .compile();
    const inlined = (kysely: Kysely<any>) =>
      kysely
        .selectFrom("Cases")
        .select("id")
        .where((eb) =>
          eb(
            "id",
            "in",
            ids.map((id) => eb.lit(id))
          )
        )
        .compile();

    expect(withExpression(db).sql).toBe(withExpression(stock).sql);
    expect(inlined(db).sql).toBe(inlined(stock).sql);
  });

  it("leaves a subquery and a list of tuples alone", () => {
    const subquery = (kysely: Kysely<any>) =>
      kysely
        .selectFrom("Cases")
        .select("id")
        .where("id", "in", (eb: any) => eb.selectFrom("Other").select("caseId"))
        .compile();
    const tuples = (kysely: Kysely<any>) =>
      kysely
        .selectFrom("Links")
        .select("caseId")
        .where((eb) =>
          eb(
            eb.refTuple("caseId", "tagId"),
            "in",
            numbers(LONG).map((n) => eb.tuple(n, n))
          )
        )
        .compile();

    expect(subquery(db).sql).toBe(subquery(stock).sql);
    expect(tuples(db).sql).toBe(tuples(stock).sql);
  });

  it("keeps the wrapped dialect's driver, adapter and introspector", () => {
    const inner = stockDialect();
    const driver = new DummyDriver();
    const adapter = new PostgresAdapter();
    inner.createDriver = vi.fn(() => driver);
    inner.createAdapter = vi.fn(() => adapter);
    inner.createIntrospector = vi.fn(
      (kysely) => new PostgresIntrospector(kysely)
    );

    const wrapped = withLongListParameters(inner);

    expect(wrapped.createDriver()).toBe(driver);
    expect(wrapped.createAdapter()).toBe(adapter);
    wrapped.createIntrospector(stock);
    expect(inner.createIntrospector).toHaveBeenCalledWith(stock);
  });
});

describe("createAppZenStackClient", () => {
  it("gives every client the long list compiler", () => {
    const client = createAppZenStackClient({ dialect: stockDialect() });
    const ids = numbers(70_000);

    const query = client.$qb
      .selectFrom("RepositoryCases")
      .select("id")
      .where("id", "in", ids)
      .compile();

    expect(query.sql).toContain('"id" = any($1)');
    expect(query.parameters).toEqual([ids]);
  });
});
