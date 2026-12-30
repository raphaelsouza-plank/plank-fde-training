import { describe, expect, it } from "vitest";

import { exportSheet } from "./fixtures/sheets";
import { readSheet, type Sheet } from "./sheets";
import {
  MAX_QUERY_ROWS,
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
      error: expect.stringMatching(/disabled by configuration/),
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
