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
 * The text of each page of a PDF, in order, read one page at a time until their text
 * passes `characters` (what comes after would be cut, so it is never read). pdf.js
 * takes over (detaches) the buffer it is given, so it gets a copy and the caller keeps
 * the file. Throws for a PDF over MAX_PDF_PAGES pages, before reading any text, and
 * whatever pdf.js throws for a file it can't read (broken, encrypted).
 */
export async function pdfPages(
  bytes: Uint8Array,
  characters = Infinity,
): Promise<string[]> {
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
