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
 * The interactive transactions run at PostgreSQL's default isolation (read committed). The few whose check must hold
 * until they write (a status checked, then changed) ask for serializable: PostgreSQL then fails one of two
 * conflicting transactions, as it may fail one of two deadlocked ones. It is run again, its function only touches
 * the database. Not every transaction is serializable: concurrent imports inserting into the same index pages would
 * fail one another.
 */
function retryConflictingTransactions(client: PrismaClient): PrismaClient {
  const transaction = client.$transaction.bind(client) as (...args: unknown[]) => Promise<unknown>;

  client.$transaction = (async (...args: unknown[]) => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await transaction(...args);
      } catch (error) {
        if (typeof args[0] !== "function" || !isTransactionConflict(error) || attempt === CONFLICT_ATTEMPTS) throw error;
        await new Promise((resolve) => setTimeout(resolve, attempt * 50 + Math.random() * 100));
      }
    }
  }) as PrismaClient["$transaction"];

  return client;
}

export function createPrismaClient(url = env.DATABASE_URL) {
  return retryConflictingTransactions(new PrismaClient({
    log: env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
    adapter: new PrismaPg({ connectionString: url }),
  }));
}

// On globalThis: one client per process, shared by the pages, the routes and instrumentation, each bundled with its
// own copy of this module, and kept across hot reloads in development.
export const prisma = (globalForPrisma.prisma ??= createPrismaClient());

// For the transactions whose check must hold until they write (see retryConflictingTransactions).
export const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };
