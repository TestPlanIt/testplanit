-- Every role gets a row for the new area with nothing granted. Managing a
-- project's user and group access is given to a role by an admin, in the role
-- editor; no existing role receives it on upgrade.
INSERT INTO "RolePermission" ("roleId", "area", "canAddEdit", "canDelete", "canClose", "canReadSensitive", "canApprove")
SELECT r."id", 'ProjectAccessControl', false, false, false, false, false
FROM "Roles" r
ON CONFLICT ("roleId", "area") DO NOTHING;
