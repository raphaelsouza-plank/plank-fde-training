/**
 * Builds PDFs for tests: real objects, a cross-reference table and a trailer, so pdf.js
 * reads them as it reads a real file. A typed page draws its lines in Helvetica; a
 * scanned page only paints a picture-like grey block, with no text at all. Contents are
 * written as they are, or packed with FlateDecode (`filters`), as most PDFs are.
 */
import { deflateSync } from "node:zlib";

type Page = { lines: string[] } | { scan: true } | { zeros: number };

/** A PDF of typed pages, each given as its lines, its contents packed by `filters`. */
export const textPdf = (pages: string[][], filters: Filter[] = []) =>
  pdf(
    pages.map((lines) => ({ lines })),
    filters,
  );

/** A PDF of `count` scanned pages: no text layer. */
export const scanPdf = (count: number) =>
  pdf(Array.from({ length: count }, () => ({ scan: true as const })));

/**
 * A PDF whose one page's contents unpack to `size` zero bytes, packed by `filters`: a
 * small file, a huge read.
 */
export const bombPdf = (size: number, filters: Filter[] = ["FlateDecode"]) =>
  pdf([{ zeros: size }], filters);

type Filter = "FlateDecode" | "ASCIIHexDecode";

const escape = (text: string) => text.replace(/[\\()]/g, (c) => `\\${c}`);

function stream(page: Page): string {
  if ("scan" in page) return "0.6 g 36 36 540 720 re f";
  if ("zeros" in page) return "";
  return [
    "BT /F1 11 Tf 14 TL 72 740 Td",
    ...page.lines.map((line) => `(${escape(line)}) Tj T*`),
    "ET",
  ].join("\n");
}

/** The contents packed by each filter, the last one listed first applied (as PDF reads them). */
function pack(page: Page, filters: Filter[]): Buffer {
  let data =
    "zeros" in page
      ? Buffer.alloc(page.zeros)
      : Buffer.from(stream(page), "latin1");
  for (const filter of [...filters].reverse()) {
    data =
      filter === "FlateDecode"
        ? deflateSync(data)
        : Buffer.from(`${data.toString("hex")}>`, "latin1");
  }
  return data;
}

function pdf(pages: Page[], filters: Filter[] = []): Uint8Array<ArrayBuffer> {
  // 1 catalog, 2 pages, 3 font, then a page object and its contents for each page.
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const [i, page] of pages.entries()) {
    const body = pack(page, filters).toString("latin1");
    const filter =
      filters.length === 0
        ? ""
        : ` /Filter [${filters.map((name) => `/${name}`).join(" ")}]`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
      `<< /Length ${body.length}${filter} >>\nstream\n${body}\nendstream`,
    );
  }
  let out = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const at = Buffer.byteLength(out, "latin1");
    out += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets
    .map((at) => `${String(at).padStart(10, "0")} 00000 n \n`)
    .join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}
