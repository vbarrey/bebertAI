/**
 * Copies the data of a SQLite database of Bebert AI (up to 0.4.x) into the PostgreSQL database of DATABASE_URL, which
 * must be migrated (npx prisma migrate deploy) and empty: ids, dates, JSON and binary values kept as they are. One
 * transaction: the row counts and a few values are checked before it commits, nothing is written otherwise.
 * The SQLite file is only read. Usage: npx tsx scripts/migrate-sqlite-to-postgres.ts <bebertai.db>
 */
import "dotenv/config";
import { readdirSync } from "node:fs";
import path from "node:path";

import Database from "better-sqlite3";
import { Client } from "pg";

// Parents before their children. AIProvider.defaultModelId points to AIModel, its child: set once the models are in.
const TABLES = [
  "User", "Invitation", "Session", "Account", "Verification", "RateLimit", "PipelineParameters",
  "AIModelCapability", "AIProvider", "AIModel", "_AIModelToAIModelCapability",
  "Project", "Conversation", "Message", "Document", "ProjectDocument", "Chunk", "EmbeddingCache",
  "GoogleDriveConnection", "IndexingJob", "BundleJob",
];
const DEFERRED = { table: "AIProvider", column: "defaultModelId" };
// Created after the last SQLite version: nothing to copy.
const POSTGRES_ONLY = ["MessageAttachment", "KnowledgeSource", "KnowledgeSourceFolder", "EvalSet", "EvalQuestion", "EvalRun", "EvalResult"];

// Values per INSERT: PostgreSQL takes 65,535 parameters at most.
const PARAMETERS_PER_INSERT = 30_000;

const SQLITE_MIGRATIONS = path.join(__dirname, "..", "prisma", "migrations-sqlite");

type Column = { name: string; type: string };

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** A SQLite value as PostgreSQL reads it for a column of this type. */
function toPostgres(value: unknown, type: string): unknown {
  if (value === null) return null;
  if (type === "boolean") return Number(value) !== 0;
  if (type.startsWith("timestamp")) {
    // Prisma wrote ISO dates; a CURRENT_TIMESTAMP default "2026-10-24 15:38:56", in UTC; older ones, milliseconds.
    const date = typeof value === "string"
      ? new Date(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value) ? `${value.replace(" ", "T")}Z` : value)
      : new Date(Number(value));
    if (Number.isNaN(date.getTime())) throw new Error(`Date illisible : ${String(value)}`);
    // Without its zone: the columns are UTC dates without time zone.
    return date.toISOString().slice(0, -1);
  }
  if (typeof value === "bigint") return value.toString();
  // PostgreSQL refuses the NUL character in a text, and its escape in a JSON string: SQLite kept them.
  if (typeof value === "string" && type === "jsonb" && value.includes("\\u0000")) {
    return JSON.stringify(JSON.parse(value, (_, item) => (typeof item === "string" ? item.replaceAll("\0", "") : item)));
  }
  if (typeof value === "string") return value.replaceAll("\0", "");
  return value;
}

export type MigrationResult = {
  counts: Record<string, number>;
  // Rows whose NUL characters were dropped, by table.
  cleaned: Record<string, number>;
};

/** The migrations of the SQLite file must all be applied: its columns are then those of the PostgreSQL baseline. */
function checkSqliteMigrations(sqlite: Database.Database) {
  const applied = new Set(
    sqlite.prepare(`SELECT "migration_name" FROM "_prisma_migrations" WHERE "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL`)
      .all()
      .map((row) => (row as { migration_name: string }).migration_name),
  );
  const missing = readdirSync(SQLITE_MIGRATIONS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !applied.has(entry.name))
    .map((entry) => entry.name);
  if (missing.length > 0) {
    throw new Error(`Base SQLite pas à jour, migrations manquantes : ${missing.join(", ")}. Déployez d'abord la dernière version SQLite (0.4.x).`);
  }
}

