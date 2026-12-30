/**
 * What a file is, from its bytes alone: a PDF, PNG, JPEG or WebP by its signature, and a
 * zip by the names of its parts, read from the archive's central directory without
 * unpacking a part (D25). Every upload path reads a file with `readUpload`, so its name
 * and the type its sender claims never decide how it is read. A Word document's or a
 * workbook's text comes from `officeText`, which unpacks only the parts that hold it.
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
 * unpacked, at most MAX_UNPACKED_BYTES of them in all: a file whose text parts claim
 * more is refused before one is unpacked, and one that lies is stopped at the cap.
 * Reading stops after MAX_ELEMENTS elements, past the text the model is given. A file
 * over the cap, or one that can't be read, throws OfficeFileError.
 */
export function officeText(
  bytes: Uint8Array,
  format: typeof DOCX | typeof XLSX,
): string {
  const entries = zipEntries(bytes);
  if (!entries)
    throw new OfficeFileError("The file isn't a readable zip archive.");
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const document = byName.get("word/document.xml");
  const strings = byName.get("xl/sharedStrings.xml");
  const sheets = entries
    .map((entry) => ({
      entry,
      n: /^xl\/worksheets\/sheet(\d+)\.xml$/.exec(entry.name)?.[1],
    }))
    .filter(
      (sheet): sheet is { entry: Entry; n: string } => sheet.n !== undefined,
    )
    .sort((a, b) => Number(a.n) - Number(b.n));
  if (format === DOCX && !document)
    throw new OfficeFileError("The Word document has no text part.");
  if (format === XLSX && sheets.length === 0)
    throw new OfficeFileError("The workbook has no sheets.");
  const parts =
    format === DOCX
      ? [document!]
      : [...(strings ? [strings] : []), ...sheets.map(({ entry }) => entry)];
  if (parts.reduce((sum, entry) => sum + entry.size, 0) > MAX_UNPACKED_BYTES)
    throw tooLarge();

  let budget = MAX_UNPACKED_BYTES;
  const decoder = new TextDecoder();
  const unpack = (entry: Entry): string => {
    const xml = inflate(bytes, entry, budget);
    budget -= xml.byteLength;
    return decoder.decode(xml);
  };
  const read: Reading = { left: MAX_ELEMENTS };
  if (format === DOCX) return wordText(unpack(document!), read);
  const shared = sharedStrings(strings ? unpack(strings) : "", read);
  const texts: string[] = [];
  for (const { entry, n } of sheets) {
    if (read.left <= 0) break;
    texts.push(`Sheet ${n}\n${sheetText(unpack(entry), shared, read)}`);
  }
  return texts.join("\n\n");
}

const tooLarge = () =>
  new OfficeFileError(
    `The file unpacks to more than ${MAX_UNPACKED_BYTES / 1024 / 1024} MB of text.`,
  );

/** One part's bytes, unpacked into at most `budget` bytes. */
function inflate(bytes: Uint8Array, entry: Entry, budget: number): Uint8Array {
  const at = entry.headerOffset;
  if (at + 30 > bytes.length || u32(bytes, at) !== 0x04034b50) {
    throw new OfficeFileError(`The part ${entry.name} can't be found.`);
  }
  const start = at + 30 + u16(bytes, at + 26) + u16(bytes, at + 28);
  const data = bytes.subarray(start, start + entry.compressedSize);
  if (start + entry.compressedSize > bytes.length) {
    throw new OfficeFileError(`The part ${entry.name} is cut short.`);
  }
  if (entry.method === 0) {
    if (data.byteLength > budget) throw tooLarge();
    return data;
  }
  if (entry.method !== 8) {
    throw new OfficeFileError(
      `The part ${entry.name} is packed in a way that can't be unpacked here.`,
    );
  }
  try {
    // The listed size can lie: the cap is the remaining budget, whatever it claims.
    return inflateRawSync(data, { maxOutputLength: budget });
  } catch (error) {
    if (error instanceof RangeError) throw tooLarge();
    throw new OfficeFileError(`The part ${entry.name} can't be unpacked.`);
  }
}

/**
 * The most elements (paragraphs, runs, rows, cells, strings) one file's text is read
 * from. A real document reaches the model's 20,000 characters well before it; past it,
 * reading stops, so a part of 4 MB of empty elements costs no more than a real one.
 */
export const MAX_ELEMENTS = 100_000;

/** The elements a file's reading has left, shared by every part it reads. */
type Reading = { left: number };

const unclosed = (tag: string) =>
  new OfficeFileError(`A <${tag}> is never closed.`);

/**
 * Each `<tag …>…</tag>` or `<tag …/>` in `xml`, in order: its attributes and what it
 * holds, until the reading has no elements left. A linear scan with indexOf, never a
 * backtracking regex; a tag that is never closed throws OfficeFileError.
 */
function* elements(
  xml: string,
  tag: string,
  read: Reading,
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
    if (read.left-- <= 0) return;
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
const runs = (xml: string, tag: string, read: Reading) =>
  Array.from(elements(xml, tag, read), ({ inner }) =>
    decodeEntities(inner),
  ).join("");

/** A Word document's paragraphs, one per line, with its tabs and line breaks. */
function wordText(xml: string, read: Reading): string {
  return Array.from(elements(xml, "w:p", read), ({ inner }) =>
    runs(
      inner
        .replaceAll("<w:tab/>", "<w:t>\t</w:t>")
        .replaceAll("<w:br/>", "<w:t>\n</w:t>"),
      "w:t",
      read,
    ),
  )
    .join("\n")
    .trim();
}

/**
 * A workbook's shared strings, by index, read only as far as a cell asks: a list of a
 * million strings that no cell names is never read.
 */
function sharedStrings(xml: string, read: Reading): (index: number) => string {
  const items = elements(xml, "si", read);
  const seen: string[] = [];
  return (index) => {
    while (seen.length <= index) {
      const next = items.next();
      if (next.done) break;
      seen.push(runs(next.value.inner, "t", read));
    }
    return seen[index] ?? "";
  };
}

/** A sheet's rows, one per line, cells split by tabs; an empty cell keeps its column. */
function sheetText(
  xml: string,
  shared: (index: number) => string,
  read: Reading,
): string {
  return Array.from(elements(xml, "row", read), ({ inner: row }) =>
    Array.from(elements(row, "c", read), ({ attributes, inner }) => {
      const type = /\st="(\w+)"/.exec(attributes)?.[1];
      if (type === "inlineStr") return runs(inner, "t", read);
      const value = runs(inner, "v", read);
      return type === "s" ? shared(Number(value)) : value;
    }).join("\t"),
  ).join("\n");
}
