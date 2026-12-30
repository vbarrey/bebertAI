import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

import { createTestDatabase } from "@/lib/test-database";

import { createPrismaClient, SERIALIZABLE } from "./prisma";

const database = createTestDatabase("prisma");

// Two clients: two connections, like the app and the worker.
const app = createPrismaClient(database.url);
const worker = createPrismaClient(database.url);

describe("serializable transactions", () => {
  after(async () => {
    await Promise.all([app.$disconnect(), worker.$disconnect()]);
    await database.drop();
  });

  it("runs again a transaction whose check another process changed before it wrote", async () => {
    await app.user.create({ data: { id: "u", name: "u", email: "u@example.com" } });

    let attempts = 0;
    await app.$transaction(async (tx) => {
      attempts++;
      const count = await tx.project.count();

      // The worker writes in a serializable transaction of its own between the read and the write, on the first
      // attempt only: the two cannot both have read the same count.
      if (attempts === 1) {
        await worker.$transaction(async (other) => {
          await other.project.count();
          await other.project.create({ data: { userId: "u", name: "par le worker" } });
        }, SERIALIZABLE);
      }

      await tx.project.create({ data: { userId: "u", name: `par l'app ${attempts} après ${count}` } });
    }, SERIALIZABLE);

    assert.equal(attempts, 2);
    assert.deepEqual((await app.project.findMany({ orderBy: { createdAt: "asc" } })).map((project) => project.name), ["par le worker", "par l'app 2 après 1"]);
  });
});
