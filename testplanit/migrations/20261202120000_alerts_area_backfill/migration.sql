-- Every role can manage its own alerts. The area shipped without a backfill,
-- so on existing installs only roles named "user" and "admin" got a row, and
-- only from the seed, which no longer grants areas on existing installs.
INSERT INTO "RolePermission" ("roleId", "area", "canAddEdit", "canDelete", "canClose", "canReadSensitive", "canApprove")
SELECT r."id", 'Alerts', true, false, false, false, false
FROM "Roles" r
ON CONFLICT ("roleId", "area") DO NOTHING;
