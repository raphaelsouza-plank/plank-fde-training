import "server-only";

import {
  DuckDBInstance,
  StatementType,
  dateValueFromDate,
  timestampValueFromDate,
  type DuckDBAppender,
  type DuckDBConnection,
} from "@duckdb/node-api";

import type { ColumnType, Sheet, Value } from "./sheets";

/**
 * A sheet as a SQL table, for one question: an in-memory DuckDB holding that sheet alone,
 * as the table `sheet`, loaded through DuckDB's appender and closed when `fn` returns.
 * It is rebuilt from the sheet for every question (about 40 ms for 50,000 rows), so
 * there is no cache to evict; a query `fn` left running (the agent loop's time ran out)
 * is interrupted and waited for before the database closes.
 *
 * DuckDB starts with no file system, no extensions and its settings locked, so a query
 * reads nothing but the table. Each query must be exactly one SELECT statement, runs on
 * a connection of its own, which the 5-second limit interrupts alone, and returns at
 * most 50 rows, saying when there were more, each text cut to 500 characters and the
 * whole to about 50 KB.
 */

/** The most rows a query returns. */
export const MAX_QUERY_ROWS = 50;

/** How long a query may run before it is interrupted. */
export const QUERY_TIMEOUT_MS = 5_000;

/** The longest text a cell returns, and the most characters of JSON a query returns. */
export const MAX_CELL_LENGTH = 500;
export const MAX_RESULT_LENGTH = 50_000;

/** How much of a DuckDB error a result keeps: its first line, at most this long. */
const MAX_ERROR_LENGTH = 300;

/** What a query returned, or why it was refused or stopped. */
export type QueryResult =
  | {
      sql: string;
      ok: true;
      columns: string[];
      rows: unknown[][];
      /** More rows matched than the MAX_QUERY_ROWS returned. */
      more: boolean;
    }
  | { sql: string; ok: false; error: string };

export type Sandbox = {
  /** Runs one SELECT against the sheet; never throws for the query's own faults. */
  query(sql: string): Promise<QueryResult>;
  /** A column name as SQL needs it: quoted when it is a reserved word, as "order". */
  identifier(name: string): string;
};

/** The table every question queries. */
export const TABLE = "sheet";

/** DuckDB's reserved words, read once: they are the same in every database. */
let reserved: Set<string> | undefined;

export async function withSandbox<T>(
  sheet: Sheet,
  fn: (sandbox: Sandbox) => Promise<T>,
): Promise<T> {
  const instance = await DuckDBInstance.create(":memory:", {
    // Loading extensions or reading files would reach past the sheet.
    autoinstall_known_extensions: "false",
    autoload_known_extensions: "false",
    // A runaway query's memory, not only its time, stays bounded.
    memory_limit: "256MB",
  });
  try {
    const setup = await instance.connect();
    try {
      await load(setup, sheet);
      // After the load, which needs none of it: no file, no setting changed again.
      await setup.run("SET enable_external_access = false");
      await setup.run("SET lock_configuration = true");
      reserved ??= await reservedWords(setup);
      const words = reserved;
      const connections = new Set<DuckDBConnection>();
      const running = new Set<Promise<QueryResult>>();
      try {
        return await fn({
          query: (sql) => {
            const result = runQuery(instance, sql, connections);
            running.add(result);
            const settled = () => running.delete(result);
            void result.then(settled, settled);
            return result;
          },
          identifier: (name) => (words.has(name) ? `"${name}"` : name),
        });
      } finally {
        // A query fn stopped waiting for still holds its connection: stop it first.
        for (const connection of connections) connection.interrupt();
        await Promise.allSettled(running);
      }
    } finally {
      setup.disconnectSync();
    }
  } finally {
    instance.closeSync();
  }
}

async function load(connection: DuckDBConnection, sheet: Sheet) {
  const columns = sheet.columns
    .map((column) => `"${column.name}" ${column.type}`)
    .join(", ");
  await connection.run(`CREATE TABLE ${TABLE} (${columns})`);
  const appender = await connection.createAppender(TABLE);
  try {
    for (const row of sheet.rows) {
      sheet.columns.forEach((column, index) =>
        append(appender, column.type, row[index] ?? null),
      );
      appender.endRow();
    }
    appender.flushSync();
  } finally {
    appender.closeSync();
  }
}

/** One value into the appender, as its column's type; readSheet typed it to fit. */
function append(appender: DuckDBAppender, type: ColumnType, value: Value) {
  if (value === null) return appender.appendNull();
  switch (type) {
    case "DOUBLE":
      return appender.appendDouble(value as number);
    case "BOOLEAN":
      return appender.appendBoolean(value as boolean);
    case "DATE":
      return appender.appendDate(dateValueFromDate(value as Date));
    case "TIMESTAMP":
      return appender.appendTimestamp(timestampValueFromDate(value as Date));
    case "VARCHAR":
      return appender.appendVarchar(
        value instanceof Date ? value.toISOString() : String(value),
      );
  }
}

