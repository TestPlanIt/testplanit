-- FailureSignature stats ("occurrenceCount", "caseCount", "runCount",
-- "firstSeenAt", "lastSeenAt", "flakyCandidate") read the results of live test
-- runs only. The application recomputes them when a failure joins a signature
-- and when a run is deleted or restored; this brings the signatures that
-- share a case with an already deleted run in step once.

-- Counters and dates. A signature with no result left in a live run gets
-- zeros and keeps its dates.
WITH affected AS (
  SELECT DISTINCT r."failureSignatureId" AS sid
    FROM "JUnitTestResult" r
   WHERE r."failureSignatureId" IS NOT NULL
     AND r."repositoryCaseId" IN (
       SELECT dr."repositoryCaseId"
         FROM "JUnitTestResult" dr
         JOIN "JUnitTestSuite" dts ON dts.id = dr."testSuiteId"
         JOIN "TestRuns" dtr ON dtr.id = dts."testRunId"
          AND dtr."isDeleted" = true
     )
)
UPDATE "FailureSignature" fs
   SET "occurrenceCount" = s.occurrences,
       "caseCount" = s.cases,
       "runCount" = s.runs,
       "firstSeenAt" = COALESCE(s.first_seen, fs."firstSeenAt"),
       "lastSeenAt" = COALESCE(s.last_seen, fs."lastSeenAt")
  FROM (
    SELECT sig.id AS sid,
           COUNT(r.id)::int AS occurrences,
           COUNT(DISTINCT r."repositoryCaseId")::int AS cases,
           COUNT(DISTINCT ts."testRunId")::int AS runs,
           MIN(COALESCE(r."executedAt", r."createdAt")) AS first_seen,
           MAX(COALESCE(r."executedAt", r."createdAt")) AS last_seen
      FROM "FailureSignature" sig
      LEFT JOIN (
        "JUnitTestResult" r
        JOIN "JUnitTestSuite" ts ON ts.id = r."testSuiteId"
        JOIN "TestRuns" tr ON tr.id = ts."testRunId"
          AND tr."isDeleted" = false
      ) ON r."failureSignatureId" = sig.id
     WHERE sig.id IN (SELECT sid FROM affected)
     GROUP BY sig.id
  ) s
 WHERE fs.id = s.sid;

-- Flaky-candidate flag, by the rule of isFlakyCandidate in
-- lib/services/triage/signatures.ts: of the signature's cases that have at
-- least 3 verdicts among their 10 newest in live runs, at least half changed
-- between pass and fail 2 or more times.
WITH affected AS (
  SELECT DISTINCT r."failureSignatureId" AS sid
    FROM "JUnitTestResult" r
   WHERE r."failureSignatureId" IS NOT NULL
     AND r."repositoryCaseId" IN (
       SELECT dr."repositoryCaseId"
         FROM "JUnitTestResult" dr
         JOIN "JUnitTestSuite" dts ON dts.id = dr."testSuiteId"
         JOIN "TestRuns" dtr ON dtr.id = dts."testRunId"
          AND dtr."isDeleted" = true
     )
),
signature_cases AS (
  SELECT DISTINCT r."failureSignatureId" AS sid, r."repositoryCaseId" AS case_id
    FROM "JUnitTestResult" r
    JOIN "JUnitTestSuite" ts ON ts.id = r."testSuiteId"
    JOIN "TestRuns" tr ON tr.id = ts."testRunId"
     AND tr."isDeleted" = false
   WHERE r."failureSignatureId" IN (SELECT sid FROM affected)
),
ranked AS (
  SELECT r."repositoryCaseId" AS case_id,
         (r.type = 'PASSED') AS ok,
         ROW_NUMBER() OVER (
           PARTITION BY r."repositoryCaseId"
           ORDER BY COALESCE(r."executedAt", r."createdAt") DESC, r.id DESC
         ) AS rn
    FROM "JUnitTestResult" r
    JOIN "JUnitTestSuite" ts ON ts.id = r."testSuiteId"
    JOIN "TestRuns" tr ON tr.id = ts."testRunId"
     AND tr."isDeleted" = false
   WHERE r."repositoryCaseId" IN (SELECT case_id FROM signature_cases)
     AND r.type IN ('PASSED', 'FAILURE', 'ERROR')
),
steps AS (
  SELECT case_id,
         ok,
         LAG(ok) OVER (PARTITION BY case_id ORDER BY rn) AS previous
    FROM ranked
   WHERE rn <= 10
),
case_history AS (
  SELECT case_id,
         COUNT(*) AS verdicts,
         COUNT(*) FILTER (WHERE previous IS NOT NULL AND ok <> previous) AS flips
    FROM steps
   GROUP BY case_id
),
flags AS (
  SELECT a.sid,
         COUNT(h.case_id) FILTER (WHERE h.verdicts >= 3) AS sampled,
         COUNT(h.case_id) FILTER (WHERE h.verdicts >= 3 AND h.flips >= 2) AS flaky
    FROM affected a
    LEFT JOIN signature_cases sc ON sc.sid = a.sid
    LEFT JOIN case_history h ON h.case_id = sc.case_id
   GROUP BY a.sid
)
UPDATE "FailureSignature" fs
   SET "flakyCandidate" = (f.sampled > 0 AND f.flaky * 2 >= f.sampled)
  FROM flags f
 WHERE fs.id = f.sid;
