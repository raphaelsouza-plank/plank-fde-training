import { constants, inflateRawSync } from "node:zlib";

import { extractText, getDocumentProxy } from "unpdf";

/**
 * A PDF's text, page by page, through pdf.js (the unpdf package, D26), and whether those
 * pages look scanned: what route (extract.ts) decides a PDF's path by.
 */

/**
 * Pages whose letters and digits average fewer than this are taken for a scan. A
 * heuristic: 100 sent a short typed test document down the scan path, and a sparse
 * typed page below 50 goes as the file, which costs more and loses nothing.
 */
export const SCANNED_BELOW = 50;

/** The most pages a PDF is read as text from; a longer one goes as the file. */
export const MAX_PDF_PAGES = 100;

/**
 * The most a PDF's Flate streams may unpack to, in all, for it to be read as text. pdf.js
 * unpacks a stream with no limit, so a 3 MB PDF of packed zeros took 3 GB; one past this
 * goes as the file, which loses nothing.
 */
export const MAX_PDF_UNPACKED_BYTES = 32 * 1024 * 1024;

/**
 * Names that hide a stream's real bytes from checkStreams: filters, by name and pdf.js's
 * abbreviation, that wrap a stream (so a Flate bomb inside goes unmeasured) or unpack it
 * past what it measures, and Encrypt, since pdf.js opens a PDF encrypted with no password
 * and unpacks what it decrypts. Modern PDFs rarely use them; a PDF naming one goes as
 * the file.
 */
const UNMEASURED = new Set([
  "ASCIIHexDecode",
  "AHx",
  "ASCII85Decode",
  "A85",
  "LZWDecode",
  "LZW",
  "RunLengthDecode",
  "RL",
  "BrotliDecode",
  "Encrypt",
]);

/** The stream keyword as pdf.js reads it: a token after a dictionary, not inside a word. */
const STREAM_KEYWORD = /(?<=[\s\0>])stream(?![^\s\0()<>[\]{}/%])/g;
/** A name as pdf.js reads it: a slash, then everything up to a delimiter. */
const NAME = /\/([^\s\0()<>[\]{}/%]+)/g;

/**
 * Throws unless the PDF is safe to hand pdf.js: it names nothing in UNMEASURED (#xx
 * escapes decoded) and its Flate streams unpack within MAX_PDF_UNPACKED_BYTES in
 * all. No dictionary is read, so no way of writing one hides a stream: wherever pdf.js
 * could start a stream's data (the line after a stream keyword), data with the header
 * pdf.js reads as Flate is unpacked with zlib's own cap. Each unpacked stream is checked
 * the same way, for the names an object stream holds and for Flate packed twice.
 */
function checkStreams(bytes: Uint8Array): void {
  let budget = MAX_PDF_UNPACKED_BYTES;
  const check = (data: Uint8Array) => {
    const text = Buffer.from(
      data.buffer,
      data.byteOffset,
      data.byteLength,
    ).toString("latin1");
    for (const [, written] of text.matchAll(NAME)) {
      const name = written!.replace(/#([0-9A-Fa-f]{2})/g, (_, hex: string) =>
        String.fromCharCode(parseInt(hex, 16)),
      );
      if (UNMEASURED.has(name)) {
        throw new Error(
          name === "Encrypt"
            ? "The PDF is encrypted."
            : `The PDF uses the ${name} filter.`,
        );
      }
    }
    for (const match of text.matchAll(STREAM_KEYWORD)) {
      unpack(data.subarray(nextLine(text, match.index + "stream".length)));
    }
  };
  const unpack = (data: Uint8Array) => {
    const [cmf, flg] = data;
    // pdf.js's own test for a Flate header; other data it doesn't read as Flate.
    if (
      cmf === undefined ||
      flg === undefined ||
      (cmf & 0x0f) !== 8 ||
      ((cmf << 8) + flg) % 31 !== 0 ||
      flg & 0x20
    ) {
      return;
    }
    let output: Buffer;
    try {
      // Raw, past the two header bytes, as pdf.js reads it; zlib stops at the stream's
      // end, so what follows it is never read.
      output = inflateRawSync(data.subarray(2), {
        maxOutputLength: budget,
        finishFlush: constants.Z_SYNC_FLUSH,
      });
    } catch (error) {
      throw new Error(
        error instanceof RangeError
          ? `The PDF unpacks to more than ${MAX_PDF_UNPACKED_BYTES / 1024 / 1024} MB.`
          : "A stream can't be unpacked.",
      );
    }
    budget -= output.byteLength;
    check(output);
    unpack(output);
  };
  check(bytes);
}

/** Where pdf.js starts a stream's data: past the end of the keyword's line. */
function nextLine(text: string, at: number): number {
  while (at < text.length && text[at] !== "\n" && text[at] !== "\r") at += 1;
  if (text[at] === "\r") at += 1;
  if (text[at] === "\n") at += 1;
  return at;
}

/**
 * The text of each page of a PDF, in order, read one page at a time until their text
 * passes `characters` (what comes after would be cut, so it is never read). pdf.js
 * takes over (detaches) the buffer it is given, so it gets a copy and the caller keeps
 * the file. Throws for a PDF checkStreams refuses (a filter it can't measure, or
 * Flate streams unpacking past MAX_PDF_UNPACKED_BYTES) or over MAX_PDF_PAGES pages, before reading any text, and whatever
 * pdf.js throws for a file it can't read (broken, encrypted).
 */
export async function pdfPages(
  bytes: Uint8Array,
  characters = Infinity,
): Promise<string[]> {
  checkStreams(bytes);
  // new Uint8Array copies: a Buffer's slice() is a view of the same memory, and pdf.js
  // wants a plain Uint8Array.
  const pdf = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0 });
  try {
    if (pdf.numPages > MAX_PDF_PAGES) {
      throw new Error(`The PDF has ${pdf.numPages} pages.`);
    }
    const pages: string[] = [];
    let read = 0;
    for (let n = 1; n <= pdf.numPages && read <= characters; n += 1) {
      const { text } = await extractText(pdf, { pages: [n] });
      const page = text[0] ?? "";
      pages.push(page);
      read += page.length;
    }
    return pages;
  } finally {
    await pdf.loadingTask.destroy();
  }
}

/** True when the pages average fewer than SCANNED_BELOW letters and digits; no pages is a scan. */
export function scanned(pages: string[]): boolean {
  if (pages.length === 0) return true;
  const characters = pages.reduce(
    (sum, page) => sum + (page.match(/[\p{L}\p{N}]/gu)?.length ?? 0),
    0,
  );
  return characters / pages.length < SCANNED_BELOW;
}
