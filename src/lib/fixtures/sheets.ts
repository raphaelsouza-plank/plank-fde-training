import ExcelJS from "exceljs";

/** An Excel workbook whose first worksheet `build` fills, for the tests. */
export async function workbook(
  build: (worksheet: ExcelJS.Worksheet) => void,
): Promise<Uint8Array> {
  const book = new ExcelJS.Workbook();
  build(book.addWorksheet("Export"));
  return new Uint8Array(await book.xlsx.writeBuffer());
}

/** Midnight UTC on the day, as a DATE cell reads. */
export const day = (date: string) => new Date(`${date}T00:00:00Z`);

/**
 * The export: a title merged across the top, the header, `count` orders (an order
 * number, its date, the time it shipped, a unit price, a quantity, whether it is paid)
 * and a Total row whose figures are the sums of the price and quantity columns.
 */
export function exportSheet(count: number) {
  return workbook((worksheet) => {
    worksheet.addRow(["Fieldstone orders, Q4"]);
    worksheet.mergeCells("A1:F1");
    worksheet.addRow([
      "Order",
      "Order date",
      "Shipped at",
      "Unit price",
      "Quantity",
      "Paid",
    ]);
    let price = 0;
    let quantity = 0;
    for (let i = 0; i < count; i++) {
      const unit = ((i * 37) % 10_000) / 100;
      price += unit;
      quantity += 1 + (i % 7);
      worksheet.addRow([
        `ORD-${i}`,
        new Date(Date.UTC(2026, 9, 1 + (i % 60))),
        new Date(Date.UTC(2026, 9, 1 + (i % 60), 8 + (i % 10), 30)),
        unit,
        1 + (i % 7),
        i % 2 === 0,
      ]);
    }
    worksheet.addRow([
      "Total",
      null,
      null,
      { formula: `SUM(D3:D${count + 2})`, result: price },
      quantity,
      null,
    ]);
  });
}
