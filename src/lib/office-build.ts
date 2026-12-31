/**
 * Builds zip archives, Word documents and workbooks: real local headers, a central
 * directory and an end record, each part deflated or stored, so files.ts reads what Word
 * and Excel write. The tests build their files with it, and `pnpm formats` builds the
 * contracts it measures (`docxFrom`), so it lives outside `fixtures/` and imports with
 * relative `./x.ts` paths, which plain Node can load.
 */
import { crc32, deflateRawSync } from "node:zlib";

import { CHANGE_MARK } from "./document-model.ts";

type Part = {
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
  return wordFile(
    paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join(""),
    extra,
  );
}

/** A Word package around `body`, the XML inside <w:body>. */
/**
 * The content types a Word package declares, so Word and LibreOffice open it as a
 * document, not only files.ts: its relationships, its XML and its main part.
 */
const WORD_CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  "</Types>";

function wordFile(body: string, extra: Part[] = []): Uint8Array<ArrayBuffer> {
  return zip([
    { name: "[Content_Types].xml", data: WORD_CONTENT_TYPES },
    {
      name: "word/document.xml",
      data: `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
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

const escapeXml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * A minimal Word document built from `paragraphs` written in docxText's notation, for
 * tests: plain text becomes a run, [+…+] an insertion and [-…-] a deletion by `author`,
 * each its own tracked change, and a line with " | " a table row (consecutive rows make
 * one table), so docxText reads each paragraph back as written. It builds the file
 * from nothing: it never opens or fills a template.
 */
export function docxFrom(
  paragraphs: string[],
  author: string,
): Uint8Array<ArrayBuffer> {
  let id = 0;
  const change = (tag: "w:ins" | "w:del", run: string) =>
    `<${tag} w:id="${++id}" w:author="${escapeXml(author)}" w:date="2026-12-30T00:00:00Z">${run}</${tag}>`;
  const runs = (text: string) =>
    text
      .split(new RegExp(`(${CHANGE_MARK.source})`))
      .filter((part) => part !== "")
      .map((part) => {
        const inner = escapeXml(part.slice(2, -2));
        // Word writes no empty change, and one would read back as nothing.
        if (CHANGE_MARK.test(part) && inner === "") {
          throw new Error(`An empty change, ${part}, is not a change.`);
        }
        if (part.startsWith("[+") && part.endsWith("+]")) {
          return change(
            "w:ins",
            `<w:r><w:t xml:space="preserve">${inner}</w:t></w:r>`,
          );
        }
        if (part.startsWith("[-") && part.endsWith("-]")) {
          return change(
            "w:del",
            `<w:r><w:delText xml:space="preserve">${inner}</w:delText></w:r>`,
          );
        }
        return `<w:r><w:t xml:space="preserve">${escapeXml(part)}</w:t></w:r>`;
      })
      .join("");
  const paragraph = (text: string) => `<w:p>${runs(text)}</w:p>`;
  let body = "";
  for (const [i, text] of paragraphs.entries()) {
    if (!text.includes(" | ")) {
      body += paragraph(text);
      continue;
    }
    const row = `<w:tr>${text
      .split(" | ")
      .map((cell) => `<w:tc>${paragraph(cell)}</w:tc>`)
      .join("")}</w:tr>`;
    const first = !paragraphs[i - 1]?.includes(" | ");
    const last = !paragraphs[i + 1]?.includes(" | ");
    body += `${first ? "<w:tbl>" : ""}${row}${last ? "</w:tbl>" : ""}`;
  }
  return wordFile(body, [
    {
      name: "_rels/.rels",
      data:
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    },
  ]);
}
