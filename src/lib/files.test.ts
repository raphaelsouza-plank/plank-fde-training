import { deflateRawSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { content, ExtractError, MAX_TEXT_CHARACTERS } from "@/lib/extract";
import {
  ACCEPTED_LIST,
  acceptFile,
  DOCX,
  formatOf,
  MAX_FILE_BYTES,
  MAX_ELEMENTS,
  MAX_UNPACKED_BYTES,
  OfficeFileError,
  officeText,
  readUpload,
  XLSX,
} from "@/lib/files";
import { docx, xlsx, zip } from "@/lib/fixtures/zip";

const bytes = (...values: number[]) => new Uint8Array(values);
const text = (s: string) => new TextEncoder().encode(s);

const PDF = text("%PDF-1.7\n1 0 obj");
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13);
const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 16);
const WEBP = new Uint8Array([...text("RIFF"), 0, 0, 0, 0, ...text("WEBPVP8 ")]);
const PPTX = zip([
  { name: "[Content_Types].xml", data: "<Types/>" },
  { name: "ppt/presentation.xml", data: "<p:presentation/>" },
]);

describe("formatOf", () => {
  it("reads a PDF, a PNG, a JPEG and a WebP by their signatures", () => {
    expect(formatOf(PDF)).toBe("application/pdf");
    expect(formatOf(PNG)).toBe("image/png");
    expect(formatOf(JPEG)).toBe("image/jpeg");
    expect(formatOf(WEBP)).toBe("image/webp");
  });

  it("names a zip by its parts: a Word document, a workbook, a presentation, a plain zip", () => {
    expect(formatOf(docx(["Hello"]))).toBe(DOCX);
    expect(formatOf(xlsx([[["a"]]]))).toBe(XLSX);
    expect(formatOf(PPTX)).toBe(
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    );
    expect(formatOf(zip([{ name: "notes.txt", data: "hi" }]))).toBe(
      "application/zip",
    );
  });

  it("reads only the names of the parts, never unpacking one", () => {
    // The text part's packed bytes are garbage: unpacking it would fail.
    const garbled = zip([
      {
        name: "word/document.xml",
        data: "<w:document/>",
        packed: bytes(0xff, 0xff, 0xff, 0xff),
      },
    ]);
    expect(formatOf(garbled)).toBe(DOCX);
  });

  it("answers null for text, an empty file and a file that starts with PK but isn't a zip", () => {
    expect(formatOf(text("Just some notes"))).toBeNull();
    expect(formatOf(new Uint8Array())).toBeNull();
    expect(formatOf(text("PK\u0003\u0004 not really a zip"))).toBeNull();
    // A real archive, cut short: its central directory is gone.
    const whole = docx(["Hello"]);
    expect(formatOf(whole.subarray(0, whole.length - 30))).toBeNull();
  });

  it("never throws on malformed bytes: a broken end record, a directory past the end, random bytes", () => {
    const whole = docx(["Hello"]);
    const end = whole.length - 22;
    const pointingOutside = whole.slice();
    pointingOutside[end + 16] = 0xff; // the directory's offset, now past the end
    const tooMany = whole.slice();
    tooMany[end + 10] = 0x50; // 80 parts claimed, 2 there
    const badName = zip([{ name: "x", data: "y" }]);
    badName[badName.length - 22 - 1] = 0xff; // a name that isn't UTF-8
    for (const broken of [pointingOutside, tooMany, badName]) {
      expect(() => formatOf(broken)).not.toThrow();
      expect(formatOf(broken)).toBeNull();
    }
    let seed = 7;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) & 0xff;
    for (let i = 0; i < 300; i++) {
      const noise = Uint8Array.from({ length: 4 + (i % 90) }, random);
      noise.set([0x50, 0x4b, 0x03, 0x04]);
      if (i % 3 === 0) noise.set([0x50, 0x4b, 0x05, 0x06], noise.length - 4);
      expect(() => formatOf(noise)).not.toThrow();
    }
  });
});

