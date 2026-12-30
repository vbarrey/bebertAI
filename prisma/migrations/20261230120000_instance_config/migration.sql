-- Providers, models and pipeline become the instance's: the oldest admin's are kept, the other users' providers are
-- deleted. ADMIN below is that admin, NULL without any admin: IS NOT (not <>) then matches every row, so a fresh
-- instance loses every provider and pipeline.

-- The other users' indexed documents whose vectors differ from what the admin's pipeline would store: their own
-- embedding provider type, model or sparse setting, or their extraction or chunking. Provider ids always differ from a
-- user to another, hence the type. Their collection is deleted at start-up (dropStaleChunksCollections). A pipeline of
-- the old embedding.{document,request} shape has no providerId: no join, reindexed.
UPDATE "Document" SET "indexingStatus" = 'NEEDREINDEX'
WHERE "indexingStatus" = 'PROCESSED'
  AND "userId" IS NOT (SELECT "id" FROM "User" WHERE "role" = 'admin' ORDER BY "createdAt" LIMIT 1)
  AND "userId" NOT IN (
    SELECT "u"."userId"
    FROM "PipelineParameters" "u"
    JOIN "AIProvider" "up" ON "up"."id" = json_extract("u"."parameters", '$.embedding.providerId')
    JOIN "PipelineParameters" "a" ON "a"."userId" = (SELECT "id" FROM "User" WHERE "role" = 'admin' ORDER BY "createdAt" LIMIT 1)
    JOIN "AIProvider" "ap" ON "ap"."id" = json_extract("a"."parameters", '$.embedding.providerId')
    WHERE "up"."type" = "ap"."type"
      AND json_extract("u"."parameters", '$.embedding.modelName') = json_extract("a"."parameters", '$.embedding.modelName')
      AND json_extract("u"."parameters", '$.embedding.sparse') IS json_extract("a"."parameters", '$.embedding.sparse')
      AND json_extract("u"."parameters", '$.extraction') IS json_extract("a"."parameters", '$.extraction')
      AND json_extract("u"."parameters", '$.chunking') IS json_extract("a"."parameters", '$.chunking')
  );

-- The conversations on a model about to be deleted go to the admin's generation model, NULL when it is not one of
-- theirs (NULL already means the pipeline's generation model).
UPDATE "Conversation" SET "modelId" = (
  SELECT "m"."id" FROM "AIModel" "m"
  JOIN "PipelineParameters" "a" ON "a"."userId" = (SELECT "id" FROM "User" WHERE "role" = 'admin' ORDER BY "createdAt" LIMIT 1)
  WHERE "m"."providerId" = json_extract("a"."parameters", '$.generation.providerId')
    AND "m"."name" = json_extract("a"."parameters", '$.generation.modelName'))
WHERE "modelId" IN (
  SELECT "m"."id" FROM "AIModel" "m" JOIN "AIProvider" "p" ON "m"."providerId" = "p"."id"
  WHERE "p"."userId" IS NOT (SELECT "id" FROM "User" WHERE "role" = 'admin' ORDER BY "createdAt" LIMIT 1));

-- The other users' providers and their models.
UPDATE "AIProvider" SET "defaultModelId" = NULL WHERE "userId" IS NOT (SELECT "id" FROM "User" WHERE "role" = 'admin' ORDER BY "createdAt" LIMIT 1);
DELETE FROM "_AIModelToAIModelCapability" WHERE "A" IN (SELECT "m"."id" FROM "AIModel" "m" JOIN "AIProvider" "p" ON "m"."providerId" = "p"."id" WHERE "p"."userId" IS NOT (SELECT "id" FROM "User" WHERE "role" = 'admin' ORDER BY "createdAt" LIMIT 1));
DELETE FROM "AIModel" WHERE "providerId" IN (SELECT "id" FROM "AIProvider" WHERE "userId" IS NOT (SELECT "id" FROM "User" WHERE "role" = 'admin' ORDER BY "createdAt" LIMIT 1));
DELETE FROM "AIProvider" WHERE "userId" IS NOT (SELECT "id" FROM "User" WHERE "role" = 'admin' ORDER BY "createdAt" LIMIT 1);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_PipelineParameters" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT DEFAULT 1,
    "parameters" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
-- The admin's pipeline becomes the instance's single row; none without admin: recreated unset at the first read.
INSERT INTO "new_PipelineParameters" ("id", "parameters", "createdAt", "updatedAt")
SELECT 1, "parameters", "createdAt", "updatedAt" FROM "PipelineParameters"
WHERE "userId" = (SELECT "id" FROM "User" WHERE "role" = 'admin' ORDER BY "createdAt" LIMIT 1);
DROP TABLE "PipelineParameters";
ALTER TABLE "new_PipelineParameters" RENAME TO "PipelineParameters";
CREATE TABLE "new_User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "emailVerified" BOOLEAN NOT NULL DEFAULT false,
    "image" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "role" TEXT,
    "banned" BOOLEAN DEFAULT false,
    "banReason" TEXT,
    "banExpires" DATETIME
);
INSERT INTO "new_User" ("banExpires", "banReason", "banned", "createdAt", "email", "emailVerified", "id", "image", "name", "role", "updatedAt") SELECT "banExpires", "banReason", "banned", "createdAt", "email", "emailVerified", "id", "image", "name", "role", "updatedAt" FROM "User";
DROP TABLE "User";
ALTER TABLE "new_User" RENAME TO "User";
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE TABLE "new_AIProvider" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "type" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "configuration" JSONB NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "defaultModelId" TEXT,
    CONSTRAINT "AIProvider_defaultModelId_fkey" FOREIGN KEY ("defaultModelId") REFERENCES "AIModel" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_AIProvider" ("configuration", "createdAt", "defaultModelId", "description", "enabled", "id", "isDefault", "name", "source", "type", "updatedAt") SELECT "configuration", "createdAt", "defaultModelId", "description", "enabled", "id", "isDefault", "name", "source", "type", "updatedAt" FROM "AIProvider";
DROP TABLE "AIProvider";
ALTER TABLE "new_AIProvider" RENAME TO "AIProvider";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
