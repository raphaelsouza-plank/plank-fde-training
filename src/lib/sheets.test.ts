import { deflateRawSync } from "node:zlib";

import { beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { query } from "./db";
import { MAX_FILE_BYTES, XLSX } from "./files";
import { day, exportSheet, workbook } from "./fixtures/sheets";
import { zip } from "./office-build";
import {
  columnName,
  listSheets,
  MAX_HEADER_LENGTH,
  MAX_SHEET_COLUMNS,
  MAX_SHEET_ROWS,
  MAX_SHEET_UNPACKED_BYTES,
  readSheet,
  type Sheet,
  SheetError,
  storeSheet,
} from "./sheets";

declare module "vitest" {
  export interface ProvidedContext {
    sheetReadBudgetMs: number;
  }
}

const refused = async (bytes: Uint8Array, message: string | RegExp) => {
  const error = await readSheet(bytes).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(SheetError);
  expect((error as Error).message).toMatch(message);
};

describe("readSheet", () => {
  it("reads the header past a merged title, a merged cell as the cell it was merged from, and a formula as its result", async () => {
    const sheet = await readSheet(
      await workbook((worksheet) => {
        worksheet.addRow(["Stock count"]);
        worksheet.mergeCells("A1:C1");
        worksheet.addRow([null]);
        worksheet.addRow(["Warehouse", "Item", "Count"]);
        worksheet.addRow(["North", "Bolts", 10]);
        worksheet.addRow([null, "Nuts", { formula: "C4*2", result: 20 }]);
        worksheet.mergeCells("A4:A5");
      }),
    );
    expect(sheet.columns.map((column) => column.header)).toEqual([
      "Warehouse",
      "Item",
      "Count",
    ]);
    expect(sheet.rows).toEqual([
      ["North", "Bolts", 10],
      ["North", "Nuts", 20],
    ]);
  });

  it("passes over a title typed in one unmerged cell above the header", async () => {
    const sheet = await readSheet(
      await workbook((worksheet) => {
        worksheet.addRow(["Q1 sales"]);
        worksheet.addRow(["Region", "Rep", "Amount"]);
        worksheet.addRow(["North", "Ana", 120]);
      }),
    );
    expect(sheet.columns.map((column) => column.header)).toEqual([
      "Region",
      "Rep",
      "Amount",
    ]);
    expect(sheet.rows).toEqual([["North", "Ana", 120]]);
  });

  it("refuses a header over 200 characters or over 1,000 columns", async () => {
    const long = await workbook((worksheet) => {
      worksheet.addRow(["Order", "x".repeat(MAX_HEADER_LENGTH + 1)]);
    });
    await expect(readSheet(long)).rejects.toThrow(
      new SheetError(
        `A header is longer than ${MAX_HEADER_LENGTH} characters.`,
      ),
    );
    const longest = await workbook((worksheet) => {
      worksheet.addRow(["Order", "x".repeat(MAX_HEADER_LENGTH)]);
    });
    await expect(readSheet(longest)).resolves.toBeDefined();
    const wide = await workbook((worksheet) => {
      worksheet.addRow(
        Array.from({ length: MAX_SHEET_COLUMNS + 1 }, (_, i) => `c${i}`),
      );
    });
    await expect(readSheet(wide)).rejects.toThrow(
      new SheetError(
        `The header has ${MAX_SHEET_COLUMNS + 1} columns, more than ${MAX_SHEET_COLUMNS}.`,
      ),
    );
  });

  it("refuses a sheet that spans more than 100,000 rows, however few it fills", async () => {
    const bytes = await workbook((worksheet) => {
      worksheet.addRow(["Order", "Amount"]);
      worksheet.getCell(`A${MAX_SHEET_ROWS + 1}`).value = "Late";
    });
    await expect(readSheet(bytes)).rejects.toThrow(
      new SheetError(
        `The sheet spans ${MAX_SHEET_ROWS + 1} rows, more than ${MAX_SHEET_ROWS}.`,
      ),
    );
  });

  it("gives each column one type its values all fit, and a name ready for SQL", async () => {
    const sheet = await readSheet(
      await workbook((worksheet) => {
        worksheet.addRow([
          "Unit price",
          "Order date",
          "Shipped at",
          "Paid",
          "Note",
          "Mixed",
          "Empty",
          "Days and times",
        ]);
        worksheet.addRow([
          1.5,
          day("2026-10-01"),
          new Date("2026-10-01T08:30:00Z"),
          true,
          "Rush",
          1,
          null,
          day("2026-10-01"),
        ]);
        worksheet.addRow([
          2,
          day("2026-10-02"),
          new Date("2026-10-02T09:00:00Z"),
          false,
          "Standard",
          "two",
          null,
          new Date("2026-10-02T09:00:00Z"),
        ]);
      }),
    );
    expect(
      sheet.columns.map(({ name, type }) => [name, type] as const),
    ).toEqual([
      ["unit_price", "DOUBLE"],
      ["order_date", "DATE"],
      ["shipped_at", "TIMESTAMP"],
      ["paid", "BOOLEAN"],
      ["note", "VARCHAR"],
      ["mixed", "VARCHAR"],
      ["empty", "VARCHAR"],
      ["days_and_times", "TIMESTAMP"],
    ]);
    expect(sheet.totals).toBeNull();
  });

  it("types a column VARCHAR when a single value disagrees, never by its majority", async () => {
    const sheet = await readSheet(
      await workbook((worksheet) => {
        worksheet.addRow(["Amount"]);
        for (let i = 0; i < 99; i++) worksheet.addRow([i]);
        worksheet.addRow(["n/a"]);
      }),
    );
    expect(sheet.columns[0]!.type).toBe("VARCHAR");
  });

  it("takes a last row labeled Total out of the data and reconciles its figures with the column sums", async () => {
    const sheet = await readSheet(
      await workbook((worksheet) => {
        worksheet.addRow(["Item", "Price", "Quantity"]);
        worksheet.addRow(["Bolts", 0.1, 1]);
        worksheet.addRow(["Nuts", 0.2, 2]);
        worksheet.addRow(["TOTAL ", { formula: "SUM(B2:B3)", result: 0.3 }, 3]);
      }),
    );
    expect(sheet.rows).toHaveLength(2);
    // 0.1 + 0.2 is 0.30000000000000004 in binary: rounding, not a difference.
    expect(sheet.totals).toEqual({
      reconciled: true,
      figures: [
        { column: "price", total: 0.3, sum: 0.3, difference: 0 },
        { column: "quantity", total: 3, sum: 3, difference: 0 },
      ],
    });
  });

  it("says by how much each figure of a Total that doesn't reconcile is off, however small", async () => {
    const sheet = await readSheet(
      await workbook((worksheet) => {
        worksheet.addRow(["Item", "Price", "Quantity"]);
        worksheet.addRow(["Bolts", 1250.25, 4]);
        worksheet.addRow(["Nuts", 99.75, 6]);
        worksheet.addRow(["Total", 1350.01, 9]);
      }),
    );
    expect(sheet.totals).toEqual({
      reconciled: false,
      figures: [
        { column: "price", total: 1350.01, sum: 1350, difference: 0.01 },
        { column: "quantity", total: 9, sum: 10, difference: -1 },
      ],
    });
  });

  it("reports a difference of one cent on a total in the trillions", async () => {
    const sheet = await readSheet(
      await workbook((worksheet) => {
        worksheet.addRow(["Item", "Price"]);
        worksheet.addRow(["Plant", 1_234_567_890_123.45]);
        worksheet.addRow(["Fleet", 0.1]);
        worksheet.addRow(["Total", 1_234_567_890_123.56]);
      }),
    );
    expect(sheet.totals).toMatchObject({
      reconciled: false,
      figures: [{ column: "price", difference: 0.01 }],
    });
  });

  it("keeps a Total row that isn't the last one as data", async () => {
    const sheet = await readSheet(
      await workbook((worksheet) => {
        worksheet.addRow(["Label", "Amount"]);
        worksheet.addRow(["Total", 1]);
        worksheet.addRow(["Other", 2]);
      }),
    );
    expect(sheet.rows).toHaveLength(2);
    expect(sheet.totals).toBeNull();
  });

  describe("the 50,000-row export", () => {
    let bytes: Uint8Array;
    beforeAll(async () => {
      bytes = await exportSheet(50_000);
    }, 60_000);

    // The time is this thread's CPU time, the work of reading itself: the suite runs
    // its files in parallel threads, so the wall clock would also count waiting for a
    // CPU. The budget is a second on a developer's machine (about half of it is used)
    // and three on CI's slower runner (vitest.config.mts).
    it("reads it in under a second, with its columns typed and its totals reconciled", async () => {
      const started = process.threadCpuUsage();
      const sheet: Sheet = await readSheet(bytes);
      const { user, system } = process.threadCpuUsage(started);
      const elapsed = (user + system) / 1000;

      expect(sheet.rows).toHaveLength(50_000);
      expect(sheet.columns.map(({ name, type }) => `${name} ${type}`)).toEqual([
        "order VARCHAR",
        "order_date DATE",
        "shipped_at TIMESTAMP",
        "unit_price DOUBLE",
        "quantity DOUBLE",
        "paid BOOLEAN",
      ]);
      expect(sheet.totals?.reconciled).toBe(true);
      expect(sheet.totals?.figures.map((figure) => figure.column)).toEqual([
        "unit_price",
        "quantity",
      ]);
      expect(elapsed).toBeLessThan(inject("sheetReadBudgetMs"));
    });
  });

  it("refuses a file that isn't an Excel workbook, or is over its size", async () => {
    await refused(
      new TextEncoder().encode("Order,Date\n1,2026-10-01"),
      "The file isn't an Excel workbook (.xlsx).",
    );
    const oversized = zip([
      { name: "xl/workbook.xml", data: "<workbook/>" },
      ...Array.from({ length: 161 }, (_, i) => ({
        name: `xl/media/${i}.bin`,
        data: new Uint8Array(65_536).map((_, j) => (i * 31 + j * 17) % 251),
        method: 0,
      })),
    ]);
    expect(oversized.byteLength).toBeGreaterThan(MAX_FILE_BYTES[XLSX]);
    await refused(oversized, "The workbook is over 10 MB.");
  });

  it("refuses a workbook that unpacks past 64 MB before ExcelJS reads it, whatever size it claims", async () => {
    const bomb = deflateRawSync(new Uint8Array(MAX_SHEET_UNPACKED_BYTES + 1));
    await refused(
      zip([
        { name: "xl/workbook.xml", data: "<workbook/>" },
        // 64 MB and a byte of zeros, deflated, with 10 bytes claimed in its headers.
        {
          name: "xl/worksheets/sheet1.xml",
          data: "",
          packed: bomb,
          claimedSize: 10,
        },
      ]),
      "The file unpacks to more than 64 MB of text.",
    );
  });

  it("refuses a workbook that can't be read, or has no header, without reading on", async () => {
    await refused(
      zip([{ name: "xl/workbook.xml", data: "not xml at all" }]),
      "The workbook can't be read.",
    );
    await refused(
      await workbook((worksheet) => {
        for (let i = 0; i < 12; i++) worksheet.addRow([i, i]);
        worksheet.addRow(["Late", "Header"]);
      }),
      "None of the top 10 rows is a header",
    );
  });

  it("refuses a value it can't read: a formula with no saved result, an error, a cell past the header", async () => {
    await refused(
      await workbook((worksheet) => {
        worksheet.addRow(["Amount"]);
        worksheet.addRow([{ formula: "1+1" }]);
      }),
      "A2 is a formula with no saved result.",
    );
    await refused(
      await workbook((worksheet) => {
        worksheet.addRow(["Amount"]);
        worksheet.addRow([{ error: "#DIV/0!" }]);
      }),
      "A2 holds the error #DIV/0!.",
    );
    await refused(
      await workbook((worksheet) => {
        worksheet.addRow(["Amount"]);
        worksheet.addRow([1, "stray"]);
      }),
      "Row 2 has a value past the header's 1 columns.",
    );
  });

  it("refuses two headers that make one column name, and a Total figure under a column that isn't a number column", async () => {
    await refused(
      await workbook((worksheet) => {
        worksheet.addRow(["Unit price", "Unit-Price"]);
        worksheet.addRow([1, 2]);
      }),
      "Two headers make the same column name",
    );
    await refused(
      await workbook((worksheet) => {
        worksheet.addRow(["Item", "Code"]);
        worksheet.addRow(["Bolts", "B-1"]);
        worksheet.addRow(["Total", 1]);
      }),
      'The Total row has a figure under "Code", which isn\'t a number column.',
    );
  });
});

describe("columnName", () => {
  it("makes a header a SQL column name", () => {
    expect(columnName("Unit price")).toBe("unit_price");
    expect(columnName("  Shipped at (UTC) ")).toBe("shipped_at_utc");
    expect(columnName("Café № 2")).toBe("cafe_no_2");
    expect(columnName("2026 Q1")).toBe("_2026_q1");
    expect(() => columnName("%%%")).toThrow(SheetError);
  });
});

describe("storeSheet", () => {
  beforeEach(() => query(`DELETE FROM sheets`));

  it("keeps the file, its columns and its totals, which read back once, as a list and an object", async () => {
    const bytes = await exportSheet(3);
    const stored = await storeSheet({
      name: "orders.xlsx",
      bytes,
      uploadedBy: "Agent Smith",
    });
    expect(stored).toMatchObject({
      name: "orders.xlsx",
      uploaded_by: "Agent Smith",
      row_count: 3,
      totals: { reconciled: true },
    });
    expect(Array.isArray(stored.columns)).toBe(true);
    expect(stored.columns[3]).toEqual({
      name: "unit_price",
      header: "Unit price",
      type: "DOUBLE",
    });
    const [row] = await query<{ kind: string; bytes: Uint8Array }>(
      `SELECT jsonb_typeof(columns) AS kind, bytes FROM sheets`,
    );
    expect(row!.kind).toBe("array");
    expect(new Uint8Array(row!.bytes)).toEqual(bytes);
    expect(await listSheets()).toEqual([stored]);
  });

  it("stores nothing for a file that can't be read", async () => {
    await expect(
      storeSheet({
        name: "notes.xlsx",
        bytes: new TextEncoder().encode("not a workbook"),
        uploadedBy: "Agent Smith",
      }),
    ).rejects.toThrow(SheetError);
    expect(await listSheets()).toEqual([]);
  });
});
