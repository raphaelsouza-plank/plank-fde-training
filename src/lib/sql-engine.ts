import {
  DuckDBInstance,
  StatementType,
  dateValueFromDate,
  timestampValueFromDate,
  type DuckDBAppender,
  type DuckDBConnection,
} from "@duckdb/node-api";

import type { ColumnType, Sheet, Value } from "./sheets.ts";
import {
  MAX_CELL_LENGTH,
  MAX_QUERY_ROWS,
  MAX_RESULT_LENGTH,
  TABLE,
  refused,
  type QueryResult,
} from "./sql-sandbox.ts";

/**
 * The DuckDB side of the SQL sandbox, run in its child process (`sql-child.ts`), never
 * in the server's: an in-memory DuckDB holding one sheet as the table `sheet`, loaded
 * through DuckDB's appender. Once loaded it has no file system, no extensions and its
 * settings locked, so a query reads nothing but the table. Each query is exactly one
 * SELECT on a connection of its own, in a transaction never committed, and returns at
 * most 50 rows, each text cut to 500 characters and the whole to 50,000. The parent
 * stops a query that runs too long by ending the process, which DuckDB's own interrupt
 * can't do inside one long operation.
 */

/** The functions that read DuckDB's own settings, which name the server's folders. */
const SETTINGS = /\b(?:duckdb_settings|current_setting|getvariable)\s*\(/i;

/** How much of a DuckDB error a result keeps: its first line, at most this long. */
const MAX_ERROR_LENGTH = 300;

export type Engine = {
  query(sql: string): Promise<QueryResult>;
  /** DuckDB's reserved words, which a column name must be quoted as. */
  reserved: string[];
};

/** The sheet loaded and locked, ready for queries. */
export async function openSheet(sheet: Sheet): Promise<Engine> {
  const instance = await DuckDBInstance.create(":memory:", {
    // Loading extensions or reading files would reach past the sheet.
    autoinstall_known_extensions: "false",
    autoload_known_extensions: "false",
    // A runaway query's memory, not only its time, stays bounded, and it never spills
    // to disk: DuckDB would write past the limit into .tmp (4 GB, in one test).
    memory_limit: "256MB",
    temp_directory: "",
  });
  const setup = await instance.connect();
  try {
    await load(setup, sheet);
    // After the load, which needs none of it: no file, no setting changed again.
    await setup.run("SET enable_external_access = false");
    await setup.run("SET lock_configuration = true");
    return {
      query: (sql) => runQuery(instance, sql),
      reserved: await reservedWords(setup),
    };
  } finally {
    setup.disconnectSync();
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
  return reader.getRowsJson().map(([word]) => String(word));
}

/**
 * Runs `sql` on a connection of its own: refused unless it is exactly one SELECT,
 * reading at most MAX_QUERY_ROWS rows. The parent's timer, not this one, stops it.
 */
async function runQuery(
  instance: DuckDBInstance,
  sql: string,
): Promise<QueryResult> {
  const connection = await instance.connect();
  try {
    // DuckDB's settings read as rows, its folders among them, so the server's paths.
    if (SETTINGS.test(sql)) {
      return refused(sql, `Refused: a query may read only the table ${TABLE}.`);
    }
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
      firstLine(error instanceof Error ? error.message : String(error)),
    );
  } finally {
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
