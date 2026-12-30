import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { type StoredSheet } from "@/lib/sheets";

import { SheetsTable, totalsText } from "./sheets-table";

const SHEET: StoredSheet = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "orders.xlsx",
  uploaded_by: "Agent Smith",
  row_count: 50_000,
  columns: [
    { name: "order", header: "Order", type: "VARCHAR" },
    { name: "unit_price", header: "Unit price", type: "DOUBLE" },
  ],
  totals: {
    reconciled: true,
    figures: [{ column: "unit_price", total: 12.5, sum: 12.5, difference: 0 }],
  },
  created_at: new Date("2026-12-30T10:00:00Z"),
};

describe("SheetsTable", () => {
  it("lists each sheet with its rows, its typed columns and whether its totals reconcile", () => {
    const html = renderToStaticMarkup(<SheetsTable sheets={[SHEET]} />);
    expect(html).toContain(
      'href="/admin/sheets/00000000-0000-4000-8000-000000000001"',
    );
    expect(html).toContain("orders.xlsx");
    expect(html).toContain("50,000");
    expect(html).toContain("unit_price");
    expect(html).toContain("DOUBLE");
    expect(html).toContain("The totals reconcile");
  });

  it("says by how much each figure is off when the totals don't reconcile", () => {
    expect(
      totalsText({
        reconciled: false,
        figures: [
          { column: "unit_price", total: 1350.01, sum: 1350, difference: 0.01 },
          { column: "quantity", total: 10, sum: 10, difference: 0 },
        ],
      }),
    ).toBe("unit_price is off by 0.01 (total 1350.01, sum 1350)");
    expect(totalsText(null)).toBe("No Total row");
  });

  it("says when there are no sheets yet", () => {
    expect(renderToStaticMarkup(<SheetsTable sheets={[]} />)).toContain(
      "No sheets yet.",
    );
  });
});
