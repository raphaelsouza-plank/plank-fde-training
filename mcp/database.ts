/**
 * Entry point for the database MCP server: `node mcp/database.ts`.
 *
 * Opens a read-only connection to DATABASE_URL (a postgres:// URL) and serves
 * `databaseServer` from `src/mcp/database.ts` over stdio, for MCP clients such as
 * Claude Code. It runs in plain Node, outside Next.js, so it cannot use `src/lib/db.ts`
 * or `src/lib/config.ts` (both are server-only); it reads DATABASE_URL itself, from the
 * environment, which `pnpm mcp:database` fills from `.env.local` (`--env-file-if-exists`).
 *
 * stdout carries the MCP protocol, so everything else goes to stderr.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import postgres from "postgres";

import { CUSTOMER_ID, DEFAULT_CUSTOMER } from "../src/lib/customer-id.ts";
import { databaseServer, type Query } from "../src/mcp/database.ts";

const url = process.env.DATABASE_URL?.trim();
if (!url || !/^postgres(ql)?:\/\//.test(url)) {
  console.error(
    "workbot-database: set DATABASE_URL to a postgres:// URL (in the environment or .env.local).",
  );
  process.exit(1);
}

// The deployment's customer, as src/lib/config.ts reads it: row-level security shows
// only that tenant's rows, and only to a connection that names it (src/lib/schema.ts).
const tenant = process.env.CUSTOMER?.trim() || DEFAULT_CUSTOMER;
if (!CUSTOMER_ID.test(tenant)) {
  console.error(
    `workbot-database: CUSTOMER is "${tenant}"; expected lowercase letters, digits and dashes.`,
  );
  process.exit(1);
}

// src/lib/db.ts's APP_ROLE, which plain Node can't load here.
const APP_ROLE = "workbot_app";

const sql = postgres(url, {
  max: 1,
  onnotice: () => {},
  connection: {
    application_name: "workbot-database-mcp",
    // As the app queries: workbot_app, for this deployment's tenant.
    options: `-c role=${APP_ROLE} -c app.tenant=${tenant}`,
    // Every transaction is read-only, so Postgres itself rejects any write, including
    // one made by a function called from a SELECT.
    default_transaction_read_only: true,
    // An agent's runaway query is cancelled after 10 seconds.
    statement_timeout: 10_000,
  },
});

// Each query runs in a transaction that first sets the role and the tenant again, so
// nothing an earlier query changed carries over to the next.
const pinned = (text: string, params: unknown[]) =>
  sql.begin(async (tx) => {
    await tx.unsafe(
      "SELECT set_config('role', $1, true), set_config('app.tenant', $2, true)",
      [APP_ROLE, tenant],
    );
    // simple: false: one statement per call, even without parameters.
    return [
      ...(await tx.unsafe(text, params as postgres.ParameterOrJSON<never>[], {
        simple: false,
      })),
    ];
  });

const query: Query = (text, params = []) =>
  pinned(text, params).catch((error: unknown) => {
    // The app creates workbot_app when it first opens this database.
    if (String(error).includes(`role "${APP_ROLE}" does not exist`)) {
      throw new Error(
        `${error} Start the app once on this database (pnpm dev) to create it.`,
      );
    }
    throw error;
  });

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
