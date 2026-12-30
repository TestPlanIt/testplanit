-- FailureSignature."occurrenceCount", "caseCount" and "runCount" count the
-- results of live test runs only. The application recomputes them when a
-- failure joins a signature and when a run is deleted or restored; this brings
-- the signatures that already have results in a deleted run in step once.
UPDATE "FailureSignature" fs
   SET "occurrenceCount" = s.occurrences,
       "caseCount" = s.cases,
       "runCount" = s.runs
  FROM (
    SELECT sig.id AS sid,
           COUNT(r.id)::int AS occurrences,
           COUNT(DISTINCT r."repositoryCaseId")::int AS cases,
           COUNT(DISTINCT ts."testRunId")::int AS runs
      FROM "FailureSignature" sig
      LEFT JOIN (
        "JUnitTestResult" r
        JOIN "JUnitTestSuite" ts ON ts.id = r."testSuiteId"
        JOIN "TestRuns" tr ON tr.id = ts."testRunId"
          AND tr."isDeleted" = false
      ) ON r."failureSignatureId" = sig.id
     WHERE sig.id IN (
       SELECT dr."failureSignatureId"
         FROM "JUnitTestResult" dr
         JOIN "JUnitTestSuite" dts ON dts.id = dr."testSuiteId"
         JOIN "TestRuns" dtr ON dtr.id = dts."testRunId"
          AND dtr."isDeleted" = true
        WHERE dr."failureSignatureId" IS NOT NULL
     )
     GROUP BY sig.id
  ) s
 WHERE fs.id = s.sid;
