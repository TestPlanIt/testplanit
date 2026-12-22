-- IssueProjectVisibility: every project an issue is visible in.
--
-- One Issue row is shared by every project that reaches it, so "the issues of
-- a project" is more than `Issue.projectId`: it is the home project, the
-- projects that imported or resolved the issue (IssueProjectMembership), and
-- every project the issue is linked from.
--
-- Readers used to spell that as nine OR-ed relation filters on Issue. The
-- database then evaluated every arm for every issue row, in each of a page's
-- queries: seconds per query in a project with 10,000 issues. As a view the
-- same question is answered from the project side, one index-driven branch
-- per kind of link.
--
-- Semantics, the same as the filters this replaces:
--
--   * A link through a deleted test case or a deleted milestone does not make
--     the issue visible. Links through runs, sessions and their results count
--     whatever the state of the run or session.
--   * One row per (issue, project) pair.
--
-- Databases built with `zenstack db push` (E2E, ephemeral CI) never run
-- migrations; db/setup-extensions.ts ensures the view from this file.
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
UNION
SELECT x."A", r."projectId"
FROM "_IssueToTestRuns" x
JOIN "TestRuns" r ON r."id" = x."B"
UNION
SELECT x."A", s."projectId"
FROM "_IssueToSessionResults" x
JOIN "SessionResults" sr ON sr."id" = x."B"
JOIN "Sessions" s ON s."id" = sr."sessionId"
UNION
SELECT x."A", r."projectId"
FROM "_IssueToTestRunResults" x
JOIN "TestRunResults" tr ON tr."id" = x."B"
JOIN "TestRuns" r ON r."id" = tr."testRunId"
UNION
SELECT x."A", r."projectId"
FROM "_IssueToTestRunStepResults" x
JOIN "TestRunStepResults" st ON st."id" = x."B"
JOIN "TestRunResults" tr ON tr."id" = st."testRunResultId"
JOIN "TestRuns" r ON r."id" = tr."testRunId";
