import "server-only";

import { mkdirSync } from "node:fs";
import path from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import postgres from "postgres";

// Relative `.ts` imports, not `@/`, so plain Node can load this module too (`pnpm chat`
// runs it with --conditions=react-server, under which `server-only` is an empty module).
import { config } from "./config.ts";
import { CHUNKS_SCHEMA, SCHEMA, TENANCY } from "./schema.ts";

/**
 * The database. `config.databaseUrl` picks it:
 * - a `postgres://` URL: that Postgres server, through postgres.js
 * - `memory://`: an in-memory PGlite database, gone when the process ends (tests)
 * - unset: an embedded PGlite database stored in `.data/pg`
 * PGlite loads the pgvector extension, so `CREATE EXTENSION vector` works there as on
 * a Postgres server that has pgvector installed (Neon has it).
 *
 * Rows are separated by tenant, the customer this deployment serves (`config.customer`).
 * The owner (the URL's user) applies the schema first (`applySchema`), and the app then
 * queries as `workbot_app` with `app.tenant` set to that customer, so row-level security
 * shows and accepts only the customer's rows (TENANCY, src/lib/schema.ts). On a
 * Postgres server that is a second connection, started with
 * `-c role=workbot_app -c app.tenant=<customer>`; an embedded database has one
 * connection, so the owner steps down to the role on it.
 */

/** A row as an object, keyed by column name. */
export type Row = Record<string, unknown>;

/** Runs one statement with its parameters. */
export type Run = (text: string, params: unknown[]) => Promise<Row[]>;

/** The role the app queries as: it owns no table and bypasses no policy. */
export const APP_ROLE = "workbot_app";

const EMBEDDED_DIR = path.join(".data", "pg");

// One open database per URL, kept on globalThis so hot reloading in development reuses
// it: PGlite allows a single open instance per directory.
const cache = globalThis as typeof globalThis & {
  workbotDatabases?: Map<string, Promise<Run>>;
};

/**
 * Applies the whole schema as the owner: SCHEMA, then the knowledge chunks (skipped on
 * a server that offers no pgvector, so the rest of the app works there; any other
 * failure throws), then TENANCY, which
 * covers every table there is. The owner's app.tenant must already be set: rows written
 * before the tenant column existed take it.
 */
export async function applySchema(run: Run): Promise<void> {
  for (const statement of SCHEMA) await run(statement, []);
  const [vector] = await run(
    "SELECT 1 FROM pg_available_extensions WHERE name = 'vector'",
    [],
  );
  if (vector) for (const statement of CHUNKS_SCHEMA) await run(statement, []);
  else console.warn("The server has no pgvector, so knowledge search fails.");
  for (const statement of TENANCY) await run(statement, []);
}

function postgresRun(url: string, options: string, max?: number) {
  // Silence notices such as "relation already exists, skipping" from the schema.
  const sql = postgres(url, {
    max,
    onnotice: () => {},
    connection: { options },
  });
  const run: Run = async (text, params) => [
    // simple: false sends the statement with the extended protocol even without
    // parameters, which, like PGlite, refuses more than one statement.
    ...(await sql.unsafe(text, params as postgres.ParameterOrJSON<never>[], {
      simple: false,
    })),
  ];
  return { run, end: () => sql.end() };
}

/** A PGlite database as a Run. */
export function pgliteRun(db: PGlite): Run {
  return async (text, params) => (await db.query<Row>(text, params)).rows;
}

function embedded(url: string | null): PGlite {
  if (url) return new PGlite(url, { extensions: { vector } });
  // PGlite does not create missing parent folders, so make .data/pg first.
  const dir = path.join(process.cwd(), EMBEDDED_DIR);
  mkdirSync(dir, { recursive: true });
  return new PGlite(dir, { extensions: { vector } });
}

async function open(url: string | null): Promise<Run> {
  // config.customer is lowercase letters, digits and dashes, so it is safe in options.
  const tenant = config.customer;
  if (url?.startsWith("postgres")) {
    const owner = postgresRun(url, `-c app.tenant=${tenant}`, 1);
    try {
      await applySchema(owner.run);
    } finally {
      await owner.end();
    }
    return postgresRun(url, `-c role=${APP_ROLE} -c app.tenant=${tenant}`).run;
  }

  const run = pgliteRun(embedded(url));
  await run(`SELECT set_config('app.tenant', $1, false)`, [tenant]);
  await applySchema(run);
  await run(`SET ROLE ${APP_ROLE}`, []);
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
