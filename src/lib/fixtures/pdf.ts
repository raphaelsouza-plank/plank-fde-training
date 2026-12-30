/**
 * Builds PDFs for tests: real objects, a cross-reference table and a trailer, so pdf.js
 * reads them as it reads a real file. A typed page draws its lines in Helvetica; a
 * scanned page only paints a picture-like grey block, with no text at all.
 */

type Page = { lines: string[] } | { scan: true };

/** A PDF of typed pages, each given as its lines. */
export const textPdf = (pages: string[][]) =>
  pdf(pages.map((lines) => ({ lines })));

/** A PDF of `count` scanned pages: no text layer. */
export const scanPdf = (count: number) =>
  pdf(Array.from({ length: count }, () => ({ scan: true as const })));

const escape = (text: string) => text.replace(/[\\()]/g, (c) => `\\${c}`);

function stream(page: Page): string {
  if ("scan" in page) return "0.6 g 36 36 540 720 re f";
  return [
    "BT /F1 11 Tf 14 TL 72 740 Td",
    ...page.lines.map((line) => `(${escape(line)}) Tj T*`),
    "ET",
  ].join("\n");
}

function pdf(pages: Page[]): Uint8Array<ArrayBuffer> {
  // 1 catalog, 2 pages, 3 font, then a page object and its contents for each page.
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const [i, page] of pages.entries()) {
    const body = stream(page);
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
      `<< /Length ${Buffer.byteLength(body, "latin1")} >>\nstream\n${body}\nendstream`,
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
