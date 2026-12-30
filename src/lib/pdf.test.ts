import { getDocumentProxy } from "unpdf";
import { describe, expect, it, vi } from "vitest";

import { MAX_TEXT_CHARACTERS, route } from "@/lib/extract";
import { DOCX } from "@/lib/files";
import { docx } from "@/lib/fixtures/zip";
import { scanPdf, textPdf } from "@/lib/fixtures/pdf";
import { MAX_PDF_PAGES, pdfPages, SCANNED_BELOW, scanned } from "@/lib/pdf";

// The real pdf.js, watched: which buffer each call is handed.
vi.mock("unpdf", async (importOriginal) => {
  const unpdf = await importOriginal<typeof import("unpdf")>();
  return { ...unpdf, getDocumentProxy: vi.fn(unpdf.getDocumentProxy) };
});

const INVOICE_LINES = [
  "INVOICE INV-4471",
  "Acme Supplies Co., 12 Harbor Road",
  "Issued 2026-12-01, due 2026-12-31, Net 30",
  "Copier paper, 40 cases at 32.50: 1,300.00",
  "Subtotal 1,436.44  Tax 114.91  Total USD 1,551.35",
];

/** `n` letters and digits, padded with spaces and punctuation that don't count. */
const page = (n: number) => `${"a1".repeat(n / 2)}${n % 2 ? "b" : ""} - . ,`;

describe("pdfPages", () => {
  it("returns each page's text in order, and leaves the caller's buffer whole", async () => {
    const bytes = textPdf([INVOICE_LINES, ["Page two: thank you"]]);
    const before = bytes.slice();

    const pages = await pdfPages(bytes);

    expect(pages).toHaveLength(2);
    expect(pages[0]).toContain("INVOICE INV-4471");
    expect(pages[0]).toContain("Total USD 1,551.35");
    expect(pages[1]).toContain("Page two: thank you");
    // pdf.js detaches the buffer it is handed: the caller's must not be that one.
    expect(bytes.buffer.byteLength).toBe(before.byteLength);
    expect(bytes).toEqual(before);
  });

  it("hands pdf.js a copy, never the caller's memory, for a Uint8Array or a Buffer", async () => {
    const bytes = textPdf([INVOICE_LINES]);
    const buffer = Buffer.from(bytes);
    for (const given of [bytes, buffer]) {
      vi.mocked(getDocumentProxy).mockClear();
      await pdfPages(given);
      const [handed] = vi.mocked(getDocumentProxy).mock.calls[0]!;
      // pdf.js empties what it is handed, so only its buffer can be compared.
      expect((handed as Uint8Array).buffer).not.toBe(given.buffer);
      expect(new Uint8Array(given)).toEqual(new Uint8Array(bytes));
    }
  });

  it("gives a scanned page no text, and throws for a file pdf.js can't read", async () => {
    expect(await pdfPages(scanPdf(2))).toEqual(["", ""]);
    await expect(
      pdfPages(new TextEncoder().encode("%PDF-1.7 broken")),
    ).rejects.toThrow();
  });
});

describe("pdfPages' limits", () => {
  const long = textPdf(
    Array.from({ length: 30 }, () =>
      Array.from({ length: 40 }, () => "Line of typed invoice text here"),
    ),
  );

  it("stops reading pages once their text passes the characters asked for", async () => {
    expect(await pdfPages(long)).toHaveLength(30);
    const read = await pdfPages(long, MAX_TEXT_CHARACTERS);
    expect(read.length).toBeLessThan(30);
    expect(read.join("").length).toBeGreaterThan(MAX_TEXT_CHARACTERS);
  });

  it(`throws for a PDF over ${MAX_PDF_PAGES} pages before reading its text, and route sends it as the file`, async () => {
    const pages = Array.from(
      { length: MAX_PDF_PAGES + 1 },
      () => INVOICE_LINES,
    );
    const data = textPdf(pages);
    await expect(pdfPages(data)).rejects.toThrow(
      `The PDF has ${MAX_PDF_PAGES + 1} pages.`,
    );
    expect(
      (await route({ kind: "file", data, mediaType: "application/pdf" })).path,
    ).toBe("file");
    expect(await pdfPages(textPdf(pages.slice(1)))).toHaveLength(MAX_PDF_PAGES);
  });
});

