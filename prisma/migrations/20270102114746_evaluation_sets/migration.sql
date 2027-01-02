-- CreateEnum
CREATE TYPE "EvalSetStatus" AS ENUM ('GENERATING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "EvalCategory" AS ENUM ('FACT', 'VAGUE', 'SYNTHESIS', 'TIMELINE', 'IMAGES', 'NO_ANSWER', 'CONVERSATION');

-- CreateEnum
CREATE TYPE "EvalQuestionStatus" AS ENUM ('TO_REVIEW', 'VALIDATED', 'DISCARDED');

-- CreateTable
CREATE TABLE "EvalSet" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "sourceName" TEXT NOT NULL,
    "status" "EvalSetStatus" NOT NULL DEFAULT 'GENERATING',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "total" INTEGER NOT NULL,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "EvalSet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EvalQuestion" (
    "id" TEXT NOT NULL,
    "setId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "category" "EvalCategory" NOT NULL,
    "turns" JSONB NOT NULL,
    "holdout" BOOLEAN NOT NULL DEFAULT false,
    "status" "EvalQuestionStatus" NOT NULL DEFAULT 'TO_REVIEW',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EvalQuestion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EvalSet_projectId_key" ON "EvalSet"("projectId");

-- CreateIndex
CREATE INDEX "EvalQuestion_setId_position_idx" ON "EvalQuestion"("setId", "position");

-- AddForeignKey
ALTER TABLE "EvalSet" ADD CONSTRAINT "EvalSet_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvalSet" ADD CONSTRAINT "EvalSet_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvalQuestion" ADD CONSTRAINT "EvalQuestion_setId_fkey" FOREIGN KEY ("setId") REFERENCES "EvalSet"("id") ON DELETE CASCADE ON UPDATE CASCADE;
