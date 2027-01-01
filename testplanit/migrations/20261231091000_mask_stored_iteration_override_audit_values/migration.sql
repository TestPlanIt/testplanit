-- An audit entry of overridden iteration values stored the whole row of the
-- run's copy as "before", every value in clear. This leaves the values alone
-- there, masked where the entry's "after" masks them or does not hold them.
UPDATE "AuditLog" a
SET "metadata" = jsonb_set(
  a."metadata",
  '{before}',
  COALESCE(
    (
      SELECT jsonb_object_agg(
        v.key,
        CASE
          WHEN a."metadata" -> 'after' -> v.key <> '"[REDACTED]"'::jsonb
            THEN v.value
          ELSE '"[REDACTED]"'::jsonb
        END
      )
      FROM jsonb_each(a."metadata" -> 'before' -> 'valuesJson') AS v
    ),
    '{}'::jsonb
  )
)
WHERE a."action" = 'ITERATION_VALUES_OVERRIDDEN'
  AND jsonb_typeof(a."metadata" -> 'before' -> 'valuesJson') = 'object';
