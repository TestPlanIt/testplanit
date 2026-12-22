-- OpenProject joins the issue-tracker providers and the inbound webhook
-- adapters.

-- AlterEnum
ALTER TYPE "AdapterType" ADD VALUE 'OPENPROJECT';

-- AlterEnum
ALTER TYPE "IntegrationProvider" ADD VALUE 'OPENPROJECT';
