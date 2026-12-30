import ExcelJS from "exceljs";
import { z } from "zod";

import { query } from "./db.ts";
import {
  checkUnpacked,
  formatOf,
  MAX_FILE_BYTES,
  OfficeFileError,
  XLSX,
} from "./files.ts";

/**
 * A spreadsheet loaded the way a person reads it: the first worksheet's header, each
 * column with a name ready for SQL and one type, the rows under it, and its Total row
 * checked against the sums of its columns. Types are inferred in code from every
 * value, which is exact for an export; a sheet typed by hand (dates as serial numbers,
 * units in the header) isn't cleaned.
 */

/** What a workbook may unpack to in all before ExcelJS, which has no limit, reads it. */
export const MAX_SHEET_UNPACKED_BYTES = 64 * 1024 * 1024;

/** How many top rows are searched for the header. */
const HEADER_ROWS = 10;

/**
 * The most rows a sheet may span. ExcelJS builds every row and cell the reader asks
 * for, so a small file with one cell far down would otherwise cost a million empty rows.
 */
export const MAX_SHEET_ROWS = 100_000;

/**
 * The most columns a sheet may have, and the longest a header may be: every sheet's
 * columns are shown to everyone who opens the list, so one sheet can't make it heavy.
 */
export const MAX_SHEET_COLUMNS = 1_000;
export const MAX_HEADER_LENGTH = 200;

const COLUMN_TYPES = [
  "DOUBLE",
  "DATE",
  "TIMESTAMP",
  "BOOLEAN",
  "VARCHAR",
] as const;
export type ColumnType = (typeof COLUMN_TYPES)[number];

export const ColumnSchema = z.strictObject({
  name: z.string().regex(/^[a-z_][a-z0-9_]*$/),
  header: z.string(),
  type: z.enum(COLUMN_TYPES),
});
export type Column = z.infer<typeof ColumnSchema>;

/** One figure of the Total row against the sum of its column. */
const FigureSchema = z.strictObject({
  column: z.string(),
  total: z.number(),
  sum: z.number(),
  difference: z.number(),
});

/** The Total row's check: reconciled only when every figure equals its column's sum. */
export const TotalsSchema = z.strictObject({
  reconciled: z.boolean(),
  figures: z.array(FigureSchema),
});
export type Totals = z.infer<typeof TotalsSchema>;

export type Value = string | number | boolean | Date | null;

export type Sheet = {
  columns: Column[];
  rows: Value[][];
  /** Null for a sheet without a Total row. */
  totals: Totals | null;
};

/** A file that can't be read as a sheet, with the reason a person can act on. */
export class SheetError extends Error {
  override name = "SheetError";
}

/** Why a workbook over MAX_FILE_BYTES is refused, before or after it is read. */
export const TOO_BIG = `The workbook is over ${MAX_FILE_BYTES[XLSX] / 1024 / 1024} MB.`;

/**
 * Reads the first worksheet of an Excel workbook. The file must be one by its bytes,
 * within MAX_FILE_BYTES and unpacking to at most MAX_SHEET_UNPACKED_BYTES, both
 * checked before ExcelJS reads it. Throws SheetError for anything it can't read.
 */
export async function readSheet(bytes: Uint8Array): Promise<Sheet> {
  if (formatOf(bytes) !== XLSX) {
    throw new SheetError("The file isn't an Excel workbook (.xlsx).");
  }
  if (bytes.byteLength > MAX_FILE_BYTES[XLSX]) throw new SheetError(TOO_BIG);
  try {
    checkUnpacked(bytes, MAX_SHEET_UNPACKED_BYTES);
  } catch (error) {
    if (error instanceof OfficeFileError) throw new SheetError(error.message);
    throw error;
  }
  const workbook = new ExcelJS.Workbook();
  try {
    // An exact copy of the bytes, as the ArrayBuffer ExcelJS's types ask for.
    await workbook.xlsx.load(new Uint8Array(bytes).buffer);
  } catch {
    throw new SheetError("The workbook can't be read.");
  }
  const worksheet = workbook.worksheets[0];
  if (!worksheet) throw new SheetError("The workbook has no worksheet.");
  return fromWorksheet(worksheet);
}

