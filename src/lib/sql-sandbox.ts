import "server-only";

import { fork } from "node:child_process";
import path from "node:path";

import type { Sheet } from "./sheets.ts";

/**
 * A sheet as a SQL table, for one question: an in-memory DuckDB holding that sheet alone,
 * as the table `sheet`, in a child process of its own (`sql-child.ts`, the DuckDB side
 * in `sql-engine.ts`), ended when `fn` returns. It is rebuilt from the sheet for every
 * question (about 40 ms for 50,000 rows), so there is no cache to evict, and a query
 * `fn` left running (the agent loop's time ran out) ends with the process.
 *
 * DuckDB starts with no file system, no extensions and its settings locked, so a query
 * reads nothing but the table. Each query must be exactly one SELECT statement and
 * returns at most 50 rows, saying when there were more, each text cut to 500 characters
 * and the whole to 50,000. A query past 5 seconds ends the process, which stops it
 * mid-operation, as DuckDB's own interrupt can't, and the next query gets a new one.
 */

/** The most rows a query returns. */
export const MAX_QUERY_ROWS = 50;

/** How long a query may run before its process is ended. */
export const QUERY_TIMEOUT_MS = 5_000;

/** The longest text a cell returns, and the most characters of JSON a query returns. */
export const MAX_CELL_LENGTH = 500;
export const MAX_RESULT_LENGTH = 50_000;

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

/** What the server sends its child, and what the child answers. */
export type ParentMessage =
  { type: "load"; sheet: Sheet } | { type: "query"; id: number; sql: string };
export type ChildMessage =
  | { type: "ready"; reserved: string[] }
  | { type: "failed"; error: string }
  | { type: "result"; id: number; result: QueryResult };

export const refused = (sql: string, error: string): QueryResult => ({
  sql,
  ok: false,
  error,
});

const STOPPED = `Stopped: the query ran past ${QUERY_TIMEOUT_MS / 1000} seconds.`;

// Joined at run time, not by path.join: Turbopack reads a fork() of a path it can
// work out as a module to bundle, which this file must not be. next.config.ts ships it.
const CHILD = [process.cwd(), "src", "lib", "sql-child.ts"].join(path.sep);

export async function withSandbox<T>(
  sheet: Sheet,
  fn: (sandbox: Sandbox) => Promise<T>,
): Promise<T> {
  let child = start(sheet);
  try {
    const reserved = new Set(await child.ready);
    return await fn({
      query: async (sql) => {
        // A query that outran the limit took its process with it: load another.
        if (!child.alive()) child = start(sheet);
        await child.ready;
        return child.query(sql);
      },
      identifier: (name) => (reserved.has(name) ? `"${name}"` : name),
    });
  } finally {
    await child.stop();
  }
}

/** A child process holding `sheet`: its queries, each ended at QUERY_TIMEOUT_MS. */
function start(sheet: Sheet) {
  const child = fork(CHILD, [], {
    execArgv: [
      "--conditions=react-server",
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    ],
    // Keeps a Date a Date on the way over.
    serialization: "advanced",
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  const exited = new Promise<void>((resolve) =>
    child.once("exit", () => resolve()),
  );
  const waiting = new Map<number, (result: QueryResult) => void>();
  let ids = 0;
  let timedOut = false;

  const ready = new Promise<string[]>((resolve, reject) => {
    child.on("message", (message: ChildMessage) => {
      if (message.type === "ready") resolve(message.reserved);
      else if (message.type === "failed") reject(new Error(message.error));
      else {
        waiting.get(message.id)?.(message.result);
        waiting.delete(message.id);
      }
    });
    child.once("exit", (code, signal) => {
      reject(
        new Error(
          `The SQL sandbox ended before it was ready (${code ?? signal}).`,
        ),
      );
    });
  });
  // A process stopped before anyone waited for it fails no one.
  ready.catch(() => undefined);

  child.once("exit", () => {
    for (const [id, answer] of waiting) {
      answer({
        sql: "",
        ok: false,
        error: timedOut ? STOPPED : "Stopped: the query ended the sandbox.",
      });
      waiting.delete(id);
    }
  });
  child.send({ type: "load", sheet } satisfies ParentMessage);

  return {
    ready,
    // Not once a kill is sent: its exit may still be on the way.
    alive: () => !child.killed && child.exitCode === null,
    query(sql: string): Promise<QueryResult> {
      const id = ++ids;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          timedOut = true;
          child.kill("SIGKILL");
        }, QUERY_TIMEOUT_MS);
        waiting.set(id, (result) => {
          clearTimeout(timer);
          resolve(result.ok || result.sql ? result : { ...result, sql });
        });
        child.send({ type: "query", id, sql } satisfies ParentMessage);
      });
    },
    async stop() {
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
      await exited;
    },
  };
}
