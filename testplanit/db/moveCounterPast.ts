import type { createRawDbClient } from "~/lib/rawDbClient";

/**
 * Moves the counter that numbers new rows past the highest value in the column.
 * Rows that are inserted with a value of their own leave it behind, and the
 * next rows would get numbers that are in use. Never moves it back.
 */
export async function moveCounterPast(
  db: Pick<ReturnType<typeof createRawDbClient>, "$executeRawUnsafe">,
  table: string,
  column: string
): Promise<void> {
  await db.$executeRawUnsafe(`
    SELECT setval(counter, highest)
    FROM (
      SELECT
        pg_get_serial_sequence('"${table}"', '${column}')::regclass AS counter,
        MAX("${column}") AS highest
      FROM "${table}"
    ) AS current
    WHERE highest > COALESCE(pg_sequence_last_value(counter), 0)
  `);
}
