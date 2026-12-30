/**
 * Builds zip archives for tests: real local headers, a central directory and an end
 * record, each part deflated or stored, so files.ts reads what Word and Excel write.
 */
import { crc32, deflateRawSync } from "node:zlib";

export type Part = {
  name: string;
  data: string | Uint8Array;
  /** 8 deflates (the default), 0 stores, anything else is written as is. */
  method?: number;
  /** Written in place of the packed bytes, as a broken or hostile archive would be. */
  packed?: Uint8Array;
  /** The unpacked size the directory claims, in place of the real one. */
  claimedSize?: number;
};

const u16 = (n: number) => [n & 0xff, (n >>> 8) & 0xff];
const u32 = (n: number) => [
  n & 0xff,
  (n >>> 8) & 0xff,
  (n >>> 16) & 0xff,
  (n >>> 24) & 0xff,
];

/** A zip of `parts`, in order. */
export function zip(parts: Part[]): Uint8Array<ArrayBuffer> {
  const local: number[] = [];
  const central: number[] = [];
  for (const part of parts) {
    const data =
      typeof part.data === "string"
        ? new TextEncoder().encode(part.data)
        : part.data;
    const method = part.method ?? 8;
    const packed = part.packed ?? (method === 8 ? deflateRawSync(data) : data);
    const name = new TextEncoder().encode(part.name);
    const size = part.claimedSize ?? data.byteLength;
    const fields = [
      ...u16(20), // version needed
      ...u16(0), // flags
      ...u16(method),
      ...u16(0), // time
      ...u16(0), // date
      ...u32(crc32(data)),
      ...u32(packed.byteLength),
      ...u32(size),
      ...u16(name.byteLength),
      ...u16(0), // extra
    ];
    const offset = local.length;
    local.push(...u32(0x04034b50), ...fields, ...name, ...packed);
    central.push(
      ...u32(0x02014b50),
      ...u16(20), // version made by
      ...fields,
      ...u16(0), // comment
      ...u16(0), // disk
      ...u16(0), // internal attributes
      ...u32(0), // external attributes
      ...u32(offset),
      ...name,
    );
  }
  const end = [
    ...u32(0x06054b50),
    ...u16(0),
    ...u16(0),
    ...u16(parts.length),
    ...u16(parts.length),
    ...u32(central.length),
    ...u32(local.length),
    ...u16(0),
  ];
  return new Uint8Array([...local, ...central, ...end]);
}

/** A Word document whose paragraphs are `paragraphs`, plus what Word writes beside them. */
export function docx(
  paragraphs: string[],
  extra: Part[] = [],
): Uint8Array<ArrayBuffer> {
  const body = paragraphs
    .map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`)
    .join("");
  return zip([
    { name: "[Content_Types].xml", data: "<Types/>" },
    {
      name: "word/document.xml",
      data: `<?xml version="1.0"?><w:document><w:body>${body}</w:body></w:document>`,
    },
    ...extra,
  ]);
}

/** An Excel workbook with one sheet per entry in `sheets`, each a list of rows of strings. */
export function xlsx(sheets: string[][][]): Uint8Array<ArrayBuffer> {
  const strings: string[] = [];
  const index = (text: string) => {
    if (!strings.includes(text)) strings.push(text);
    return strings.indexOf(text);
  };
  const sheetParts = sheets.map((rows, i) => ({
    name: `xl/worksheets/sheet${i + 1}.xml`,
    data: `<worksheet><sheetData>${rows
      .map(
        (row, r) =>
          `<row r="${r + 1}">${row
            .map((cell) =>
              /^-?\d+(\.\d+)?$/.test(cell)
                ? `<c><v>${cell}</v></c>`
                : `<c t="s"><v>${index(cell)}</v></c>`,
            )
            .join("")}</row>`,
      )
      .join("")}</sheetData></worksheet>`,
  }));
  return zip([
    { name: "[Content_Types].xml", data: "<Types/>" },
    { name: "xl/workbook.xml", data: "<workbook/>" },
    {
      name: "xl/sharedStrings.xml",
      data: `<sst>${strings.map((s) => `<si><t>${s}</t></si>`).join("")}</sst>`,
    },
    ...sheetParts,
  ]);
}
