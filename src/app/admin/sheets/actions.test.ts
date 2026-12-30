import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { exportSheet, workbook } from "@/lib/fixtures/sheets";
import { listSheets } from "@/lib/sheets";

import { uploadSheet } from "./actions";

// Signed in as an admin: src/lib/protected.test.ts checks that only an agent or above may upload.
vi.mock("@/lib/require-user", () => import("@/lib/fixtures/signed-in"));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));

beforeEach(() => query("DELETE FROM sheets"));
afterEach(() => vi.restoreAllMocks());

const form = (file?: File) => {
  const data = new FormData();
  if (file) data.append("sheet", file);
  return data;
};
const file = (bytes: Uint8Array, name: string) =>
  new File([new Uint8Array(bytes)], name);

describe("uploadSheet", () => {
  it("keeps the export with its typed columns and reconciled totals, uploaded by whoever signed in", async () => {
    expect(
      await uploadSheet(
        { error: null },
        form(file(await exportSheet(20), "orders.xlsx")),
      ),
    ).toEqual({ error: null });
    const [sheet] = await listSheets();
    expect(sheet).toMatchObject({
      name: "orders.xlsx",
      uploaded_by: "Test admin",
      row_count: 20,
      totals: { reconciled: true },
    });
    expect(sheet!.columns.map((column) => column.type)).toEqual([
      "VARCHAR",
      "DATE",
      "TIMESTAMP",
      "DOUBLE",
      "DOUBLE",
      "BOOLEAN",
    ]);
  });

  it("refuses no file, a file over 10 MB unread, and one that can't be read, storing nothing", async () => {
    expect(await uploadSheet({ error: null }, form())).toEqual({
      error: "Choose an Excel workbook (.xlsx).",
    });
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "big.xlsx");
    const read = vi.spyOn(big, "arrayBuffer");
    expect(await uploadSheet({ error: null }, form(big))).toEqual({
      error: "big.xlsx: the workbook is over 10 MB.",
    });
    expect(read).not.toHaveBeenCalled();
    expect(
      await uploadSheet(
        { error: null },
        form(file(new TextEncoder().encode("a,b\n1,2"), "data.xlsx")),
      ),
    ).toEqual({
      error: "data.xlsx: The file isn't an Excel workbook (.xlsx).",
    });
    expect(
      await uploadSheet(
        { error: null },
        form(
          file(
            await workbook((worksheet) => worksheet.addRow([1, 2])),
            "headless.xlsx",
          ),
        ),
      ),
    ).toMatchObject({ error: expect.stringContaining("is a header") });
    expect(await listSheets()).toEqual([]);
  });
});
