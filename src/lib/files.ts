/**
 * What a file is, from its bytes alone: a PDF, PNG, JPEG or WebP by its signature, and a
 * zip by the names of its parts, read from the archive's central directory without
 * unpacking a part (D25). Every upload path reads a file with `readUpload`, so its name
 * and the type its sender claims never decide how it is read. A Word document's or a
 * workbook's text comes from `officeText`, which unpacks only the parts that hold it;
 * a Word document's is `docxText`, its tracked changes written in place as [+…+] and [-…-].
 */
import { inflateRawSync } from "node:zlib";

import type { Source } from "./extract.ts";
import { decodeEntities } from "./web.ts";

/** The office formats read as text: a Word document and an Excel workbook. */
export const DOCX =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const XLSX =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PPTX =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const ZIP = "application/zip";

/** The formats an upload may be, in the order a message lists them (D25). */
export const MEDIA_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  DOCX,
  XLSX,
] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

/** What an upload may be, for a message: MEDIA_TYPES in words. */
export const ACCEPTED_LIST =
  "a PDF, a PNG, JPEG or WebP image, a Word document (.docx) or an Excel workbook (.xlsx)";

/** Every format formatOf names: the accepted ones, and two it names only to refuse. */
type Format = MediaType | typeof PPTX | typeof ZIP;

/** What each format is called in a message. */
const FORMAT_NAMES: Record<Format, string> = {
  "application/pdf": "a PDF",
  "image/png": "a PNG image",
  "image/jpeg": "a JPEG image",
  "image/webp": "a WebP image",
  [DOCX]: "a Word document (.docx)",
  [XLSX]: "an Excel workbook (.xlsx)",
  [PPTX]: "a PowerPoint presentation",
  [ZIP]: "a zip archive",
};

/** The most of a Word document's or a workbook's text parts that is ever unpacked. */
export const MAX_UNPACKED_BYTES = 4 * 1024 * 1024;

const startsWith = (bytes: Uint8Array, signature: number[], at = 0) =>
  bytes.length >= at + signature.length &&
  signature.every((byte, i) => bytes[at + i] === byte);

/**
 * The format of `bytes`, or null when it is none formatOf names. It never throws: a
 * truncated file, or one that starts with the zip signature but holds no readable
 * central directory, is null.
 */
export function formatOf(bytes: Uint8Array): Format | null {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]))
    return "application/pdf"; // %PDF-
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && // RIFF
    startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8) // WEBP
  )
    return "image/webp";
  if (!startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return null; // PK\3\4
  const parts = zipEntries(bytes);
  if (!parts) return null;
  const names = new Set(parts.map((part) => part.name));
  if (names.has("word/document.xml")) return DOCX;
  if (names.has("xl/workbook.xml")) return XLSX;
  if (names.has("ppt/presentation.xml")) return PPTX;
  return ZIP;
}

/**
 * The largest file of each kind: Anthropic takes an image of up to 5 MB and a request of
 * up to 32 MB, and a Word document or a workbook is read for its text, capped at 10 MB.
 */
export const MAX_FILE_BYTES: Record<MediaType, number> = {
  "application/pdf": 32 * 1024 * 1024,
  "image/png": 5 * 1024 * 1024,
  "image/jpeg": 5 * 1024 * 1024,
  "image/webp": 5 * 1024 * 1024,
  [DOCX]: 10 * 1024 * 1024,
  [XLSX]: 10 * 1024 * 1024,
};

/** The largest upload of any kind, checked before a byte is read. */
export const MAX_UPLOAD_BYTES = Math.max(...Object.values(MAX_FILE_BYTES));

/** Each kind's limit, for a message: MAX_FILE_BYTES in words. */
export const SIZE_LIMITS = (() => {
  const mb = (type: MediaType) => MAX_FILE_BYTES[type] / 1024 / 1024;
  return `The file can be ${mb("application/pdf")} MB at most for a PDF, ${mb(DOCX)} MB for a Word document or an Excel workbook and ${mb("image/png")} MB for an image.`;
})();

