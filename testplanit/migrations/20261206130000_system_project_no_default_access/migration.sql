-- The sentinel `__system__` project (id -1) holds the instance-level webhooks
-- and the tenant-wide SCIM events. It was created with the column default,
-- GLOBAL_ROLE, which gave every user access to it through their global role:
-- a global role with Project Administration read its webhook configuration
-- and events, and because everyone "shared" this project the user directory
-- was open to all users. Nobody reaches it through a default.
UPDATE "Projects"
SET "defaultAccessType" = 'NO_ACCESS', "defaultRoleId" = NULL
WHERE "id" = -1;
