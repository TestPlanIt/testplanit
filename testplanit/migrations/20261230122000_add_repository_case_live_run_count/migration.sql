-- Denormalized count of a case's LIVE test runs: its TestRunCases rows with
-- isDeleted = false whose TestRuns row has isDeleted = false too.
--
-- The repository and run lists sort by the Test Runs column on this scalar; a
-- relation `_count` orderBy cannot take a `where`, so it counted deleted runs
-- and removed run cases and disagreed with the number the column displays.
--
-- Maintained by the tpl_case_run_count_* triggers on "TestRunCases" and
-- "TestRuns" (scripts/apply-triggers.ts, applied idempotently on db push,
-- deploy and boot). Read-only for application code.
ALTER TABLE "RepositoryCases" ADD COLUMN "liveRunCount" INTEGER NOT NULL DEFAULT 0;

-- Backfill every case in one pass. Cases in no live run keep the 0 default.
-- The count is derived, so the backfill is kept out of the change log.
SELECT set_config('app.skip_audit', 'on', false);

UPDATE "RepositoryCases" rc
   SET "liveRunCount" = s.cnt
  FROM (
    SELECT trc."repositoryCaseId", count(*) AS cnt
      FROM "TestRunCases" trc
      JOIN "TestRuns" tr ON tr.id = trc."testRunId" AND tr."isDeleted" = false
     WHERE trc."isDeleted" = false
     GROUP BY trc."repositoryCaseId"
  ) s
 WHERE rc.id = s."repositoryCaseId"
   AND rc."liveRunCount" <> s.cnt;

SELECT set_config('app.skip_audit', '', false);

-- Sorting by the Test Runs column orders on this alone, so give it an index.
CREATE INDEX "RepositoryCases_liveRunCount_idx" ON "RepositoryCases"("liveRunCount");
