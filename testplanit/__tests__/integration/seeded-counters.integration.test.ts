// Live-DB proof that rows can be added next to the seeded ones.
//
// The seed inserts some rows with numbers of its own, which does not move the
// counter that numbers the rows added later. On a fresh install the first
// seven milestone types an admin added were refused as duplicates.
//
// Every write is rolled back. Expects a database that `db/seed.ts` has run on.

import { afterAll, describe, expect, it } from "vitest";

import { moveCounterPast } from "~/db/moveCounterPast";
import { createRawDbClient } from "~/lib/rawDbClient";

const describeIntegration =
  process.env.RUN_DB_INTEGRATION === "1" && process.env.DATABASE_URL
    ? describe
    : describe.skip;

type Db = ReturnType<typeof createRawDbClient>;

describeIntegration("counters of seeded tables (live DB)", () => {
  const db = createRawDbClient();

  afterAll(() => db.$disconnect());

  async function rolledBack(work: (tx: Db) => Promise<void>) {
    const done = new Error("roll back");
    await expect(
      db.$transaction(async (tx) => {
        await work(tx as unknown as Db);
        throw done;
      })
    ).rejects.toBe(done);
  }

  it("adds a milestone type after the seeded ones", async () => {
    await rolledBack(async (tx) => {
      const before = await tx.milestoneTypes.findFirstOrThrow({
        orderBy: { id: "desc" },
      });
      const added = await tx.milestoneTypes.create({
        data: { name: `Added ${Date.now()}` },
      });
      expect(added.id).toBeGreaterThan(before.id);
    });
  });

  describe("moveCounterPast", () => {
    const withTable = (
      work: (
        add: (id?: number) => Promise<number>,
        move: () => Promise<void>
      ) => Promise<void>
    ) =>
      rolledBack(async (tx) => {
        await tx.$executeRawUnsafe(
          `CREATE TEMP TABLE "CounterTest" ("id" SERIAL PRIMARY KEY) ON COMMIT DROP`
        );
        await work(
          async (id) => {
            const [row] = await tx.$queryRawUnsafe<{ id: number }[]>(
              `INSERT INTO "CounterTest" VALUES (${id ?? "DEFAULT"}) RETURNING "id"`
            );
            return row.id;
          },
          () => moveCounterPast(tx, "CounterTest", "id")
        );
      });

    it("continues after rows that brought their own number", () =>
      withTable(async (add, move) => {
        await add(1);
        await add(7);
        await move();
        expect(await add()).toBe(8);
      }));

    it("does not move a counter back", () =>
      withTable(async (add, move) => {
        await add(1);
        await move();
        expect([await add(), await add(), await add()]).toEqual([2, 3, 4]);
        await move();
        expect(await add()).toBe(5);
      }));

    it("leaves the counter of an empty table at the start", () =>
      withTable(async (add, move) => {
        await move();
        expect(await add()).toBe(1);
      }));
  });
});
