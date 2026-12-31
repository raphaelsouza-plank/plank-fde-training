import { deflateRawSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { content, ExtractError, MAX_TEXT_CHARACTERS } from "@/lib/extract";
import {
  ACCEPTED_LIST,
  acceptFile,
  DOCX,
  docxText,
  formatOf,
  MAX_FILE_BYTES,
  MAX_UNPACKED_BYTES,
  OfficeFileError,
  officeText,
  readUpload,
  XLSX,
} from "@/lib/files";
import { docx, docxFrom, xlsx, zip } from "@/lib/office-build";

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

/** A Word document whose body is `xml`, as Word writes it. */
const wordBody = (xml: string) =>
  zip([
    {
      name: "word/document.xml",
      data: `<w:document><w:body>${xml}</w:body></w:document>`,
    },
  ]);

describe("docxText", () => {
  it("writes paragraphs as lines, table cells split by a bar, and each change in its place", () => {
    const run = (text: string) =>
      `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
    const document = wordBody(
      `<w:p>${run("Payment is due within ")}` +
        '<w:del w:id="1" w:author="A"><w:r><w:delText>3</w:delText></w:r><w:r><w:delText>0</w:delText></w:r></w:del>' +
        '<w:ins w:id="2" w:author="A"><w:r><w:t>6</w:t></w:r><w:r><w:t>0</w:t></w:r></w:ins>' +
        `${run(" days.")}</w:p>` +
        "<w:tbl><w:tr><w:tc><w:p>" +
        run("Supplier") +
        "</w:p></w:tc><w:tc><w:p>" +
        run("Acme Supplies Co.") +
        "</w:p><w:p>" +
        run("Springfield") +
        "</w:p></w:tc></w:tr></w:tbl>" +
        `<w:p>${run("Signed.")}</w:p>`,
    );
    expect(docxText(document)).toBe(
      "Payment is due within [-30-][+60+] days.\nSupplier | Acme Supplies Co. Springfield\nSigned.",
    );
  });

  it("reads back every paragraph docxFrom builds, changes and tables included", () => {
    const paragraphs = [
      "This Agreement is governed by the laws of [-Delaware-][+California+].",
      "[+Renewal: +]either party may renew for [-one-][+two+] years[- only-].",
      "Fees & charges < 5% > list | [-Net 30-][+Net 60+]",
      "Supplier | Acme Supplies Co.",
      "",
      "Tom said: [+“yes” & ‘no’+]",
      "Two changes side by side: [+a+][+b+] and [-x-][-y-].",
    ];
    const document = docxFrom(paragraphs, "A. Reviewer");
    expect(formatOf(document)).toBe(DOCX);
    expect(docxText(document).split("\n")).toEqual(paragraphs);
  });

  it("refuses a CDATA section or a comment, which would hide tags as text or text as tags", () => {
    for (const markup of [
      "<w:t><![CDATA[<w:del><w:t>hidden</w:t></w:del>]]></w:t>",
      "<w:t>kept</w:t><!-- <w:t>hidden</w:t> -->",
    ]) {
      expect(() =>
        docxText(wordBody(`<w:p><w:r>${markup}</w:r></w:p>`)),
      ).toThrow("The Word document holds markup Word doesn't write.");
    }
  });

  it("refuses text that already holds a change mark, split across runs or not, but keeps other brackets", () => {
    for (const body of [
      "<w:r><w:t>price [+99+] and [-5-]</w:t></w:r>",
      "<w:r><w:t>price [</w:t></w:r><w:r><w:t>+99</w:t></w:r>",
      '<w:r><w:t>Net </w:t></w:r><w:ins w:id="1"><w:r><w:t>6+]0</w:t></w:r></w:ins>',
    ]) {
      expect(() => docxText(wordBody(`<w:p>${body}</w:p>`))).toThrow(
        "The Word document's text already holds a change mark",
      );
    }
    expect(
      docxText(
        wordBody(
          "<w:p><w:r><w:t>Fees [5%] + (net) - tax [a-b]</w:t></w:r></w:p>",
        ),
      ),
    ).toBe("Fees [5%] + (net) - tax [a-b]");
  });

  it("reads a > inside an attribute value as part of the value, so no change is hidden and no text invented", () => {
    expect(
      docxText(
        wordBody(
          '<w:p><w:r><w:t>a </w:t></w:r><w:ins w:author="x/>"><w:r><w:t>new</w:t></w:r></w:ins>' +
            "<w:del w:author='y/>'><w:r><w:delText>old</w:delText></w:r></w:del>" +
            '<w:r><w:t w:a=">invented">real</w:t></w:r></w:p>',
        ),
      ),
    ).toBe("a [+new+][-old-]real");
  });

  it("builds no empty change, which would read back as nothing", () => {
    expect(() => docxFrom(["Law: [++]"], "A. Reviewer")).toThrow(
      "An empty change, [++], is not a change.",
    );
    expect(() => docxFrom(["Law: [--]"], "A. Reviewer")).toThrow(
      "An empty change, [--], is not a change.",
    );
  });

  it("reads an insertion later deleted as a deletion, and moves as changes", () => {
    const document = wordBody(
      "<w:p><w:r><w:t>Term: </w:t></w:r>" +
        '<w:ins w:id="1"><w:del w:id="2"><w:r><w:delText>5</w:delText></w:r></w:del><w:r><w:t>3</w:t></w:r></w:ins>' +
        "<w:r><w:t> years.</w:t></w:r>" +
        '<w:moveFrom w:id="3"><w:r><w:t> Old place.</w:t></w:r></w:moveFrom>' +
        '<w:moveTo w:id="4"><w:r><w:t> New place.</w:t></w:r></w:moveTo></w:p>',
    );
    expect(docxText(document)).toBe(
      "Term: [-5-][+3+] years.[- Old place.-][+ New place.+]",
    );
  });

  it("reads no text from properties: tab stops, a changed paragraph mark, a field's code", () => {
    const document = wordBody(
      '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs><w:rPr><w:ins w:id="1" w:author="A"/></w:rPr></w:pPr>' +
        "<w:r><w:instrText> PAGE </w:instrText></w:r>" +
        "<w:r><w:t>Name</w:t><w:tab/><w:t>Role</w:t></w:r></w:p>",
    );
    expect(docxText(document)).toBe("Name\tRole");
  });

  it("reads the body only: a footnote's text is not in it", () => {
    const document = docx(
      ["Governed by the laws of California."],
      [
        {
          name: "word/footnotes.xml",
          data: "<w:footnotes><w:footnote><w:p><w:r><w:t>Except Delaware.</w:t></w:r></w:p></w:footnote></w:footnotes>",
        },
      ],
    );
    expect(docxText(document)).toBe("Governed by the laws of California.");
  });

  it("refuses a change that is never closed, never reading the rest as changed or not", () => {
    expect(() =>
      docxText(wordBody('<w:p><w:ins w:id="1"><w:r><w:t>60</w:t></w:r></w:p>')),
    ).toThrow(new OfficeFileError("A <w:ins> is never closed."));
    expect(() => docxText(wordBody("<w:p><w:r><w:t>60"))).toThrow(
      OfficeFileError,
    );
  });
});
