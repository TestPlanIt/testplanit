import { type RawBuilder, sql } from "kysely";

import { UNTESTED_STATUS_SYSTEM_NAME } from "~/utils/untestedStatus";

/**
 * SQL condition matching an iteration (aliased `iter`) against the picked
 * statuses. Picking the Untested status also matches an iteration with no
 * status: neither has been run.
 */
export function iterationStatusMatch(statusIds: number[]): RawBuilder<unknown> {
  return sql`(
    iter."statusId" = ANY(${statusIds}::int[])
    OR (
      iter."statusId" IS NULL
      AND EXISTS (
        SELECT 1 FROM "Status" picked
        WHERE picked.id = ANY(${statusIds}::int[])
          AND picked."systemName" = ${UNTESTED_STATUS_SYSTEM_NAME}
      )
    )
  )`;
}