export async function migrateSqliteToPostgres(sqlitePath: string, databaseUrl: string): Promise<MigrationResult> {
  const sqlite = new Database(sqlitePath, { readonly: true, fileMustExist: true });
  sqlite.defaultSafeIntegers(true);
  const pg = new Client({ connectionString: databaseUrl });
  await pg.connect();

  try {
    checkSqliteMigrations(sqlite);

    const { rows: columnRows } = await pg.query<{ table: string; name: string; type: string }>(
      `SELECT "table_name" AS "table", "column_name" AS "name", "data_type" AS "type"
       FROM "information_schema"."columns" WHERE "table_schema" = current_schema() AND "table_name" <> '_prisma_migrations'
       ORDER BY "ordinal_position"`,
    );
    const columns = new Map<string, Column[]>();
    for (const { table, name, type } of columnRows) columns.set(table, [...(columns.get(table) ?? []), { name, type }]);

    if (columns.size === 0) throw new Error("Base PostgreSQL non migrée : lancez d'abord npx prisma migrate deploy.");
    const unknown = [...columns.keys()].filter((table) => !TABLES.includes(table) && !POSTGRES_ONLY.includes(table));
    const missing = TABLES.filter((table) => !columns.has(table));
    if (unknown.length > 0 || missing.length > 0) {
      throw new Error(`Schéma PostgreSQL inattendu : tables ${[...unknown, ...missing].join(", ")}.`);
    }

    for (const table of TABLES) {
      const { rows: [{ exists }] } = await pg.query(`SELECT EXISTS (SELECT 1 FROM ${quote(table)}) AS "exists"`);
      if (exists) throw new Error(`Base PostgreSQL non vide (table ${table}) : la migration se fait sur une base neuve.`);
    }

    await pg.query("BEGIN");
    const counts: Record<string, number> = {};
    const cleaned: Record<string, number> = {};
    // Characters of the chunk texts copied (code points, as PostgreSQL counts them): compared once written.
    let chunkCharacters = 0;

    for (const table of TABLES) {
      // The columns added since the last SQLite version keep their default.
      const inSqlite = new Set((sqlite.pragma(`table_info(${quote(table)})`) as { name: string }[]).map(({ name }) => name));
      const tableColumns = columns.get(table)!.filter(({ name }) => inSqlite.has(name));
      const list = tableColumns.map(({ name }) => quote(name)).join(", ");
      const batchSize = Math.floor(PARAMETERS_PER_INSERT / tableColumns.length);
      let batch: unknown[][] = [];
      counts[table] = 0;

      const flush = async () => {
        if (batch.length === 0) return;
        const values = batch.map((row, index) =>
          `(${row.map((_, column) => `$${index * row.length + column + 1}`).join(", ")})`);
        await pg.query(`INSERT INTO ${quote(table)} (${list}) VALUES ${values.join(", ")}`, batch.flat());
        counts[table] += batch.length;
        batch = [];
      };

      for (const row of sqlite.prepare(`SELECT ${list} FROM ${quote(table)}`).iterate() as IterableIterator<Record<string, unknown>>) {
        const values = tableColumns.map(({ name, type }) =>
          table === DEFERRED.table && name === DEFERRED.column ? null : toPostgres(row[name], type));
        const withNul = tableColumns.some(({ name }) => typeof row[name] === "string" && (row[name] as string).includes("\0"))
          || tableColumns.some(({ name, type }) => type === "jsonb" && typeof row[name] === "string" && (row[name] as string).includes("\\u0000"));
        if (withNul) cleaned[table] = (cleaned[table] ?? 0) + 1;
        if (table === "Chunk") chunkCharacters += [...(row.text as string).replaceAll("\0", "")].length;
        batch.push(values);
        if (batch.length === batchSize) await flush();
      }
      await flush();
    }

    for (const row of sqlite.prepare(`SELECT "id", ${quote(DEFERRED.column)} AS "value" FROM ${quote(DEFERRED.table)} WHERE ${quote(DEFERRED.column)} IS NOT NULL`).all() as { id: string; value: string }[]) {
      await pg.query(`UPDATE ${quote(DEFERRED.table)} SET ${quote(DEFERRED.column)} = $1 WHERE "id" = $2`, [row.value, row.id]);
    }

    await verify(sqlite, pg, counts, chunkCharacters);
    await pg.query("COMMIT");
    return { counts, cleaned };
  } catch (error) {
    await pg.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    sqlite.close();
    await pg.end();
  }
}