describe("scanned", () => {
  it(`is true below an average of ${SCANNED_BELOW} letters and digits a page, false at it`, () => {
    expect(scanned([page(49)])).toBe(true);
    expect(scanned([page(50)])).toBe(false);
    expect(scanned([page(48), page(50)])).toBe(true);
    expect(scanned([page(50), page(50)])).toBe(false);
    // Spaces and punctuation don't count; letters and digits of any script do.
    expect(scanned([" .,;-".repeat(100)])).toBe(true);
    expect(scanned(["é".repeat(25) + "٣".repeat(25)])).toBe(false);
  });

  it("takes a document with no pages for a scan, and averages its pages", () => {
    expect(scanned([])).toBe(true);
    // A typed cover over a scanned page averages 50: the whole file goes as text (D26).
    expect(scanned([page(100), ""])).toBe(false);
  });
});

describe("route", () => {
  it("sends a typed PDF as its pages' text, each under Page N", async () => {
    const routed = await route({
      kind: "file",
      data: textPdf([INVOICE_LINES, ["Remit to Acme Supplies Co."]]),
      mediaType: "application/pdf",
    });

    expect(routed.path).toBe("text");
    expect(routed.parts).toHaveLength(1);
    const [part] = routed.parts;
    expect(part).toMatchObject({ type: "text" });
    const text = part!.type === "text" ? part!.text : "";
    expect(text).toMatch(/^Page 1\nINVOICE INV-4471/);
    expect(text).toContain("\n\nPage 2\nRemit to Acme Supplies Co.");
  });

  it("sends a scan, a broken PDF, an image and a PDF whose text passes 20,000 characters as the file, byte for byte", async () => {
    const long = textPdf(
      Array.from({ length: 30 }, () =>
        Array.from({ length: 40 }, () => "Line of typed invoice text here"),
      ),
    );
    const files = [
      { data: scanPdf(1), mediaType: "application/pdf" as const },
      {
        data: new TextEncoder().encode("%PDF-1.7 broken"),
        mediaType: "application/pdf" as const,
      },
      {
        data: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        mediaType: "image/png" as const,
      },
      { data: long, mediaType: "application/pdf" as const },
    ];
    // The long one has text enough to pass the cut: it would lose pages as text.
    expect((await pdfPages(long)).join("").length).toBeGreaterThan(
      MAX_TEXT_CHARACTERS,
    );
    for (const file of files) {
      const original = file.data.slice();
      const routed = await route({ kind: "file", ...file });
      expect(routed).toEqual({
        path: "file",
        parts: [{ type: "file", data: original, mediaType: file.mediaType }],
      });
      expect(file.data).toEqual(original);
    }
  });

  it("sends a typed PDF as the file when told to, whatever its text", async () => {
    const data = textPdf([INVOICE_LINES]);
    expect(
      await route(
        { kind: "file", data, mediaType: "application/pdf" },
        { file: true },
      ),
    ).toEqual({
      path: "file",
      parts: [{ type: "file", data, mediaType: "application/pdf" }],
    });
  });

  it("reads text and a Word document as text, as content() does", async () => {
    expect(await route({ kind: "text", text: "Pay Acme" })).toEqual({
      path: "text",
      parts: [{ type: "text", text: "Pay Acme" }],
    });
    expect(
      await route({ kind: "file", data: docx(["Pay Acme"]), mediaType: DOCX }),
    ).toEqual({ path: "text", parts: [{ type: "text", text: "Pay Acme" }] });
  });
});
