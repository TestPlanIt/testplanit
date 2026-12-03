-- AlterTable
ALTER TABLE "Integration" ADD COLUMN     "forgeApiKey" TEXT;

-- Move the Forge app key out of "settings", which every signed-in user can
-- read, into its own column. The audit triggers are paused for the move so
-- it does not log the old settings, key included.
ALTER TABLE "Integration" DISABLE TRIGGER USER;

UPDATE "Integration"
SET "forgeApiKey" = NULLIF("settings"->>'forgeApiKey', ''),
    "settings" = "settings" - 'forgeApiKey'
WHERE jsonb_typeof("settings") = 'object'
  AND "settings" ? 'forgeApiKey';

ALTER TABLE "Integration" ENABLE TRIGGER USER;

-- Remove copies of the key from earlier settings changes in the audit log.
UPDATE "AuditLog"
SET "changes" = regexp_replace("changes"::text, 'tpi_forge_[A-Za-z0-9]+', '[removed]', 'g')::jsonb
WHERE "entityType" = 'Integration'
  AND "changes"::text LIKE '%tpi\_forge\_%';
