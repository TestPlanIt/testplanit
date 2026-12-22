-- AlterTable
ALTER TABLE "CodeRepository" ADD COLUMN     "limitToProjects" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Integration" ADD COLUMN     "limitToProjects" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "CodeRepositoryGrant" (
    "repositoryId" INTEGER NOT NULL,
    "projectId" INTEGER NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CodeRepositoryGrant_pkey" PRIMARY KEY ("repositoryId","projectId")
);

-- CreateTable
CREATE TABLE "IntegrationGrant" (
    "integrationId" INTEGER NOT NULL,
    "projectId" INTEGER NOT NULL,
    "externalProjects" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IntegrationGrant_pkey" PRIMARY KEY ("integrationId","projectId")
);

-- CreateIndex
CREATE INDEX "CodeRepositoryGrant_projectId_idx" ON "CodeRepositoryGrant"("projectId");

-- CreateIndex
CREATE INDEX "IntegrationGrant_projectId_idx" ON "IntegrationGrant"("projectId");

-- AddForeignKey
ALTER TABLE "CodeRepositoryGrant" ADD CONSTRAINT "CodeRepositoryGrant_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "CodeRepository"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodeRepositoryGrant" ADD CONSTRAINT "CodeRepositoryGrant_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntegrationGrant" ADD CONSTRAINT "IntegrationGrant_integrationId_fkey" FOREIGN KEY ("integrationId") REFERENCES "Integration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntegrationGrant" ADD CONSTRAINT "IntegrationGrant_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