const isMediaType = (format: Format | null): format is MediaType =>
  (MEDIA_TYPES as readonly (Format | null)[]).includes(format);

/** "A Word document (.docx)": a format's name at the start of a sentence. */
const named = (format: Format) =>
  `${FORMAT_NAMES[format][0]!.toUpperCase()}${FORMAT_NAMES[format].slice(1)}`;

/**
 * An upload's format from its bytes, or the sentence that refuses it: what the file is,
 * when formatOf can tell, and what is accepted; its size, when it is over its kind's
 * limit; or why a Word document or a workbook can't be read. Its text is unpacked here,
 * and returned, so a broken or oversized one is refused before any turn is taken.
 */
export function acceptFile(
  bytes: Uint8Array,
): { mediaType: MediaType; text?: string } | { error: string } {
  const format = formatOf(bytes);
  if (!isMediaType(format)) {
    const what = format
      ? `This one is ${FORMAT_NAMES[format]}`
      : "This one is none of them";
    return { error: `Upload ${ACCEPTED_LIST}. ${what}.` };
  }
  const limit = MAX_FILE_BYTES[format];
  if (bytes.byteLength > limit) {
    return {
      error: `${named(format)} can be ${limit / 1024 / 1024} MB at most.`,
    };
  }
  if (format === DOCX || format === XLSX) {
    try {
      return { mediaType: format, text: officeText(bytes, format) };
    } catch (error) {
      if (!(error instanceof OfficeFileError)) throw error;
      return {
        error: `The file looks like ${FORMAT_NAMES[format]} but can't be read: ${error.message}`,
      };
    }
  }
  return { mediaType: format };
}

/**
 * An uploaded file's format and the source to read it from, or the sentence that refuses
 * it: over MAX_UPLOAD_BYTES before a byte is read, then acceptFile. A Word document or a
 * workbook comes as the text acceptFile already unpacked, so a path that reads it at once
 * never unpacks it again (the inbox stores the bytes, and its run unpacks them later).
 */
export async function readUpload(
  file: File,
): Promise<{ mediaType: MediaType; source: Source } | { error: string }> {
  if (file.size > MAX_UPLOAD_BYTES) {
    return { error: `The file is over ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.` };
  }
  const data = new Uint8Array(await file.arrayBuffer());
  const accepted = acceptFile(data);
  if ("error" in accepted) return accepted;
  const { mediaType, text } = accepted;
  return {
    mediaType,
    source:
      text === undefined
        ? { kind: "file", data, mediaType }
        : { kind: "text", text },
  };
}

/** One part of a zip, as its central directory lists it. */
type Entry = {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  headerOffset: number;
};

