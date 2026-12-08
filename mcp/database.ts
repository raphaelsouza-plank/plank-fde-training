/**
 * Entry point for the database MCP server: `node mcp/database.ts`.
 *
 * Opens a read-only connection to DATABASE_URL (a postgres:// URL) and serves
 * `databaseServer` from `src/mcp/database.ts` over stdio, for MCP clients such as
 * Claude Code. It runs in plain Node, outside Next.js, so it cannot use `src/lib/db.ts`
 * or `src/lib/config.ts` (both are server-only); it reads DATABASE_URL itself, from the
 * environment or `.env.local`.
 *
 * stdout carries the MCP protocol, so everything else goes to stderr.
 */
import { existsSync } from "node:fs";

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import postgres from "postgres";

import { databaseServer, type Query } from "../src/mcp/database.ts";

const ENV_FILE = new URL("../.env.local", import.meta.url);
if (!process.env.DATABASE_URL && existsSync(ENV_FILE)) {
  process.loadEnvFile(ENV_FILE);
}

const url = process.env.DATABASE_URL?.trim();
if (!url || !/^postgres(ql)?:\/\//.test(url)) {
  console.error(
    "workbot-database: set DATABASE_URL to a postgres:// URL (in the environment or .env.local).",
  );
  process.exit(1);
}

const sql = postgres(url, {
  max: 1,
  onnotice: () => {},
  connection: {
    application_name: "workbot-database-mcp",
    // Every transaction is read-only, so Postgres itself rejects any write, including
    // one made by a function called from a SELECT.
    default_transaction_read_only: true,
    // An agent's runaway query is cancelled after 10 seconds.
    statement_timeout: 10_000,
  },
});

const query: Query = async (text, params = []) => [
  // simple: false: one statement per call, even without parameters.
  ...(await sql.unsafe(text, params as postgres.ParameterOrJSON<never>[], {
    simple: false,
  })),
];

const server = databaseServer(query);

async function shutdown() {
  await server.close();
  await sql.end({ timeout: 5 });
  process.exit(0);
}
process.stdin.on("close", shutdown);
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await server.connect(new StdioServerTransport());
console.error("workbot-database: serving on stdio (read-only).");
