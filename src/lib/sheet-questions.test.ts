import { beforeAll, describe, expect, it } from "vitest";

import { exportSheet } from "./fixtures/sheets";
import { query, say, scripted, systemOf } from "./fixtures/sql-model";
import { ask } from "./sheet-questions";
import { readSheet, type Sheet } from "./sheets";
import { runAs } from "./tool";

describe("ask", () => {
  let sheet: Sheet;
  let units: number;
  beforeAll(async () => {
    sheet = await readSheet(await exportSheet(50_000));
    units = sheet.totals!.figures.find((f) => f.column === "quantity")!.total;
  }, 60_000);

  it("answers a question about the export with the right figure, the SQL and its rows, a refused query beside it", async () => {
    const { model } = scripted([
      [query("SELECT sum(quantity) FROM sheet; DELETE FROM sheet")],
      [query("SELECT sum(quantity) AS units FROM sheet")],
      [say(`The export sold ${units} units.`)],
    ]);

    const result = await runAs("viewer", () =>
      ask(sheet, "How many units did we sell?", model),
    );

    expect(result.stopped).toBe("answered");
    expect(result.answer).toBe(`The export sold ${units} units.`);
    expect(result.queries).toEqual([
      {
        sql: "SELECT sum(quantity) FROM sheet; DELETE FROM sheet",
        ok: false,
        error: "A query must be exactly one statement, not 2.",
      },
      {
        sql: "SELECT sum(quantity) AS units FROM sheet",
        ok: true,
        columns: ["units"],
        rows: [[units]],
        more: false,
      },
    ]);
  });

  it("tells the model the columns, with order quoted, and three sample rows, never the table", async () => {
    const { model, prompts } = scripted([[say("Done.")]]);

    await runAs("viewer", () => ask(sheet, "What is in it?", model));

    const system = systemOf(prompts);
    expect(system).toContain('- "order" VARCHAR (header: "Order")');
    expect(system).toContain('- unit_price DOUBLE (header: "Unit price")');
    expect(system).toContain("with 50000 rows");
    expect(system).toContain('"ORD-0"');
    expect(system).toContain('"ORD-2"');
    expect(system).not.toContain('"ORD-3"');
  });

  it("refuses the query below the viewer role, checked on the run itself, and lists it", async () => {
    const { model } = scripted([
      [query("SELECT count(*) FROM sheet")],
      [say("I can't query it.")],
    ]);

    const result = await runAs(null, () => ask(sheet, "How many?", model));

    expect(result.queries).toEqual([
      {
        sql: "SELECT count(*) FROM sheet",
        ok: false,
        error: expect.stringMatching(/^Refused: query needs the viewer role/),
      },
    ]);
  });

  it("lists a query whose input the tool rejects, and stops at the loop's step limit", async () => {
    const { model } = scripted([[query({ sql: "" })], [query("SELECT 1")]]);

    const result = await runAs("viewer", () =>
      ask(sheet, "Loop forever", model, { steps: 3 }),
    );

    expect(result).toMatchObject({ stopped: "steps", answer: null });
    expect(result.queries).toHaveLength(3);
    expect(result.queries[0]).toMatchObject({ sql: "", ok: false });
    expect(result.queries[1]).toMatchObject({ sql: "SELECT 1", ok: true });
  });
});