const u16 = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8);
const u32 = (b: Uint8Array, at: number) =>
  (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0;

/**
 * The parts a zip's central directory lists, or null when it can't be read: no end
 * record, a directory outside the file, a record cut short or with the wrong signature,
 * or a zip64 archive (whose sizes live elsewhere). Nothing is unpacked.
 */
function zipEntries(bytes: Uint8Array): Entry[] | null {
  // The end record is 22 bytes plus a comment of up to 65,535, so it starts in the last 65,557.
  let end = -1;
  for (
    let at = bytes.length - 22;
    at >= Math.max(0, bytes.length - 65_557);
    at--
  ) {
    if (u32(bytes, at) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) return null;
  const count = u16(bytes, end + 10);
  const size = u32(bytes, end + 12);
  const offset = u32(bytes, end + 16);
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff)
    return null;
  if (offset + size > end) return null;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const entries: Entry[] = [];
  let at = offset;
  for (let i = 0; i < count; i++) {
    if (at + 46 > offset + size || u32(bytes, at) !== 0x02014b50) return null;
    const nameLength = u16(bytes, at + 28);
    const next =
      at + 46 + nameLength + u16(bytes, at + 30) + u16(bytes, at + 32);
    if (next > offset + size) return null;
    let name: string;
    try {
      name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    } catch {
      return null;
    }
    entries.push({
      name,
      method: u16(bytes, at + 10),
      compressedSize: u32(bytes, at + 20),
      size: u32(bytes, at + 24),
      headerOffset: u32(bytes, at + 42),
    });
    at = next;
  }
  return entries;
}

/** A Word document or a workbook could not be read as text. */
export class OfficeFileError extends Error {
  override name = "OfficeFileError";
}

/**
 * The text of a Word document (its paragraphs, one per line) or a workbook (each sheet's
 * rows, one per line, cells split by tabs). Only the parts that hold the text are
 * unpacked, and at most MAX_UNPACKED_BYTES of them in all; a file over that, or one
 * that can't be read, throws OfficeFileError.
 */
export function officeText(
  bytes: Uint8Array,
  format: typeof DOCX | typeof XLSX,
): string {
  const entries = zipEntries(bytes);
  if (!entries)
    throw new OfficeFileError("The file isn't a readable zip archive.");
  let budget = MAX_UNPACKED_BYTES;
  const decoder = new TextDecoder();
  const unpack = (entry: Entry): string => {
    const xml = inflate(bytes, entry, budget);
    budget -= xml.byteLength;
    return decoder.decode(xml);
  };
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  if (format === DOCX) {
    const document = byName.get("word/document.xml");
    if (!document)
      throw new OfficeFileError("The Word document has no text part.");
    return wordText(unpack(document));
  }
  const strings = byName.get("xl/sharedStrings.xml");
  const shared = strings ? sharedStrings(unpack(strings)) : [];
  const sheets = entries
    .map((entry) => ({
      entry,
      n: /^xl\/worksheets\/sheet(\d+)\.xml$/.exec(entry.name)?.[1],
    }))
    .filter(
      (sheet): sheet is { entry: Entry; n: string } => sheet.n !== undefined,
    )
    .sort((a, b) => Number(a.n) - Number(b.n));
  if (sheets.length === 0)
    throw new OfficeFileError("The workbook has no sheets.");
  return sheets
    .map(({ entry, n }) => `Sheet ${n}\n${sheetText(unpack(entry), shared)}`)
    .join("\n\n");
}

/**
 * Throws OfficeFileError unless every part of the zip unpacks, within `limit` bytes in
 * all: for a reader such as ExcelJS, which would unpack the whole archive with no limit.
 */
export function checkUnpacked(bytes: Uint8Array, limit: number): void {
  const entries = zipEntries(bytes);
  if (!entries)
    throw new OfficeFileError("The file isn't a readable zip archive.");
  let budget = limit;
  for (const entry of entries) {
    budget -= inflate(bytes, entry, budget, limit).byteLength;
  }
}

/** One part's bytes, unpacked into at most `budget` of the file's `limit` bytes. */
function inflate(
  bytes: Uint8Array,
  entry: Entry,
  budget: number,
  limit = MAX_UNPACKED_BYTES,
): Uint8Array {
  const over = () =>
    new OfficeFileError(
      `The file unpacks to more than ${limit / 1024 / 1024} MB of text.`,
    );
  if (entry.size > budget) throw over();
  const at = entry.headerOffset;
  if (at + 30 > bytes.length || u32(bytes, at) !== 0x04034b50) {
    throw new OfficeFileError(`The part ${entry.name} can't be found.`);
  }
  const start = at + 30 + u16(bytes, at + 26) + u16(bytes, at + 28);
  const data = bytes.subarray(start, start + entry.compressedSize);
  if (start + entry.compressedSize > bytes.length) {
    throw new OfficeFileError(`The part ${entry.name} is cut short.`);
  }
  if (entry.method === 0) return data;
  if (entry.method !== 8) {
    throw new OfficeFileError(
      `The part ${entry.name} is packed in a way that can't be unpacked here.`,
    );
  }
  try {
    // The listed size can lie: the cap is the remaining budget, whatever it claims.
    return inflateRawSync(data, { maxOutputLength: budget });
  } catch (error) {
    throw error instanceof RangeError
      ? over()
      : new OfficeFileError(`The part ${entry.name} can't be unpacked.`);
  }
}

const unclosed = (tag: string) =>
  new OfficeFileError(`A <${tag}> is never closed.`);

/**
 * Each `<tag …>…</tag>` or `<tag …/>` in `xml`, in order: its attributes and what it
 * holds. A linear scan with indexOf, never a backtracking regex, so a crafted part costs
 * no more than its length; a tag that is never closed throws OfficeFileError.
 */
function* elements(
  xml: string,
  tag: string,
): Generator<{ attributes: string; inner: string }> {
  const open = `<${tag}`;
  const close = `</${tag}>`;
  let at = 0;
  while ((at = xml.indexOf(open, at)) !== -1) {
    const after = xml[at + open.length];
    // `<w:p` must not match `<w:pPr`, nor `<c` match `<col`.
    if (after !== ">" && after !== "/" && !/\s/.test(after ?? "")) {
      at += open.length;
      continue;
    }
    const end = xml.indexOf(">", at);
    if (end === -1) throw unclosed(tag);
    if (xml[end - 1] === "/") {
      yield { attributes: xml.slice(at + open.length, end - 1), inner: "" };
      at = end + 1;
      continue;
    }
    const closing = xml.indexOf(close, end + 1);
    if (closing === -1) throw unclosed(tag);
    yield {
      attributes: xml.slice(at + open.length, end),
      inner: xml.slice(end + 1, closing),
    };
    at = closing + close.length;
  }
}

/** The text inside every `<tag>` in `xml`, decoded and joined. */
const runs = (xml: string, tag: string) =>
  Array.from(elements(xml, tag), ({ inner }) => decodeEntities(inner)).join("");

/**
 * The text of a Word document's body (word/document.xml only: its headers, footers,
 * footnotes and comments are not read): each paragraph on a line, a table row on a line
 * with its cells split by " | ", and each tracked change in its place in the sentence,
 * an insertion as [+60+] and a deletion as [-30-]. Throws OfficeFileError for a file
 * officeText can't read.
 */
export function docxText(bytes: Uint8Array): string {
  return officeText(bytes, DOCX);
}

/** The marks docxText writes around a tracked change, by the tag that holds it. */
const CHANGES: Record<string, "+" | "-"> = {
  "w:ins": "+",
  "w:moveTo": "+",
  "w:del": "-",
  "w:moveFrom": "-",
};

/** The tags whose opening and closing docxText follows, to report one never closed. */
const FOLLOWED = new Set([
  "w:p",
  "w:tc",
  "w:tr",
  "w:t",
  "w:delText",
  "w:tabs",
  ...Object.keys(CHANGES),
]);

/**
 * docxText's one pass over word/document.xml: tag by tag with indexOf, never a
 * backtracking regex, so a crafted part costs no more than its length. Text is taken
 * from `<w:t>` and, inside a deletion, `<w:delText>`; consecutive text under the same
 * mark is written as one change. A paragraph inside a table cell joins its cell, the
 * cell's paragraphs split by spaces. A followed tag never closed throws OfficeFileError.
 */
/**
 * Where the tag that starts at `tag` ends, or -1: the first ">" outside a quoted
 * attribute value, so an author named "x/>" can't close a change early.
 */
function tagEnd(xml: string, tag: number): number {
  let quote = "";
  for (let at = tag + 1; at < xml.length; at++) {
    const char = xml[at];
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === ">") return at;
  }
  return -1;
}

