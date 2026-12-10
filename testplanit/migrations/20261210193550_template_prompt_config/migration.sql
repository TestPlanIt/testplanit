-- AlterTable
ALTER TABLE "Templates" ADD COLUMN     "promptConfigId" TEXT;

-- AddForeignKey
ALTER TABLE "Templates" ADD CONSTRAINT "Templates_promptConfigId_fkey" FOREIGN KEY ("promptConfigId") REFERENCES "PromptConfig"("id") ON DELETE SET NULL ON UPDATE CASCADE;