describe("acceptFile", () => {
  it("accepts a PDF, an image, a Word document and a workbook, by their bytes", () => {
    expect(acceptFile(PDF)).toEqual({ mediaType: "application/pdf" });
    expect(acceptFile(WEBP)).toEqual({ mediaType: "image/webp" });
    expect(acceptFile(docx(["Hi"]))).toEqual({ mediaType: DOCX, text: "Hi" });
    expect(acceptFile(xlsx([[["Hi"]]]))).toEqual({
      mediaType: XLSX,
      text: "Sheet 1\nHi",
    });
  });

  it("refuses anything else with the formats it accepts, naming what it is when it can", () => {
    expect(acceptFile(text("plain text"))).toEqual({
      error: `Upload ${ACCEPTED_LIST}. This one is none of them.`,
    });
    expect(acceptFile(PPTX)).toEqual({
      error: `Upload ${ACCEPTED_LIST}. This one is a PowerPoint presentation.`,
    });
    expect(ACCEPTED_LIST).toBe(
      "a PDF, a PNG, JPEG or WebP image, a Word document (.docx) or an Excel workbook (.xlsx)",
    );
  });

  it("refuses a file over its kind's limit, by one byte", () => {
    const limit = MAX_FILE_BYTES[DOCX];
    expect(limit).toBe(10 * 1024 * 1024);
    const document = docx(["Hi"]);
    const padded = new Uint8Array(limit + 1);
    padded.set(document.subarray(0, document.length - 22));
    padded.set(document.subarray(document.length - 22), limit + 1 - 22);
    // The directory moved with the end record: its offset still points at the start.
    expect(acceptFile(padded)).toEqual({
      error: "A Word document (.docx) can be 10 MB at most.",
    });
    expect(
      acceptFile(new Uint8Array([...PNG, ...new Uint8Array(5 * 1024 * 1024)])),
    ).toEqual({
      error: "A PNG image can be 5 MB at most.",
    });
  });
});

describe("acceptance of a Word document or a workbook", () => {
  it("refuses one whose directory reads but whose text can't be unpacked, or past 4 MB, before any turn", () => {
    const corrupt = zip([
      {
        name: "word/document.xml",
        data: "x",
        packed: bytes(0xff, 0xff, 0xff),
      },
    ]);
    expect(formatOf(corrupt)).toBe(DOCX);
    expect(acceptFile(corrupt)).toEqual({
      error:
        "The file looks like a Word document (.docx) but can't be read: The part word/document.xml can't be unpacked.",
    });
    const bomb = zip([
      {
        name: "xl/workbook.xml",
        data: "<workbook/>",
      },
      {
        name: "xl/worksheets/sheet1.xml",
        data: new Uint8Array(MAX_UNPACKED_BYTES + 1).fill(0x20),
        claimedSize: 10,
      },
    ]);
    expect(acceptFile(bomb)).toEqual({
      error:
        "The file looks like an Excel workbook (.xlsx) but can't be read: The file unpacks to more than 4 MB of text.",
    });
  });
});

describe("readUpload", () => {
  it("refuses a file over 32 MB without reading it, and reads the rest by their bytes", async () => {
    const huge = new File([new Uint8Array(1)], "big.pdf");
    Object.defineProperty(huge, "size", { value: 32 * 1024 * 1024 + 1 });
    huge.arrayBuffer = () => {
      throw new Error("read");
    };
    expect(await readUpload(huge)).toEqual({
      error: "The file is over 32 MB.",
    });
    expect(
      await readUpload(new File([PDF], "scan.png", { type: "image/png" })),
    ).toEqual({
      mediaType: "application/pdf",
      source: { kind: "file", data: PDF, mediaType: "application/pdf" },
    });
    // A Word document comes as the text acceptance already unpacked.
    expect(await readUpload(new File([docx(["Hello"])], "a.pdf"))).toEqual({
      mediaType: DOCX,
      source: { kind: "text", text: "Hello" },
    });
  });
});

