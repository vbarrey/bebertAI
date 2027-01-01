-- AlterTable
ALTER TABLE "Document" ADD COLUMN     "sourceModifiedTime" TEXT;

-- AlterTable
ALTER TABLE "KnowledgeSource" ADD COLUMN     "removalWindowCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "removalWindowStart" TIMESTAMP(3);
