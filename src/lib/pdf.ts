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

/**
 * The text of each page of a PDF, in order. pdf.js takes over (detaches) the buffer it
 * is given, so it gets a copy and the caller keeps the file. Throws whatever pdf.js
 * throws for a file it can't read (broken, encrypted).
 */
export async function pdfPages(bytes: Uint8Array): Promise<string[]> {
  // new Uint8Array copies: a Buffer's slice() is a view of the same memory, and pdf.js
  // wants a plain Uint8Array.
  const pdf = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0 });
  try {
    const { text } = await extractText(pdf, { mergePages: false });
    return text;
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
