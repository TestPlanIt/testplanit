-- Audit entries of a share link stored the hash of the link's password, and
-- audit entries are read by people who cannot read that hash. New entries no
-- longer hold it; this removes it from the entries already stored. The
-- entries themselves (who, what, when) stay.
UPDATE "AuditLog"
SET "changes" = "changes" - 'passwordHash'
WHERE "entityType" = 'ShareLink'
  AND "changes" ? 'passwordHash';
