-- A removed iteration that its run case has no row for holds no values and no
-- link to the run case's copy. This clears the ones stored before; the rows
-- stay. The values were copies of dataset rows, so no change log is written.
SELECT set_config('app.skip_audit', 'on', false);

WITH copy AS MATERIALIZED (
  SELECT s."testRunCaseId", jsonb_array_length(s."rowsJson") AS row_count
    FROM "TestRunCaseDataSetSnapshot" AS s
   WHERE jsonb_typeof(s."rowsJson") = 'array'
     AND EXISTS (
       SELECT 1
         FROM "TestRunCaseIteration" AS left_out
        WHERE left_out."testRunCaseId" = s."testRunCaseId"
          AND left_out."isDeleted" = true
          AND left_out."ciExtended" = false
     )
)
UPDATE "TestRunCaseIteration" AS i
   SET "valuesJson" = '{}'::jsonb,
       "dataSetSnapshotId" = NULL
  FROM copy
 WHERE copy."testRunCaseId" = i."testRunCaseId"
   AND i."isDeleted" = true
   AND i."ciExtended" = false
   AND i."rowIndex" >= copy.row_count
   AND (i."valuesJson" <> '{}'::jsonb OR i."dataSetSnapshotId" IS NOT NULL);

SELECT set_config('app.skip_audit', '', false);
