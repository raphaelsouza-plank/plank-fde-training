import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

/**
 * An MCP server over WorkBot's database, for agents to explore it: read-only queries,
 * the schema, a closer look at one table, and the list of tables as a resource.
 *
 * It takes the query function instead of importing `src/lib/db.ts`, so it runs against
 * whatever database it is given: the app's `query` in a server process, or an in-memory
 * database in tests. Only the `public` schema is visible.
 */

/** Runs one SQL statement with `$1`…`$n` bound to `params`; resolves to the rows. */
export type Query = (
  text: string,
  params?: unknown[],
) => Promise<Record<string, unknown>[]>;

/** The most rows the query tool returns. */
export const MAX_ROWS = 100;

/** How many example rows describe-table returns. */
export const SAMPLE_ROWS = 5;

/** Values JSON cannot hold: bigint (e.g. from count) becomes a string. */
function toJson(value: unknown): string {
  return JSON.stringify(
    value,
    (_, v: unknown) => (typeof v === "bigint" ? v.toString() : v),
    2,
  );
}

function result(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: toJson(value) }] };
}

function failure(message: string): CallToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A double-quoted SQL identifier, for a name already checked to be a real table. */
function identifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/** The base tables in the public schema, by name. */
async function listTables(query: Query): Promise<string[]> {
  const rows = await query(
    `SELECT table_name AS name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
     ORDER BY table_name`,
  );
  return rows.map((row) => String(row.name));
}

async function listColumns(query: Query, table?: string) {
  return query(
    `SELECT table_name AS "table", column_name AS name, data_type AS type,
            is_nullable = 'YES' AS nullable, column_default AS "default"
     FROM information_schema.columns
     WHERE table_schema = 'public' AND ($1::text IS NULL OR table_name = $1)
     ORDER BY table_name, ordinal_position`,
    [table ?? null],
  );
}

async function listConstraints(query: Query) {
  return query(
    `SELECT c.relname AS "table", con.conname AS name,
            CASE con.contype
              WHEN 'p' THEN 'primary key' WHEN 'f' THEN 'foreign key'
              WHEN 'u' THEN 'unique' WHEN 'c' THEN 'check'
              WHEN 'x' THEN 'exclusion' WHEN 'n' THEN 'not null'
              ELSE con.contype::text
            END AS type,
            pg_get_constraintdef(con.oid) AS definition
     FROM pg_constraint con
     JOIN pg_class c ON c.oid = con.conrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
     ORDER BY c.relname, con.conname`,
  );
}

/** Drops the table name from each row, for output already grouped by table. */
function withoutTable(rows: Record<string, unknown>[]) {
  return rows.map((row) => {
    const rest = { ...row };
    delete rest.table;
    return rest;
  });
}

export function databaseServer(query: Query): McpServer {
  const server = new McpServer({ name: "workbot-database", version: "0.1.0" });

  server.registerTool(
    "query",
    {
      title: "Run a read-only query",
      description: `Runs one read-only SQL statement (a SELECT, optionally with WITH) against WorkBot's Postgres database and returns up to ${MAX_ROWS} rows as JSON. Pass values as params and refer to them as $1, $2, … in the SQL.`,
      inputSchema: {
        sql: z
          .string()
          .min(1)
          .describe(
            "One SELECT statement, e.g. SELECT team, count(*) FROM requests GROUP BY team",
          ),
        params: z
          .array(z.unknown())
          .optional()
          .describe("Values for $1, $2, … in the SQL, in order"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ sql, params }) => {
      // Wrapping the statement as a subquery keeps it to one read-only SELECT: a second
      // statement, or an INSERT/UPDATE/DELETE, is a syntax error inside the parentheses.
      // The line breaks keep a trailing "-- comment" from swallowing the ")".
      const statement = sql.trim().replace(/;+\s*$/, "");
      // set_config, called from a SELECT, changes the session's tenant or role (row-
      // level security, src/lib/schema.ts), so it is refused. Best effort, not a
      // boundary: dynamic SQL (query_to_xml) gets past a check on the text. The entry
      // point sets the role and tenant again before every query, so a change lasts one
      // query at most; the boundary is the owner's credentials, which this server holds.
      if (/set_config/i.test(statement)) {
        return failure(
          "The query calls set_config, which could change the tenant or the role: refused.",
        );
      }
      try {
        const rows = await query(
          `SELECT * FROM (\n${statement}\n) AS result LIMIT ${MAX_ROWS + 1}`,
          params ?? [],
        );
        return result({
          rows: rows.slice(0, MAX_ROWS),
          rowCount: Math.min(rows.length, MAX_ROWS),
          truncated: rows.length > MAX_ROWS,
        });
      } catch (error) {
        return failure(`The query failed: ${message(error)}`);
      }
    },
  );

  server.registerTool(
    "schema",
    {
      title: "Database schema",
      description:
        "Every table in the public schema with its columns (from information_schema) and constraints (from pg_constraint): primary keys, foreign keys, unique and check constraints.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const [tables, columns, constraints] = await Promise.all([
          listTables(query),
          listColumns(query),
          listConstraints(query),
        ]);
        return result({
          tables: Object.fromEntries(
            tables.map((table) => [
              table,
              {
                columns: withoutTable(columns.filter((c) => c.table === table)),
                constraints: withoutTable(
                  constraints.filter((c) => c.table === table),
                ),
              },
            ]),
          ),
        });
      } catch (error) {
        return failure(`Could not read the schema: ${message(error)}`);
      }
    },
  );

  server.registerTool(
    "describe-table",
    {
      title: "Describe a table",
      description: `One table's columns, how many rows it has, and ${SAMPLE_ROWS} sample rows.`,
      inputSchema: {
        table: z.string().min(1).describe("A table name from db://tables"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ table }) => {
      try {
        // Only names of real tables reach the SQL text, and they are quoted.
        const tables = await listTables(query);
        if (!tables.includes(table)) {
          return failure(
            `Unknown table "${table}". Tables: ${tables.join(", ") || "none"}.`,
          );
        }
        const name = identifier(table);
        const [columns, [count], samples] = await Promise.all([
          listColumns(query, table),
          query(`SELECT count(*)::bigint AS rows FROM ${name}`),
          query(`SELECT * FROM ${name} LIMIT ${SAMPLE_ROWS}`),
        ]);
        return result({
          table,
          columns: withoutTable(columns),
          rowCount: Number(count?.rows ?? 0),
          sampleRows: samples,
        });
      } catch (error) {
        return failure(`Could not describe "${table}": ${message(error)}`);
      }
    },
  );

  server.registerResource(
    "tables",
    "db://tables",
    {
      title: "Tables",
      description:
        "The names of the tables in WorkBot's database (public schema).",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: toJson({ tables: await listTables(query) }),
        },
      ],
    }),
  );

  return server;
}