/** The same rows on both sides, and a few values compared: the latest dates, the text of the chunks, the JSON. */
async function verify(sqlite: Database.Database, pg: Client, counts: Record<string, number>, chunkCharacters: number) {
  const single = (sql: string) => Object.values(sqlite.prepare(sql).get() as object)[0];
  const postgres = async (sql: string) => Object.values((await pg.query(sql)).rows[0])[0];

  for (const table of TABLES) {
    const expected = Number(single(`SELECT count(*) FROM ${quote(table)}`));
    const actual = Number(await postgres(`SELECT count(*) FROM ${quote(table)}`));
    if (expected !== actual || actual !== counts[table]) throw new Error(`Table ${table} : ${expected} lignes SQLite, ${actual} PostgreSQL.`);
  }

  // The same SQL on both sides; the dates written as toPostgres writes them.
  const checks: [label: string, sqlite: string, postgres: string][] = [
    ["dernière mise à jour d'un document", `SELECT max("updatedAt") FROM "Document"`, `SELECT to_char(max("updatedAt"), 'YYYY-MM-DD"T"HH24:MI:SS.MS') FROM "Document"`],
    ["taille du cache d'embeddings", `SELECT sum(length("embedding")) FROM "EmbeddingCache"`, `SELECT sum(length("embedding")) FROM "EmbeddingCache"`],
    ["modèles par défaut", `SELECT count("defaultModelId") FROM "AIProvider"`, `SELECT count("defaultModelId") FROM "AIProvider"`],
    ["sources des messages", `SELECT count("sources") FROM "Message"`, `SELECT count("sources") FROM "Message"`],
  ];
  // SQLite's length() stops at a NUL character: the chunk texts are counted as they were copied.
  const characters = Number(await postgres(`SELECT coalesce(sum(length("text")), 0) FROM "Chunk"`));
  if (characters !== chunkCharacters) throw new Error(`Contrôle « texte des chunks » : ${chunkCharacters} caractères copiés, ${characters} PostgreSQL.`);

  for (const [label, sqliteSql, postgresSql] of checks) {
    const raw = single(sqliteSql);
    const expected = raw === null ? null : String(label.startsWith("dernière") ? toPostgres(raw, "timestamp") : raw);
    const value = await postgres(postgresSql);
    const actual = value === null ? null : String(value);
    if (expected !== actual) throw new Error(`Contrôle « ${label} » : ${expected} SQLite, ${actual} PostgreSQL.`);
  }
}

if (require.main === module) {
  const sqlitePath = process.argv[2];
  if (!sqlitePath || !process.env.DATABASE_URL) {
    console.error("Usage : DATABASE_URL=postgresql://… npx tsx scripts/migrate-sqlite-to-postgres.ts <bebertai.db>");
    process.exit(1);
  }

  const start = Date.now();
  migrateSqliteToPostgres(sqlitePath, process.env.DATABASE_URL)
    .then(({ counts, cleaned }) => {
      for (const [table, count] of Object.entries(counts)) {
        console.log(`${table.padEnd(28)} ${count}${cleaned[table] ? ` (dont ${cleaned[table]} sans leurs caractères NUL)` : ""}`);
      }
      console.log(`Migration terminée et vérifiée en ${((Date.now() - start) / 1000).toFixed(1)} s.`);
    })
    .catch((error) => {
      console.error("Migration échouée, rien n'a été écrit :", error);
      process.exitCode = 1;
    });
}
