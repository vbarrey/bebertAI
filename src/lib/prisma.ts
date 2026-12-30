// Never in a browser bundle: importing it from a Client Component fails the build.
import "server-only";

import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "@prisma/client";

import { env } from "@/lib/env";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

const CONFLICT_ATTEMPTS = 5;

// A serialization failure or a deadlock (P2034): the transaction was rolled back, it can run again.
export function isTransactionConflict(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034";
}

/**
 * The interactive transactions read before they write (a status checked, then changed): they run serializable, as
 * they did on SQLite, so that two processes cannot both pass the same check. PostgreSQL then fails one of two
 * conflicting transactions; it is run again, its function only touches the database. The batch ones start with a
 * write and keep the default isolation (read committed).
 */
function serializeInteractiveTransactions(client: PrismaClient): PrismaClient {
  const transaction = client.$transaction.bind(client) as (...args: unknown[]) => Promise<unknown>;

  client.$transaction = (async (...args: unknown[]) => {
    const interactive = typeof args[0] === "function";
    if (interactive) {
      args[1] = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, ...(args[1] as object | undefined) };
    }

    for (let attempt = 1; ; attempt++) {
      try {
        return await transaction(...args);
      } catch (error) {
        if (!interactive || !isTransactionConflict(error) || attempt === CONFLICT_ATTEMPTS) throw error;
        await new Promise((resolve) => setTimeout(resolve, attempt * 50 + Math.random() * 100));
      }
    }
  }) as PrismaClient["$transaction"];

  return client;
}

export function createPrismaClient(url = env.DATABASE_URL) {
  return serializeInteractiveTransactions(new PrismaClient({
    log: env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
    adapter: new PrismaPg({ connectionString: url }),
  }));
}

// On globalThis: one client per process, shared by the pages, the routes and instrumentation, each bundled with its
// own copy of this module, and kept across hot reloads in development.
export const prisma = (globalForPrisma.prisma ??= createPrismaClient());