function fromWorksheet(worksheet: ExcelJS.Worksheet): Sheet {
  if (worksheet.rowCount > MAX_SHEET_ROWS) {
    throw new SheetError(
      `The sheet spans ${worksheet.rowCount} rows, more than ${MAX_SHEET_ROWS}.`,
    );
  }
  // The widest row of distinct text wins (the first among equals), so a title above
  // the header, in one cell or merged across it, is passed over.
  const top = Math.min(HEADER_ROWS, worksheet.rowCount);
  let header: { at: number; cells: string[] } | undefined;
  for (let at = 1; at <= top; at++) {
    const row = worksheet.getRow(at);
    const cells = values(row, row.cellCount);
    if (isHeader(cells) && cells.length > (header?.cells.length ?? 0)) {
      header = { at, cells: cells as string[] };
    }
  }
  if (!header) {
    throw new SheetError(
      `None of the top ${HEADER_ROWS} rows is a header: a row whose cells are all distinct text.`,
    );
  }
  const width = header.cells.length;
  if (width > MAX_SHEET_COLUMNS) {
    throw new SheetError(
      `The header has ${width} columns, more than ${MAX_SHEET_COLUMNS}.`,
    );
  }
  if (header.cells.some((text) => text.length > MAX_HEADER_LENGTH)) {
    throw new SheetError(
      `A header is longer than ${MAX_HEADER_LENGTH} characters.`,
    );
  }
  const columns = header.cells.map((text) => ({
    name: columnName(text),
    header: text,
  }));
  const names = new Set(columns.map((column) => column.name));
  if (names.size !== columns.length) {
    throw new SheetError(
      "Two headers make the same column name once ready for SQL.",
    );
  }

  const rows: Value[][] = [];
  for (let at = header.at + 1; at <= worksheet.rowCount; at++) {
    const row = worksheet.getRow(at);
    for (let column = width + 1; column <= row.cellCount; column++) {
      const cell = row.getCell(column);
      if (plain(cell.value, cell) !== null) {
        throw new SheetError(
          `Row ${at} has a value past the header's ${width} columns.`,
        );
      }
    }
    const cells = values(row, width);
    if (cells.some((cell) => cell !== null)) rows.push(cells);
  }

  // A last row labeled Total is a check on the data, not part of it.
  const last = rows.at(-1);
  const total =
    typeof last?.[0] === "string" && /^total$/i.test(last[0].trim())
      ? rows.pop()
      : undefined;

  const typed = columns.map((column, index) => ({
    ...column,
    type: typeOf(rows, index),
  }));
  return {
    columns: typed,
    rows,
    totals: total ? reconcile(typed, rows, total) : null,
  };
}

/** The first `width` cells of `row`, as plain values (1-based, as ExcelJS counts). */
function values(row: ExcelJS.Row, width: number): Value[] {
  const cells: Value[] = [];
  for (let column = 1; column <= width; column++) {
    const cell = row.getCell(column);
    cells.push(plain(cell.value, cell));
  }
  return cells;
}

/**
 * A cell's value as a person reads it: a formula as its saved result, rich text and a
 * link as their text, a merged cell as the cell it was merged from (ExcelJS gives the
 * master's value), and an empty string as no value. An error value or a formula with
 * no saved result throws: there's no value to read.
 */
function plain(value: ExcelJS.CellValue, cell: ExcelJS.Cell): Value {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new SheetError(`${cell.address} isn't a number.`);
    return value;
  }
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value.trim() === "" ? null : value;
  if ("error" in value) {
    throw new SheetError(`${cell.address} holds the error ${value.error}.`);
  }
  if ("formula" in value || "sharedFormula" in value) {
    if (value.result === undefined) {
      throw new SheetError(
        `${cell.address} is a formula with no saved result.`,
      );
    }
    return plain(value.result as ExcelJS.CellValue, cell);
  }
  if ("richText" in value) {
    return plain(value.richText.map((run) => run.text).join(""), cell);
  }
  if ("text" in value) return plain(value.text, cell);
  throw new SheetError(`${cell.address} holds a value that can't be read.`);
}

const isHeader = (cells: Value[]): boolean =>
  cells.length > 0 &&
  cells.every((cell) => typeof cell === "string") &&
  new Set(cells).size === cells.length;

/** A header as a SQL column name: "Unit price" is unit_price, "2026 Q1" is _2026_q1. */
export function columnName(header: string): string {
  const name = header
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (name === "") {
    throw new SheetError(`The header "${header}" has no letter or digit.`);
  }
  return /^[0-9]/.test(name) ? `_${name}` : name;
}

const isMidnight = (date: Date) =>
  date.getUTCHours() === 0 &&
  date.getUTCMinutes() === 0 &&
  date.getUTCSeconds() === 0 &&
  date.getUTCMilliseconds() === 0;

/** The type a single value has. */
function kindOf(value: string | number | boolean | Date): ColumnType {
  if (typeof value === "number") return "DOUBLE";
  if (typeof value === "boolean") return "BOOLEAN";
  if (value instanceof Date) return isMidnight(value) ? "DATE" : "TIMESTAMP";
  return "VARCHAR";
}

/**
 * The one type every value of the column fits: DOUBLE, DATE (dates at midnight),
 * TIMESTAMP, BOOLEAN, or VARCHAR when they disagree or the column is empty.
 */
