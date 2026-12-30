import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { createTestDatabase } from "@/lib/test-database";

// A database of its own (src/lib/test-database.ts): created before the modules reading DATABASE_URL are loaded.
const database = createTestDatabase("auth");
process.env.BETTER_AUTH_SECRET = "test-secret-for-the-auth-test-only-0123456789";

// Loaded in before(): the project compiles to CommonJS, without top-level await.
let auth: typeof import("@/lib/auth").auth;
let prisma: typeof import("@/lib/prisma").prisma;

describe("auth: the name a user gives himself", () => {
  let headers: Headers;

  before(async () => {
    ({ auth } = await import("@/lib/auth"));
    ({ prisma } = await import("@/lib/prisma"));

    const body = { email: "nom@example.com", password: "motdepasse1" };
    await auth.api.createUser({ body: { ...body, name: "Avant", role: "user" } });
    const signIn = await auth.api.signInEmail({ body, returnHeaders: true });
    headers = new Headers({ cookie: signIn.headers.get("set-cookie")!.split(";")[0] });
  });

  after(async () => {
    await prisma.$disconnect();
    await database.drop();
  });

  for (const name of ["", "   ", "x".repeat(101)]) {
    it(`is refused when ${name.length > 100 ? "too long" : "empty"} (${JSON.stringify(name.slice(0, 5))})`, async () => {
      await assert.rejects(auth.api.updateUser({ headers, body: { name } }), { body: { code: "INVALID_NAME", message: "Invalid name" } });
    });
  }

  it("is saved when valid, and nothing was saved before", async () => {
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { email: "nom@example.com" } })).name, "Avant");
    await auth.api.updateUser({ headers, body: { name: "Après" } });
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { email: "nom@example.com" } })).name, "Après");
  });
});
