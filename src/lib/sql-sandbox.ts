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
 * there is no cache to evict and no database to close under a running query.
 *
 * DuckDB starts with no file system, no extensions and its settings locked, so a query
 * reads nothing but the table. Each query must be exactly one SELECT statement, runs on
 * a connection of its own, which the 5-second limit interrupts alone, and returns at
 * most 50 rows, saying when there were more.
 */

/** The most rows a query returns. */
export const MAX_QUERY_ROWS = 50;

/** How long a query may run before it is interrupted. */
export const QUERY_TIMEOUT_MS = 5_000;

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

const DUCKDB_TYPES: Record<ColumnType, string> = {
  DOUBLE: "DOUBLE",
  DATE: "DATE",
  TIMESTAMP: "TIMESTAMP",
  BOOLEAN: "BOOLEAN",
  VARCHAR: "VARCHAR",
};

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
      const reserved = await reservedWords(setup);
      return await fn({
        query: (sql) => runQuery(instance, sql),
        identifier: (name) => (reserved.has(name) ? `"${name}"` : name),
      });
    } finally {
      setup.disconnectSync();
    }
  } finally {
    instance.closeSync();
  }
}

async function load(connection: DuckDBConnection, sheet: Sheet) {
  const columns = sheet.columns
    .map((column) => `"${column.name}" ${DUCKDB_TYPES[column.type]}`)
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
 * Runs `sql` on a connection of its own: refused unless it is exactly one SELECT,
 * interrupted after QUERY_TIMEOUT_MS, reading at most MAX_QUERY_ROWS rows.
 */
async function runQuery(
  instance: DuckDBInstance,
  sql: string,
): Promise<QueryResult> {
  const connection = await instance.connect();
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
      // DuckDB reads whole chunks, so it may read past the limit; only the limit returns.
      const reader = await prepared.streamAndReadUntil(MAX_QUERY_ROWS + 1);
      const rows = reader.getRowsJson();
      return {
        sql,
        ok: true,
        columns: reader.columnNames(),
        rows: rows.slice(0, MAX_QUERY_ROWS),
        more: rows.length > MAX_QUERY_ROWS || !reader.done,
      };
    } finally {
      prepared.destroySync();
    }
  } catch (error) {
    return refused(
      sql,
      stopped
        ? `Stopped: the query ran past ${QUERY_TIMEOUT_MS / 1000} seconds.`
        : error instanceof Error
          ? error.message
          : String(error),
    );
  } finally {
    clearTimeout(timer);
    connection.disconnectSync();
  }
}

const refused = (sql: string, error: string): QueryResult => ({
  sql,
  ok: false,
  error,
});