describe("officeText", () => {
  it("reads a Word document's paragraphs, one per line, with tabs, breaks and entities", () => {
    const document = zip([
      {
        name: "word/document.xml",
        data:
          "<w:document><w:body>" +
          '<w:p><w:r><w:t xml:space="preserve">Invoice </w:t></w:r><w:r><w:t>INV-4471</w:t></w:r></w:p>' +
          "<w:p><w:r><w:t>Total</w:t><w:tab/><w:t>$1,551.35</w:t></w:r></w:p>" +
          "<w:p/>" +
          "<w:p><w:r><w:t>Acme &amp; Sons &#8211; Net 30</w:t><w:br/><w:t>Paid &#99999999;</w:t></w:r></w:p>" +
          "</w:body></w:document>",
      },
    ]);
    expect(officeText(document, DOCX)).toBe(
      "Invoice INV-4471\nTotal\t$1,551.35\n\nAcme & Sons – Net 30\nPaid &#99999999;",
    );
  });

  it("reads a workbook's cells sheet by sheet, one row per line, in the sheets' order", () => {
    const workbook = xlsx([
      [
        ["Vendor", "Total"],
        ["Acme Supplies Co.", "1551.35"],
      ],
      [["Notes"]],
    ]);
    expect(officeText(workbook, XLSX)).toBe(
      "Sheet 1\nVendor\tTotal\nAcme Supplies Co.\t1551.35\n\nSheet 2\nNotes",
    );
    // sheet10 comes after sheet2, not between sheet1 and sheet2.
    const many = zip([
      { name: "xl/workbook.xml", data: "<workbook/>" },
      {
        name: "xl/worksheets/sheet10.xml",
        data: '<sheetData><row><c t="inlineStr"><is><t>ten</t></is></c></row></sheetData>',
      },
      {
        name: "xl/worksheets/sheet2.xml",
        data: "<sheetData><row><c><v>2</v></c></row></sheetData>",
      },
    ]);
    expect(officeText(many, XLSX)).toBe("Sheet 2\n2\n\nSheet 10\nten");
  });

  it("keeps an empty styled cell's column: it never swallows the cell after it", () => {
    const workbook = zip([
      { name: "xl/workbook.xml", data: "<workbook/>" },
      { name: "xl/sharedStrings.xml", data: "<sst><si><t>Acme</t></si></sst>" },
      {
        name: "xl/worksheets/sheet1.xml",
        data: '<sheetData><row r="1"><c r="A1" s="1"/><c r="B1" t="s"><v>0</v></c><cols/><c r="C1"><v>7</v></c></row></sheetData>',
      },
    ]);
    expect(officeText(workbook, XLSX)).toBe("Sheet 1\n\tAcme\t7");
  });

  it("refuses a tag that is never closed at once, in time linear in the part's size", () => {
    const unclosed = (tag: string) =>
      new TextEncoder().encode(`<${tag}>`.repeat(600_000));
    const started = Date.now();
    expect(() =>
      officeText(
        zip([{ name: "word/document.xml", data: unclosed("w:p") }]),
        DOCX,
      ),
    ).toThrow(new OfficeFileError("A <w:p> is never closed."));
    expect(() =>
      officeText(
        zip([
          { name: "xl/workbook.xml", data: "<workbook/>" },
          { name: "xl/worksheets/sheet1.xml", data: unclosed("row") },
        ]),
        XLSX,
      ),
    ).toThrow("A <row> is never closed.");
    // The regexes this replaced took minutes on 600,000 openers.
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("unpacks only the text parts: a broken picture beside them is never read", () => {
    const document = docx(
      ["Hello"],
      [
        {
          name: "word/media/image1.png",
          data: "x",
          packed: bytes(0xff, 0xff, 0xff),
        },
      ],
    );
    expect(officeText(document, DOCX)).toBe("Hello");
  });

  it("refuses a part that unpacks past 4 MB, whatever size the archive claims", () => {
    const huge = new Uint8Array(MAX_UNPACKED_BYTES + 1).fill(0x20);
    const lying = zip([
      { name: "word/document.xml", data: huge, claimedSize: 100 },
    ]);
    expect(() => officeText(lying, DOCX)).toThrow(
      new OfficeFileError("The file unpacks to more than 4 MB of text."),
    );
    const honest = zip([
      {
        name: "word/document.xml",
        data: "x",
        packed: deflateRawSync(text("x")),
        claimedSize: MAX_UNPACKED_BYTES + 1,
      },
    ]);
    expect(() => officeText(honest, DOCX)).toThrow(/more than 4 MB/);
  });

  it("refuses a file whose text parts claim more than 4 MB together, before unpacking one", () => {
    const half = MAX_UNPACKED_BYTES / 2 + 1;
    const workbook = zip([
      { name: "xl/workbook.xml", data: "<workbook/>" },
      ...[1, 2].map((n) => ({
        name: `xl/worksheets/sheet${n}.xml`,
        data: "x",
        // Unpacking either would fail otherwise: the refusal comes first.
        packed: bytes(0xff, 0xff, 0xff),
        claimedSize: half,
      })),
    ]);
    expect(() => officeText(workbook, XLSX)).toThrow(
      new OfficeFileError("The file unpacks to more than 4 MB of text."),
    );
  });

  it("holds a stored part to the 4 MB left, whatever size it claims", () => {
    const workbook = zip([
      { name: "xl/workbook.xml", data: "<workbook/>" },
      {
        name: "xl/sharedStrings.xml",
        data: new Uint8Array(MAX_UNPACKED_BYTES - 5).fill(0x20),
        claimedSize: 1,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        data: "<row></row>",
        method: 0,
        claimedSize: 1,
      },
    ]);
    expect(() => officeText(workbook, XLSX)).toThrow(/more than 4 MB/);
  });

  it(`stops reading after ${MAX_ELEMENTS.toLocaleString("en")} elements, past the text the model is given`, () => {
    // Each paragraph is two elements, <w:p> and <w:t>.
    const document = docx(Array<string>(MAX_ELEMENTS).fill("x"));
    const read = officeText(document, DOCX);
    expect(read.split("\n")).toHaveLength(MAX_ELEMENTS / 2);
    expect(read.length).toBeGreaterThan(MAX_TEXT_CHARACTERS);
    const empty = text(`<w:p>${"<w:t/>".repeat(600_000)}</w:p>`);
    const started = Date.now();
    expect(
      officeText(zip([{ name: "word/document.xml", data: empty }]), DOCX),
    ).toBe("");
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("reads a workbook's shared strings only as far as a cell asks", () => {
    const workbook = zip([
      { name: "xl/workbook.xml", data: "<workbook/>" },
      // The second string is never closed, and no cell names it.
      { name: "xl/sharedStrings.xml", data: "<sst><si><t>Acme</t></si><si>" },
      {
        name: "xl/worksheets/sheet1.xml",
        data: '<row><c t="s"><v>0</v></c><c t="s"><v>x</v></c></row>',
      },
    ]);
    expect(officeText(workbook, XLSX)).toBe("Sheet 1\nAcme\t");
  });

  it("throws OfficeFileError for a part it can't unpack, or a document with no text part", () => {
    const unknownMethod = zip([
      { name: "word/document.xml", data: "x", method: 12 },
    ]);
    expect(() => officeText(unknownMethod, DOCX)).toThrow(OfficeFileError);
    const corrupt = zip([
      { name: "word/document.xml", data: "x", packed: bytes(0xff, 0xff, 0xff) },
    ]);
    expect(() => officeText(corrupt, DOCX)).toThrow(OfficeFileError);
    expect(() => officeText(zip([{ name: "a", data: "b" }]), DOCX)).toThrow(
      "The Word document has no text part.",
    );
    expect(() =>
      officeText(zip([{ name: "xl/workbook.xml", data: "" }]), XLSX),
    ).toThrow("The workbook has no sheets.");
  });
});

describe("content, for a Word document or a workbook", () => {
  it("gives the model its text, cut at 20,000 characters as pasted text is", async () => {
    const long = "word ".repeat(5_000);
    const parts = await content({
      kind: "file",
      data: docx([long]),
      mediaType: DOCX,
    });
    expect(parts).toEqual([
      {
        type: "text",
        text: `${long.trim().slice(0, MAX_TEXT_CHARACTERS)}\n[Cut at ${MAX_TEXT_CHARACTERS} characters.]`,
      },
    ]);
  });

  it("turns a file it can't read into an ExtractError", async () => {
    const corrupt = zip([
      { name: "word/document.xml", data: "x", packed: bytes(0xff, 0xff, 0xff) },
    ]);
    await expect(
      content({ kind: "file", data: corrupt, mediaType: DOCX }),
    ).rejects.toThrow(ExtractError);
  });
});
