-- Audit entries stored the values a run's iterations were executed with, and
-- the default value of test case parameters, in clear text. Some of those are
-- flagged sensitive, and audit entries are read by people who may not see
-- sensitive values. New entries no longer hold them; this removes them from
-- the entries already stored. The entries themselves (who, what, when) stay.

-- Entries built from row changes: the iteration's values column, rolled up to
-- its run, and the parameter's default value, rolled up to its test case.
UPDATE "AuditLog"
SET "changes" = "changes" - 'valuesJson'
WHERE "entityType" IN ('TestRuns', 'TestRunCaseIteration')
  AND "changes" ? 'valuesJson';

UPDATE "AuditLog"
SET "changes" = "changes" - 'defaultValue'
WHERE "entityType" IN ('RepositoryCases', 'TestCaseParameter')
  AND "changes" ? 'defaultValue';

-- Entries written when a result was recorded on an iteration, iterations were
-- skipped in bulk, or an iteration's values were changed: the value maps kept
-- in their details.
UPDATE "AuditLog"
SET "metadata" = "metadata" - 'redactedValues' - 'before' - 'after' - 'valuesJson'
WHERE "entityType" = 'TestRunCaseIteration'
  AND "metadata" ?| ARRAY['redactedValues', 'before', 'after', 'valuesJson'];
