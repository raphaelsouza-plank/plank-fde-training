import { existsSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { exportSheet } from "./fixtures/sheets";
import { readSheet, type Sheet } from "./sheets";
import {
  MAX_CELL_LENGTH,
  MAX_QUERY_ROWS,
  MAX_RESULT_LENGTH,
  QUERY_TIMEOUT_MS,
  TABLE,
  withSandbox,
} from "./sql-sandbox";

const sheet: Sheet = {
  columns: [
    { name: "order", header: "Order", type: "VARCHAR" },
    { name: "amount", header: "Amount", type: "DOUBLE" },
    { name: "day", header: "Day", type: "DATE" },
    { name: "paid", header: "Paid", type: "BOOLEAN" },
  ],
  rows: Array.from({ length: 120 }, (_, i) => [
    `ORD-${i}`,
    i + 0.5,
    new Date(Date.UTC(2026, 0, 1 + (i % 28))),
    i % 2 === 0 ? true : null,
  ]),
  totals: null,
};

describe("withSandbox", () => {
  it("runs a SELECT on the sheet and stops at 50 rows, saying there were more", async () => {
    const results = await withSandbox(sheet, async (sandbox) => [
      await sandbox.query(`SELECT "order", amount, day, paid FROM ${TABLE}`),
      await sandbox.query(
        `SELECT count(*) AS orders, sum(amount) AS total FROM ${TABLE} WHERE paid`,
      ),
    ]);

    expect(results[0]).toMatchObject({
      ok: true,
      columns: ["order", "amount", "day", "paid"],
      more: true,
    });
    if (!results[0]?.ok) throw new Error("the first query failed");
    expect(results[0].rows).toHaveLength(MAX_QUERY_ROWS);
    expect(results[0].rows[0]).toEqual(["ORD-0", 0.5, "2026-01-01", true]);
    expect(results[0].rows[1]).toEqual(["ORD-1", 1.5, "2026-01-02", null]);
    // 60 paid orders, the even ones: 0.5 + 2.5 + … + 118.5.
    expect(results[1]).toEqual({
      sql: expect.any(String),
      ok: true,
      columns: ["orders", "total"],
      rows: [["60", 3570]],
      more: false,
    });
  });

  it("refuses a write, two statements and a file read, and leaves the sheet as it was", async () => {
    const results = await withSandbox(sheet, async (sandbox) => [
      await sandbox.query(`DELETE FROM ${TABLE}`),
      await sandbox.query(`UPDATE ${TABLE} SET amount = 0`),
      await sandbox.query(`SELECT 1; DROP TABLE ${TABLE}`),
      await sandbox.query("SELECT * FROM read_csv('/etc/passwd')"),
      await sandbox.query("COPY sheet TO 'leak.csv'"),
      await sandbox.query("ATTACH 'other.db'"),
      await sandbox.query("SET enable_external_access = true"),
      await sandbox.query(`SELECT count(*) AS n FROM ${TABLE}`),
    ]);

    expect(results.slice(0, 7).map((result) => result.ok)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(results[0]).toMatchObject({
      error: "Only a SELECT may run, not DELETE.",
    });
    expect(results[2]).toMatchObject({
      error: "A query must be exactly one statement, not 2.",
    });
    expect(results[3]).toMatchObject({
      error: `Refused: a query may read only the table ${TABLE}.`,
    });
    expect(results[7]).toMatchObject({ ok: true, rows: [["120"]] });
  });

  it(
    "stops a runaway query after 5 seconds, and the next query still runs",
    async () => {
      const started = performance.now();
      const results = await withSandbox(sheet, async (sandbox) => [
        await sandbox.query(
          "SELECT count(*) FROM range(1000000000000) a, range(1000) b",
        ),
        await sandbox.query(`SELECT count(*) FROM ${TABLE}`),
      ]);
      const elapsed = performance.now() - started;

      expect(results[0]).toMatchObject({
        ok: false,
        error: "Stopped: the query ran past 5 seconds.",
      });
      expect(results[1]).toMatchObject({ ok: true, rows: [["120"]] });
      expect(elapsed).toBeGreaterThanOrEqual(QUERY_TIMEOUT_MS - 50);
      expect(elapsed).toBeLessThan(QUERY_TIMEOUT_MS + 3_000);
    },
    QUERY_TIMEOUT_MS + 10_000,
  );

  it("cuts a long text to 500 characters and the result to 50 KB, saying there was more", async () => {
    const [long, wide, huge] = await withSandbox(sheet, async (sandbox) => [
      await sandbox.query("SELECT repeat('x', 100000) AS text"),
      await sandbox.query(
        `SELECT ${Array.from({ length: 10 }, (_, i) => `repeat('y', 400) AS text_${i}`).join(", ")} FROM ${TABLE} LIMIT 50`,
      ),
      await sandbox.query(
        `SELECT ${Array.from({ length: 5_000 }, (_, i) => `1 AS column_number_${i}`).join(", ")}`,
      ),
    ]);

    expect(long).toMatchObject({
      ok: true,
      rows: [[`${"x".repeat(MAX_CELL_LENGTH)}…`]],
      more: false,
    });
    // 50 rows of 10 cells of 400 characters pass 50 KB: the last go, and more says so.
    expect(wide).toMatchObject({ ok: true, more: true });
    expect(JSON.stringify(wide).length).toBeLessThanOrEqual(MAX_RESULT_LENGTH);
    expect(wide.ok && wide.rows.length).toBeLessThan(50);
    expect(huge).toMatchObject({
      ok: false,
      error: expect.stringMatching(/even without rows: select fewer columns/),
    });
  });

  it("lets no CTE change the sheet, and names no server path in an error or a setting", async () => {
    const [deleted, after, secrets, file] = await withSandbox(
      sheet,
      async (sandbox) => [
        await sandbox.query(
          `WITH gone AS (DELETE FROM ${TABLE} RETURNING *) SELECT count(*) FROM gone`,
        ),
        await sandbox.query(`SELECT count(*) FROM ${TABLE}`),
        await sandbox.query("SELECT * FROM duckdb_secrets()"),
        await sandbox.query("SELECT * FROM read_csv('/etc/passwd')"),
      ],
    );
    const settings = await withSandbox(sheet, async (sandbox) => [
      await sandbox.query("SELECT name, value FROM duckdb_settings()"),
      await sandbox.query("SELECT current_setting('secret_directory')"),
      await sandbox.query("select CURRENT_SETTING ('temp_directory')"),
    ]);
    for (const refusal of settings) {
      expect(refusal).toMatchObject({
        ok: false,
        error: `Refused: a query may read only the table ${TABLE}.`,
      });
    }

    // The delete ran inside its own query, then was rolled back with it.
    expect(deleted).toMatchObject({ ok: true });
    expect(after).toMatchObject({ ok: true, rows: [["120"]] });
    for (const refusal of [secrets, file]) {
      expect(refusal).toMatchObject({ ok: false });
      expect(JSON.stringify(refusal)).not.toMatch(
        /\/Users\/|\/home\/|\.duckdb/,
      );
    }
    expect(file).toMatchObject({
      error: `Refused: a query may read only the table ${TABLE}.`,
    });
  });

  it("keeps a DuckDB error's first line only", async () => {
    const result = await withSandbox(sheet, (sandbox) =>
      sandbox.query(`SELECT missing FROM ${TABLE}`),
    );
    expect(result).toMatchObject({ ok: false });
    expect(!result.ok && result.error).toMatch(/^Binder Error: /);
    expect(!result.ok && result.error).not.toContain("\n");
  });

  it("interrupts a query left running when fn returns, and waits for it before closing", async () => {
    let abandoned: Promise<unknown> | undefined;
    let settled = false;
    const started = performance.now();
    await withSandbox(sheet, async (sandbox) => {
      abandoned = sandbox.query(
        "SELECT count(*) FROM range(1000000000000) a, range(1000) b",
      );
      void abandoned.then(() => (settled = true));
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    // Settled, connection and all, before withSandbox closed the database.
    expect(settled).toBe(true);
    expect(await abandoned).toMatchObject({ ok: false });
    expect(performance.now() - started).toBeLessThan(QUERY_TIMEOUT_MS);
  });

  it(
    "stops one long operation, which DuckDB's own interrupt can't, at 5 seconds",
    async () => {
      const started = performance.now();
      const [long, next] = await withSandbox(sheet, async (sandbox) => [
        await sandbox.query("SELECT list(range(100000000)) FROM range(10)"),
        await sandbox.query(`SELECT count(*) FROM ${TABLE}`),
      ]);
      const elapsed = performance.now() - started;

      expect(long).toEqual({
        sql: "SELECT list(range(100000000)) FROM range(10)",
        ok: false,
        error: "Stopped: the query ran past 5 seconds.",
      });
      // A new process, loaded again, answers the next query.
      expect(next).toMatchObject({ ok: true, rows: [["120"]] });
      expect(elapsed).toBeLessThan(QUERY_TIMEOUT_MS + 3_000);
    },
    QUERY_TIMEOUT_MS + 10_000,
  );

  it("refuses a query past 256 MB rather than spilling it to disk", async () => {
    const result = await withSandbox(sheet, (sandbox) =>
      sandbox.query(
        "SELECT count(*) FROM (SELECT repeat('x', 1000) AS text FROM range(2000000) ORDER BY text)",
      ),
    );

    expect(result).toMatchObject({ ok: false });
    expect(!result.ok && result.error).toMatch(/Out of Memory/);
    expect(existsSync(".tmp")).toBe(false);
  });

  it("names a reserved word quoted, as SQL needs it, and others as they are", async () => {
    const names = await withSandbox(sheet, async (sandbox) =>
      ["order", "amount", "select", "day"].map(sandbox.identifier),
    );
    expect(names).toEqual(['"order"', "amount", '"select"', "day"]);
  });

  it("holds the sheet asked about and nothing else", async () => {
    const tables = await withSandbox(sheet, (sandbox) =>
      sandbox.query(
        "SELECT table_name FROM information_schema.tables ORDER BY table_name",
      ),
    );
    expect(tables).toMatchObject({ ok: true, rows: [[TABLE]] });
  });

  it("loads the 50,000-row export and sums it as the Total row does", async () => {
    const export_ = await readSheet(await exportSheet(50_000));
    const result = await withSandbox(export_, (sandbox) =>
      sandbox.query(
        `SELECT count(*) AS orders, sum(quantity) AS units FROM ${TABLE}`,
      ),
    );
    const quantity = export_.totals?.figures.find(
      (figure) => figure.column === "quantity",
    );
    expect(result).toMatchObject({
      ok: true,
      rows: [["50000", quantity?.total]],
    });
  }, 60_000);
});
