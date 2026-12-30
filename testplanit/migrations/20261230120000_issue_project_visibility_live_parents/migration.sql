-- IssueProjectVisibility: every project an issue is visible in.
--
-- One Issue row is shared by every project that reaches it: its home project,
-- the projects that imported or resolved it (IssueProjectMembership), and
-- every project it is linked from. One index-driven branch per kind of link.
--
--   * A link through a deleted test case, milestone, test run or session does
--     not make the issue visible. A link through a result or step result
--     follows the run or session the result belongs to.
--   * One row per (issue, project) pair.
CREATE OR REPLACE VIEW "IssueProjectVisibility" AS
SELECT i."id" AS "issueId", i."projectId" AS "projectId"
FROM "Issue" i
WHERE i."projectId" IS NOT NULL
UNION
SELECT m."issueId", m."projectId"
FROM "IssueProjectMembership" m
UNION
SELECT ci."issueId", c."projectId"
FROM "RepositoryCaseIssue" ci
JOIN "RepositoryCases" c ON c."id" = ci."caseId"
WHERE c."isDeleted" = false
UNION
SELECT mi."issueId", ms."projectId"
FROM "MilestoneIssue" mi
JOIN "Milestones" ms ON ms."id" = mi."milestoneId"
WHERE ms."isDeleted" = false
UNION
SELECT x."A", s."projectId"
FROM "_IssueToSessions" x
JOIN "Sessions" s ON s."id" = x."B"
WHERE s."isDeleted" = false
UNION
SELECT x."A", r."projectId"
FROM "_IssueToTestRuns" x
JOIN "TestRuns" r ON r."id" = x."B"
WHERE r."isDeleted" = false
UNION
SELECT x."A", s."projectId"
FROM "_IssueToSessionResults" x
JOIN "SessionResults" sr ON sr."id" = x."B"
JOIN "Sessions" s ON s."id" = sr."sessionId"
WHERE s."isDeleted" = false
UNION
SELECT x."A", r."projectId"
FROM "_IssueToTestRunResults" x
JOIN "TestRunResults" tr ON tr."id" = x."B"
JOIN "TestRuns" r ON r."id" = tr."testRunId"
WHERE r."isDeleted" = false
UNION
SELECT x."A", r."projectId"
FROM "_IssueToTestRunStepResults" x
JOIN "TestRunStepResults" st ON st."id" = x."B"
JOIN "TestRunResults" tr ON tr."id" = st."testRunResultId"
JOIN "TestRuns" r ON r."id" = tr."testRunId"
WHERE r."isDeleted" = false;
