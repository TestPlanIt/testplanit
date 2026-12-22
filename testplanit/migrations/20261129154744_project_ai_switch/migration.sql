-- AlterTable
ALTER TABLE "Projects" ADD COLUMN     "aiEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "aiUseSystemDefault" BOOLEAN NOT NULL DEFAULT false;

-- NOTE: `migrate dev` also emitted `CREATE INDEX "dcl_unprocessed_seq" ON
-- "DataChangeLog"("seq")` here. Deliberately dropped: that index is a PARTIAL
-- index created by 20260629020000_datachangelog_partial_poll_index, which
-- Prisma cannot express, so it re-emits a plain copy on every migration.
