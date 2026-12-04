-- AlterTable
ALTER TABLE "JUnitTestResult" ADD COLUMN     "iterationId" INTEGER;

-- CreateIndex
CREATE INDEX "JUnitTestResult_iterationId_idx" ON "JUnitTestResult"("iterationId");

-- AddForeignKey
ALTER TABLE "JUnitTestResult" ADD CONSTRAINT "JUnitTestResult_iterationId_fkey" FOREIGN KEY ("iterationId") REFERENCES "TestRunCaseIteration"("id") ON DELETE SET NULL ON UPDATE CASCADE;
