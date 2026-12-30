import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

// A database of its own, created by the migrations: set before the modules reading DATABASE_URL are loaded.
const directory = mkdtempSync(path.join(tmpdir(), "bebert-auth-"));
process.env.DATABASE_URL = `file:${path.join(directory, "test.db").replaceAll("\\", "/")}`;
process.env.BETTER_AUTH_SECRET = "test-secret-for-the-auth-test-only-0123456789";
execSync("npx prisma migrate deploy", { env: process.env, stdio: "ignore" });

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
    rmSync(directory, { recursive: true, force: true });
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