function wordText(xml: string): string {
  const lines: string[] = [];
  const open: string[] = [];
  const rows: string[][] = [];
  const cells: string[][] = [];
  // Each part of a paragraph is plain text (change 0) or the text of one change.
  let paragraph: { mark: "" | "+" | "-"; change: number; text: string }[] = [];
  // The changes the text is inside, innermost last: an insertion later deleted reads
  // as a deletion.
  // Each change has its own id, so two changes side by side stay two.
  const changes: { mark: "+" | "-"; id: number }[] = [];
  let opened = 0;
  // A finished paragraph or row goes into the table cell it sits in, else on a line.
  const emit = (line: string) => {
    const cell = cells.at(-1);
    if (cell) cell.push(line);
    else lines.push(line);
  };
  const add = (text: string) => {
    const last = paragraph.at(-1);
    const { mark, id: change } = changes.at(-1) ?? { mark: "", id: 0 };
    if (last && last.change === change) last.text += text;
    else paragraph.push({ mark, change, text });
  };
  let at = 0;
  while (at < xml.length) {
    const tag = xml.indexOf("<", at);
    if (tag === -1) break;
    const inside = open.at(-1);
    if ((inside === "w:t" || inside === "w:delText") && tag > at) {
      add(decodeEntities(xml.slice(at, tag)));
    }
    const end = tagEnd(xml, tag);
    if (end === -1) throw unclosed(open.at(-1) ?? xml.slice(tag + 1, tag + 20));
    at = end + 1;
    // Word writes no CDATA, comment or DOCTYPE in a document; one would hide tags as
    // text, or text as tags.
    if (xml[tag + 1] === "!") {
      throw new OfficeFileError(
        "The Word document holds markup Word doesn't write.",
      );
    }
    const closing = xml[tag + 1] === "/";
    const selfClosing = xml[end - 1] === "/";
    const name = /^[^\s/>]+/.exec(xml.slice(tag + (closing ? 2 : 1), end))?.[0];
    if (!name) continue;
    if (!closing && !selfClosing && FOLLOWED.has(name)) open.push(name);
    if (closing && FOLLOWED.has(name)) {
      if (open.at(-1) !== name) continue;
      open.pop();
    }
    // A tab inside <w:tabs> is a tab stop, not a tab in the text.
    if (name === "w:tab" && selfClosing && open.at(-1) !== "w:tabs") add("\t");
    else if (name === "w:br" && selfClosing) add("\n");
    else if (name in CHANGES) {
      // A self-closing change marks a paragraph mark or a property, not text.
      if (closing) changes.pop();
      else if (!selfClosing)
        changes.push({ mark: CHANGES[name]!, id: ++opened });
    } else if (name === "w:p") {
      if (closing || selfClosing) {
        // Text that already reads [+, +], [- or -] would pass for a tracked change.
        if (/\[[+-]|[+-]\]/.test(paragraph.map((part) => part.text).join(""))) {
          throw new OfficeFileError(
            "The Word document's text already holds a change mark ([+, +], [- or -]), which would read as a tracked change.",
          );
        }
        const line = paragraph
          .map((part) =>
            part.mark ? `[${part.mark}${part.text}${part.mark}]` : part.text,
          )
          .join("");
        emit(line);
        paragraph = [];
      }
    } else if (name === "w:tc" && !selfClosing) {
      if (closing) rows.at(-1)?.push((cells.pop() ?? []).join(" ").trim());
      else cells.push([]);
    } else if (name === "w:tr" && !selfClosing) {
      if (closing) emit((rows.pop() ?? []).join(" | "));
      else rows.push([]);
    }
  }
  if (open.length > 0) throw unclosed(open.at(-1)!);
  return lines.join("\n").trim();
}

/** A workbook's shared strings, in order. */
function sharedStrings(xml: string): string[] {
  return Array.from(elements(xml, "si"), ({ inner }) => runs(inner, "t"));
}

/** A sheet's rows, one per line, cells split by tabs; an empty cell keeps its column. */
function sheetText(xml: string, shared: string[]): string {
  return Array.from(elements(xml, "row"), ({ inner: row }) =>
    Array.from(elements(row, "c"), ({ attributes, inner }) => {
      const type = /\st="(\w+)"/.exec(attributes)?.[1];
      if (type === "inlineStr") return runs(inner, "t");
      const value = runs(inner, "v");
      return type === "s" ? (shared[Number(value)] ?? "") : value;
    }).join("\t"),
  ).join("\n");
}