async function reservedWords(connection: DuckDBConnection) {
  const reader = await connection.runAndReadAll(
    "SELECT keyword_name FROM duckdb_keywords() WHERE keyword_category = 'reserved'",
  );
  return new Set(reader.getRowsJson().map(([word]) => String(word)));
}

/**
 * Runs `sql` on a connection of its own, in `connections` while it runs: refused
 * unless it is exactly one SELECT, interrupted after QUERY_TIMEOUT_MS, reading at most
 * MAX_QUERY_ROWS rows.
 */
async function runQuery(
  instance: DuckDBInstance,
  sql: string,
  connections: Set<DuckDBConnection>,
): Promise<QueryResult> {
  const connection = await instance.connect();
  connections.add(connection);
  let stopped = false;
  const timer = setTimeout(() => {
    stopped = true;
    connection.interrupt();
  }, QUERY_TIMEOUT_MS);
  try {
    const statements = await connection.extractStatements(sql);
    if (statements.count !== 1) {
      return refused(
        sql,
        `A query must be exactly one statement, not ${statements.count}.`,
      );
    }
    const prepared = await statements.prepare(0);
    try {
      if (prepared.statementType !== StatementType.SELECT) {
        return refused(
          sql,
          `Only a SELECT may run, not ${StatementType[prepared.statementType]}.`,
        );
      }
      // A SELECT can still write, through a CTE (WITH t AS (DELETE … RETURNING *)): it
      // runs in a transaction never committed, which the disconnect below rolls back.
      await connection.run("BEGIN TRANSACTION");
      // DuckDB reads whole chunks, so it may read past the limit; only the limit returns.
      const reader = await prepared.streamAndReadUntil(MAX_QUERY_ROWS + 1);
      const rows = reader.getRowsJson();
      return fitted({
        sql,
        ok: true,
        columns: reader.columnNames(),
        rows: rows.slice(0, MAX_QUERY_ROWS).map((row) => row.map(cut)),
        more: rows.length > MAX_QUERY_ROWS || !reader.done,
      });
    } finally {
      prepared.destroySync();
    }
  } catch (error) {
    return refused(
      sql,
      stopped
        ? `Stopped: the query ran past ${QUERY_TIMEOUT_MS / 1000} seconds.`
        : firstLine(error instanceof Error ? error.message : String(error)),
    );
  } finally {
    clearTimeout(timer);
    connections.delete(connection);
    connection.disconnectSync();
  }
}

/** A cell as returned: a text, or a list or struct as JSON, cut to MAX_CELL_LENGTH. */
function cut(cell: unknown): unknown {
  const text = typeof cell === "string" ? cell : JSON.stringify(cell);
  return text.length <= MAX_CELL_LENGTH
    ? cell
    : `${text.slice(0, MAX_CELL_LENGTH)}…`;
}

/**
 * The result with its last rows dropped until its JSON fits MAX_RESULT_LENGTH, measured
 * once a row; refused when the columns alone pass it.
 */
function fitted(result: Extract<QueryResult, { ok: true }>): QueryResult {
  // The JSON with no rows, then each row, and a comma between rows.
  let length = JSON.stringify({ ...result, rows: [] }).length;
  if (length > MAX_RESULT_LENGTH) {
    return refused(
      result.sql,
      `The result is over ${MAX_RESULT_LENGTH} characters even without rows: select fewer columns.`,
    );
  }
  let kept = 0;
  for (const row of result.rows) {
    length += JSON.stringify(row).length + (kept > 0 ? 1 : 0);
    if (length > MAX_RESULT_LENGTH) break;
    kept += 1;
  }
  return kept === result.rows.length
    ? result
    : { ...result, rows: result.rows.slice(0, kept), more: true };
}

/**
 * An error's first line, cut short: what went wrong, without DuckDB's internals. A
 * refused file or setting gets one fixed sentence, and any other path is blanked, so no
 * error names the server's folders or user.
 */
function firstLine(message: string): string {
  if (message.startsWith("Permission Error")) {
    return `Refused: a query may read only the table ${TABLE}.`;
  }
  return message
    .split("\n", 1)[0]!
    .replace(/(?:\/[\w.@~-]+){2,}\/?/g, "<path>")
    .slice(0, MAX_ERROR_LENGTH);
}

const refused = (sql: string, error: string): QueryResult => ({
  sql,
  ok: false,
  error,
});
