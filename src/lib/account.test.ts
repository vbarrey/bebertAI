import assert from "node:assert/strict";
import { after, before, it } from "node:test";

import { createTestDatabase } from "@/lib/test-database";

// A database of its own, created before the modules reading DATABASE_URL are loaded.
const database = createTestDatabase("account");

let prisma: typeof import("@/lib/prisma").prisma;
let account: typeof import("./account");

before(async () => {
  ({ prisma } = await import("@/lib/prisma"));
  account = await import("./account");

  for (const name of ["alice", "bob"]) {
    await prisma.user.create({ data: { id: name, name, email: `${name}@example.com`, role: "admin" } });
    const project = await prisma.project.create({ data: { userId: name, name: "Moteurs" } });
    const document = await prisma.document.create({
      data: { userId: name, displayName: "rapport", format: "TXT", checksum: name, sourceType: "LOCAL", indexingStatus: "PROCESSED" },
    });
    await prisma.projectDocument.create({ data: { projectId: project.id, documentId: document.id } });
    await prisma.knowledgeSource.create({ data: { userId: name, name: "Archives", driveFolderId: `folder-${name}` } });
    await prisma.conversation.create({
      data: { userId: name, projectId: project.id, messages: { create: { role: "USER", content: "Bonjour" } } },
    });
  }
});

after(async () => {
  await prisma.$disconnect();
  await database.drop();
});

it("refuses the last admin able to sign in", async () => {
  assert.equal(await account.isLastAdmin("alice"), false);
  await prisma.user.update({ where: { id: "bob" }, data: { banned: true } });
  assert.equal(await account.isLastAdmin("alice"), true);
});

it("erases the user's data and only theirs, then the user row can go", async () => {
  await account.deleteUserData("alice");
  await prisma.user.delete({ where: { id: "alice" } });

  const counts = async (userId: string) => [
    await prisma.document.count({ where: { userId } }),
    await prisma.project.count({ where: { userId } }),
    await prisma.conversation.count({ where: { userId } }),
    await prisma.knowledgeSource.count({ where: { userId } }),
  ];
  assert.deepEqual(await counts("alice"), [0, 0, 0, 0]);
  assert.deepEqual(await counts("bob"), [1, 1, 1, 1]);
  assert.equal(await prisma.message.count(), 1);
});
