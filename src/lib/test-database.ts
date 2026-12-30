import { execSync } from "node:child_process";

import { Client } from "pg";

// A PostgreSQL server the tests create their databases on (README: "Tests"). No default: a guessed server could be
// someone else's.
const SERVER_URL: string = process.env.TEST_DATABASE_URL || (() => {
  throw new Error("TEST_DATABASE_URL manque : le serveur PostgreSQL des tests (README, « Tests »).");
})();

/**
 * A database of the test file's own on the test server, created by the migrations, its URL in DATABASE_URL: call it
 * before loading the modules that read DATABASE_URL. Returns the function that drops it, once its clients are closed.
 */
export function createTestDatabase(name: string): { url: string; drop: () => Promise<void> } {
  const database = `bebert_test_${name.replace(/\W/g, "_")}_${process.pid}`;
  const url = new URL(SERVER_URL);
  url.pathname = `/${database}`;
  process.env.DATABASE_URL = url.toString();

  // migrate deploy creates the database.
  execSync("npx prisma migrate deploy", { env: process.env, stdio: "ignore" });

  return {
    url: url.toString(),
    drop: async () => {
      const client = new Client({ connectionString: SERVER_URL });
      await client.connect();
      try {
        await client.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      } finally {
        await client.end();
      }
    },
  };
}
