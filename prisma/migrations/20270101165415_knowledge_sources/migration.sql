-- AlterTable
ALTER TABLE "Document" ADD COLUMN     "sourceId" TEXT;

-- AlterTable
ALTER TABLE "GoogleDriveConnection" ADD COLUMN     "changesPageToken" TEXT;

-- CreateTable
CREATE TABLE "KnowledgeSource" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "driveFolderId" TEXT NOT NULL,
    "driveId" TEXT,
    "ownerProjectId" TEXT,
    "syncEnabled" BOOLEAN NOT NULL DEFAULT true,
    "syncingSince" TIMESTAMP(3),
    "lastSyncedAt" TIMESTAMP(3),
    "lastFullSyncAt" TIMESTAMP(3),
    "lastSyncReport" JSONB,
    "syncError" TEXT,
    "pendingRemoval" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KnowledgeSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KnowledgeSourceFolder" (
    "sourceId" TEXT NOT NULL,
    "driveFolderId" TEXT NOT NULL,
    "parentDriveFolderId" TEXT,
    "path" TEXT NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeSource_userId_driveFolderId_key" ON "KnowledgeSource"("userId", "driveFolderId");

-- CreateIndex
CREATE INDEX "KnowledgeSourceFolder_driveFolderId_idx" ON "KnowledgeSourceFolder"("driveFolderId");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeSourceFolder_sourceId_driveFolderId_key" ON "KnowledgeSourceFolder"("sourceId", "driveFolderId");

-- CreateIndex
CREATE INDEX "Document_sourceId_idx" ON "Document"("sourceId");

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "KnowledgeSource"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeSource" ADD CONSTRAINT "KnowledgeSource_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeSource" ADD CONSTRAINT "KnowledgeSource_ownerProjectId_fkey" FOREIGN KEY ("ownerProjectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeSourceFolder" ADD CONSTRAINT "KnowledgeSourceFolder_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "KnowledgeSource"("id") ON DELETE CASCADE ON UPDATE CASCADE;
