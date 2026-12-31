import { getDocumentProxy } from "unpdf";
import { describe, expect, it, vi } from "vitest";

import { MAX_TEXT_CHARACTERS, route } from "@/lib/extract";
import { DOCX } from "@/lib/files";
import { docx } from "@/lib/office-build";
import { bombPdf, scanPdf, textPdf } from "@/lib/fixtures/pdf";
import {
  MAX_PDF_PAGES,
  MAX_PDF_UNPACKED_BYTES,
  pdfPages,
  SCANNED_BELOW,
  scanned,
} from "@/lib/pdf";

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

describe("pdfPages' unpacking", () => {
  it("reads a PDF whose contents are packed with FlateDecode, as most are", async () => {
    const [page] = await pdfPages(textPdf([INVOICE_LINES], ["FlateDecode"]));
    expect(page).toContain("INVOICE INV-4471");
  });

  it("throws, before pdf.js reads it, for a PDF whose streams unpack past 32 MB, and route sends it whole", async () => {
    const bomb = bombPdf(MAX_PDF_UNPACKED_BYTES + 1);
    // A few kilobytes that would unpack to over 32 MB.
    expect(bomb.byteLength).toBeLessThan(100_000);
    const started = Date.now();
    await expect(pdfPages(bomb)).rejects.toThrow(
      "The PDF unpacks to more than 32 MB.",
    );
    expect(
      await route({ kind: "file", data: bomb, mediaType: "application/pdf" }),
    ).toMatchObject({ path: "file" });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(await pdfPages(bombPdf(1024))).toEqual([""]);
  });

  it("finds a bomb however its dictionary is written: escaped, abbreviated, or behind a fake stream", async () => {
    const bomb = latin1(bombPdf(MAX_PDF_UNPACKED_BYTES + 1));
    const hidden = [
      bomb.replace("/FlateDecode", "/Flat#65Decode"),
      bomb.replace("/FlateDecode", "/Fl"),
      bomb.replace("/Filter [/FlateDecode]", "/Filter 9 0 R"),
      // A fake stream keyword in a string before the real one.
      bomb.replace("1 0 obj\n<<", "1 0 obj\n<< /Note (x >> stream\n) "),
    ];
    for (const file of hidden) {
      await expect(pdfPages(bytesOf(file))).rejects.toThrow(
        "The PDF unpacks to more than 32 MB.",
      );
    }
    await expect(
      pdfPages(
        bombPdf(MAX_PDF_UNPACKED_BYTES / 2, ["FlateDecode", "FlateDecode"]),
      ),
    ).resolves.toEqual([""]);
    await expect(
      pdfPages(
        bombPdf(MAX_PDF_UNPACKED_BYTES + 1, ["FlateDecode", "FlateDecode"]),
      ),
    ).rejects.toThrow("The PDF unpacks to more than 32 MB.");
  });

  it("throws for a PDF naming a filter that wraps or unpacks past the check, however written", async () => {
    const wrapped = textPdf([INVOICE_LINES], ["ASCIIHexDecode", "FlateDecode"]);
    await expect(pdfPages(wrapped)).rejects.toThrow(
      "The PDF uses the ASCIIHexDecode filter.",
    );
    for (const [written, name] of [
      ["/ASCIIHex#44ecode", "ASCIIHexDecode"],
      ["/AHx", "AHx"],
    ]) {
      await expect(
        pdfPages(bytesOf(latin1(wrapped).replace("/ASCIIHexDecode", written!))),
      ).rejects.toThrow(`The PDF uses the ${name} filter.`);
    }
    expect(
      await route({
        kind: "file",
        data: wrapped,
        mediaType: "application/pdf",
      }),
    ).toMatchObject({ path: "file" });
  });

  it("throws for an encrypted PDF, whose streams it can't measure, however written", async () => {
    // pdf.js opens a PDF encrypted with no password and unpacks what it decrypts.
    const typed = latin1(textPdf([INVOICE_LINES]));
    for (const key of ["/Encrypt", "/Encr#79pt"]) {
      const encrypted = bytesOf(
        typed.replace("trailer\n<<", `trailer\n<< ${key} 99 0 R`),
      );
      await expect(pdfPages(encrypted)).rejects.toThrow(
        "The PDF is encrypted.",
      );
      expect(
        await route({
          kind: "file",
          data: encrypted,
          mediaType: "application/pdf",
        }),
      ).toMatchObject({
        path: "file",
        parts: [{ type: "file", data: encrypted }],
      });
    }
  });
});

const latin1 = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");
const bytesOf = (text: string) => new Uint8Array(Buffer.from(text, "latin1"));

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