function typeOf(rows: Value[][], index: number): ColumnType {
  let type: ColumnType | undefined;
  for (const row of rows) {
    const value = row[index];
    if (value === null || value === undefined) continue;
    const own = kindOf(value);
    if (type === undefined || type === own) type = own;
    else if (
      (type === "DATE" && own === "TIMESTAMP") ||
      (type === "TIMESTAMP" && own === "DATE")
    )
      type = "TIMESTAMP";
    else return "VARCHAR";
  }
  return type ?? "VARCHAR";
}

/** How many decimals `n` is written with, up to 10 (binary fractions have no end). */
function decimals(n: number): number {
  for (let places = 0; places < 10; places++) {
    if (Number(n.toFixed(places)) === n) return places;
  }
  return 10;
}

/**
 * Each numeric figure of the Total row against the sum of its column, both rounded to
 * the most decimals any of their values is written with: adding decimals in binary
 * leaves noise far below that place (0.1 + 0.2 is 0.30000000000000004), and any real
 * difference is at least one unit of it, so it is always reported. A figure under a
 * column that isn't a number column throws: it has no sum to check.
 */
function reconcile(columns: Column[], rows: Value[][], total: Value[]): Totals {
  const figures = columns.flatMap((column, index) => {
    const figure = total[index];
    if (typeof figure !== "number") return [];
    if (column.type !== "DOUBLE") {
      throw new SheetError(
        `The Total row has a figure under "${column.header}", which isn't a number column.`,
      );
    }
    let sum = 0;
    let places = decimals(figure);
    for (const row of rows) {
      const value = row[index] as number | null;
      if (value === null) continue;
      sum += value;
      if (places < 10) places = Math.max(places, decimals(value));
    }
    const round = (n: number) => Number(n.toFixed(places));
    return [
      {
        column: column.name,
        total: figure,
        sum: round(sum),
        difference: round(figure - round(sum)),
      },
    ];
  });
  return {
    reconciled: figures.every((figure) => figure.difference === 0),
    figures,
  };
}

// The sheets table: the file, its columns and totals, kept for retention.sheets days.

const StoredSheetSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  uploaded_by: z.string(),
  row_count: z.number().int(),
  columns: z.array(ColumnSchema),
  totals: TotalsSchema.nullable(),
  created_at: z.coerce.date(),
});
export type StoredSheet = z.infer<typeof StoredSheetSchema>;

const COLUMNS = "id, name, uploaded_by, row_count, columns, totals, created_at";

/**
 * Reads `bytes` as a sheet, then keeps the file, its columns and its totals; a file
 * that can't be read throws SheetError and nothing is stored. JSON is bound as text
 * with a cast ($n::text::jsonb): the postgres driver would encode a JSON string a second
 * time, so on Postgres the columns would read back as a string.
 */
export async function storeSheet(upload: {
  name: string;
  bytes: Uint8Array;
  uploadedBy: string;
}): Promise<StoredSheet> {
  const sheet = await readSheet(upload.bytes);
  const [row] = await query(
    `INSERT INTO sheets (id, name, bytes, uploaded_by, row_count, columns, totals)
     VALUES ($1, $2, $3, $4, $5, $6::text::jsonb, $7::text::jsonb)
     RETURNING ${COLUMNS}`,
    [
      crypto.randomUUID(),
      upload.name.trim().slice(0, 200) || "Sheet",
      upload.bytes,
      upload.uploadedBy,
      sheet.rows.length,
      JSON.stringify(sheet.columns),
      sheet.totals === null ? null : JSON.stringify(sheet.totals),
    ],
  );
  return StoredSheetSchema.parse(row);
}

/** The 100 newest sheets, without their files. */
export async function listSheets(): Promise<StoredSheet[]> {
  const rows = await query(
    `SELECT ${COLUMNS} FROM sheets ORDER BY created_at DESC, id LIMIT 100`,
  );
  return rows.map((row) => StoredSheetSchema.parse(row));
}

const isId = (id: string) => z.uuid().safeParse(id).success;

/** The sheet `id` as stored, without its file; null when there is none (or it expired). */
export async function getSheet(id: string): Promise<StoredSheet | null> {
  if (!isId(id)) return null;
  const [row] = await query(`SELECT ${COLUMNS} FROM sheets WHERE id = $1`, [
    id,
  ]);
  return row ? StoredSheetSchema.parse(row) : null;
}

/** The sheet `id` read again from its stored file; null when there is none. */
export async function loadSheet(id: string): Promise<Sheet | null> {
  if (!isId(id)) return null;
  const [row] = await query(`SELECT bytes FROM sheets WHERE id = $1`, [id]);
  return row ? readSheet(new Uint8Array(row.bytes as Uint8Array)) : null;
}
