-- Every role gets a row for the new area with nothing granted. Datasets were
-- governed by the Shared Steps permission until now; who may edit and delete
-- them is given to a role by an admin, in the role editor, and no existing
-- role receives it on upgrade.
INSERT INTO "RolePermission" ("roleId", "area", "canAddEdit", "canDelete", "canClose", "canReadSensitive", "canApprove")
SELECT r."id", 'Datasets', false, false, false, false, false
FROM "Roles" r
ON CONFLICT ("roleId", "area") DO NOTHING;
