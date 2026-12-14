import "server-only";

import { mkdirSync } from "node:fs";
import path from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import postgres from "postgres";

// Relative `.ts` imports, not `@/`, so plain Node can load this module too (`pnpm chat`
// runs it with --conditions=react-server, under which `server-only` is an empty module).
import { config } from "./config.ts";
import { SCHEMA } from "./schema.ts";

/**
 * The database. `config.databaseUrl` picks it:
 * - a `postgres://` URL: that Postgres server, through postgres.js
 * - `memory://`: an in-memory PGlite database, gone when the process ends (tests)
 * - unset: an embedded PGlite database stored in `.data/pg`
 * PGlite loads the pgvector extension, so `CREATE EXTENSION vector` works there as on
 * a Postgres server that has pgvector installed (Neon has it).
 * Opening a database runs every statement in `SCHEMA` first, so it is always ready.
 */

/** A row as an object, keyed by column name. */
export type Row = Record<string, unknown>;

type Run = (text: string, params: unknown[]) => Promise<Row[]>;

const EMBEDDED_DIR = path.join(".data", "pg");

// One open database per URL, kept on globalThis so hot reloading in development reuses
// it: PGlite allows a single open instance per directory.
const cache = globalThis as typeof globalThis & {
  workbotDatabases?: Map<string, Promise<Run>>;
};

function connect(url: string | null): Run {
  if (url?.startsWith("postgres")) {
    // Silence notices such as "relation already exists, skipping" from the schema.
    const sql = postgres(url, { onnotice: () => {} });
    return async (text, params) => [
      // simple: false sends the statement with the extended protocol even without
      // parameters, which, like PGlite, refuses more than one statement.
      ...(await sql.unsafe(text, params as postgres.ParameterOrJSON<never>[], {
        simple: false,
      })),
    ];
  }
  if (url) return pglite(new PGlite(url, { extensions: { vector } }));

  // PGlite does not create missing parent folders, so make .data/pg first.
  const dir = path.join(process.cwd(), EMBEDDED_DIR);
  mkdirSync(dir, { recursive: true });
  return pglite(new PGlite(dir, { extensions: { vector } }));
}

function pglite(db: PGlite): Run {
  return async (text, params) => (await db.query<Row>(text, params)).rows;
}

async function open(url: string | null): Promise<Run> {
  const run = connect(url);
  for (const statement of SCHEMA) await run(statement, []);
  return run;
}

function database(): Promise<Run> {
  const url = config.databaseUrl;
  const databases = (cache.workbotDatabases ??= new Map());
  const key = url ?? EMBEDDED_DIR;

  let db = databases.get(key);
  if (!db) {
    db = open(url);
    databases.set(key, db);
    // A failed open (server down, bad schema) is retried on the next query.
    db.catch(() => databases.delete(key));
  }
  return db;
}

/**
 * Runs one SQL statement, with `$1` … `$n` bound to `params` in order, and returns the
 * rows it produced as objects keyed by column name (an empty array if none).
 * Values never go into `text`: always pass them as parameters.
 */
export async function query<T extends Row = Row>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const run = await database();
  return (await run(text, params)) as T[];
}
