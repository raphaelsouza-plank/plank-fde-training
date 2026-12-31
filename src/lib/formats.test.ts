import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";

import { MockLanguageModelV4 } from "ai/test";
import { beforeAll, describe, expect, it } from "vitest";

import { route } from "./extract";
import { readSheet } from "./sheets";
import { DOCX } from "./files";
import { scanPdf, textPdf } from "./fixtures/pdf";
import { say, scripted } from "./fixtures/sql-model";
import {
  answerRight,
  askAll,
  build,
  disagreements,
  exportOrders,
  exportWorkbook,
  figures,
  filesOf,
  metered,
  fileSource,
  QUESTIONS,
  read,
  save,
  states,
  table,
  type Built,
  type Printer,
  type Read,
} from "./formats";

/** A model that answers every call with `text`, and reports the tokens it used. */
function replying(text: string, id = "claude-haiku-5-5") {
  return new MockLanguageModelV4({
    modelId: id,
    doGenerate: async () => ({
      content: [{ type: "text", text }],
      finishReason: { unified: "stop", raw: undefined },
      usage: {
        inputTokens: {
          total: 1_000,
          noCache: 1_000,
          cacheRead: undefined,
          cacheWrite: undefined,
        },
        outputTokens: { total: 200, text: 200, reasoning: undefined },
      },
      warnings: [],
    }),
  });
}

/** The extraction's reply: `data` and a confidence for each of its fields. */
const record = (data: Record<string, unknown>) =>
  JSON.stringify({
    data,
    confidence: Object.keys(data).map((field) => ({ field, score: 0.9 })),
  });

const INVOICE = {
  vendor: "Harbor Light Printing",
  vendorEmail: null,
  vendorPhone: null,
  number: "INV-1045",
  issueDate: "2026-11-03",
  dueDate: "2026-12-03",
  currency: "USD",
  lines: [],
  subtotal: 2400,
  tax: 192,
  total: 2592,
  terms: "Net 30",
};

/** A typed invoice page with enough text to read as text (50 letters a page or more). */
const TYPED = [
  "Harbor Light Printing, 48 Pier Street, Baltimore",
  "Invoice INV-1045, issued November 3, 2026, due December 3, 2026",
  "Total due (USD) $2,592.00",
];

/** Stands in for Chrome: a typed PDF and a scan of one page. */
const printer: Printer = async (html) => ({
  pdf: textPdf([[`Invoice printed from ${html.length} characters of HTML`]]),
  scan: scanPdf(1),
});

describe("figures and states", () => {
  it("states a figure to the precision it is written in", () => {
    expect(states("about $2.2 million", 2_199_846)).toBe(true);
    expect(states("2,785 orders", 2_784)).toBe(false);
    expect(states("2,784 orders", 2_784)).toBe(true);
    expect(states("6.52 units", 6.52)).toBe(true);
    expect(states("6.5 units", 6.52)).toBe(true);
    expect(states("6.53 units", 6.52)).toBe(false);
    expect(states("$8,413,693.88", 8_413_693.88)).toBe(true);
    expect(states("$8.4M", 8_413_693.88)).toBe(true);
    expect(states("958 orders", 959)).toBe(false);
  });

  it("reads no figure inside a word or an order number", () => {
    expect(figures("in Q2, order SO-00012")).toEqual([]);
    expect(figures("$1,234.5 and 3 thousand")).toEqual([
      { value: 1234.5, step: 0.1 },
      { value: 3000, step: 1000 },
    ]);
  });

  it("is right only when it names what the code found and states its figure", () => {
    const truth = { name: "South", figure: 8_413_693.88 };
    expect(answerRight("South led with $8.41 million.", truth)).toBe(true);
    expect(answerRight("North led with $8.41 million.", truth)).toBe(false);
    expect(answerRight("Southeast led with $8.41 million.", truth)).toBe(false);
    expect(answerRight("South led with $8.5 million.", truth)).toBe(false);
    expect(answerRight(null, { figure: 1 })).toBe(false);
  });
});

describe("the export", () => {
  it("is the same 50,000 rows on every run, with orders on every day of each month", () => {
    const orders = exportOrders();
    expect(orders).toHaveLength(50_000);
    expect(exportOrders(500)).toEqual(orders.slice(0, 500));
    expect(orders[0]).toMatchObject({ order: "SO-00001" });

    const days = new Set(orders.map((o) => o.date.toISOString().slice(0, 10)));
    expect(days.size).toBe(365);
    for (const day of [
      "2026-01-29",
      "2026-01-30",
      "2026-01-31",
      "2026-03-31",
      "2026-12-31",
    ]) {
      expect(days.has(day), day).toBe(true);
    }
    for (const month of Array.from({ length: 12 }, (_, m) => m)) {
      const last = new Date(Date.UTC(2026, month + 1, 0)).getUTCDate();
      expect(
        days.has(`2026-${String(month + 1).padStart(2, "0")}-${last}`),
      ).toBe(true);
    }
  });

  it("answers its 5 questions from the code, and scores a model's answers against them", async () => {
    const orders = exportOrders(400);
    const truths = QUESTIONS.map((q) => q.truth(orders));
    const replies = truths.map((truth, i) =>
      // The fourth answer is one off: written exactly, so it doesn't state the figure.
      i === 3
        ? `${truth.figure + 1} orders.`
        : `${truth.name ?? "It"} is ${truth.figure.toLocaleString("en-US")}.`,
    );
    const { model } = scripted(replies.map((reply) => [say(reply)]));

    const answered = await askAll(
      await readSheet(await exportWorkbook(orders)),
      truths,
      model,
    );

    expect(answered.map((a) => a.right)).toEqual([
      true,
      true,
      true,
      false,
      true,
    ]);
    expect(answered[2]!.truth.name).toMatch(/^(North|South|East|West)$/);
  });
});

describe("read", () => {
  it("scores each field of a document read on its path, as the extraction eval does", async () => {
    const document = {
      file: "invoice-1",
      kind: "invoice" as const,
      fields: {
        vendor: "Harbor Light Printing",
        number: "INV-1045",
        total: 2592,
      },
    };
    const result = await read(
      document,
      fileSource(textPdf([TYPED]), "application/pdf"),
      "pdf as text",
      replying(record({ ...INVOICE, number: "INV-1046" })),
    );

    expect(result.fields.map((f) => [f.field, f.right])).toEqual([
      ["vendor", true],
      ["number", false],
      ["total", true],
    ]);
  });

  it("refuses a document that reached the model by another path than its own", async () => {
    await expect(
      read(
        { file: "scan", kind: "invoice", fields: {} },
        fileSource(scanPdf(1), "application/pdf"),
        "pdf as text",
        replying(record(INVOICE)),
      ),
    ).rejects.toThrow(
      'went to the model as its file, not as the text its path "pdf as text" needs',
    );
  });

  it("lists the fields where the text and the file disagree, with what each gave", () => {
    const fieldsOf = (number: string, total: number): Read => ({
      file: "invoice-1",
      path: "pdf as text",
      fields: [
        {
          field: "number",
          expected: "INV-1045",
          actual: number,
          right: number === "INV-1045",
        },
        {
          field: "total",
          expected: 2592,
          actual: total,
          right: total === 2592,
        },
      ],
    });

    expect(
      disagreements([fieldsOf("INV-1045", 2592)], [fieldsOf("INV 1045", 2952)]),
    ).toEqual([
      {
        file: "invoice-1",
        field: "total",
        expected: 2592,
        text: 2592,
        asFile: 2952,
      },
    ]);
  });
});

describe("metered", () => {
  it("adds up each call's tokens and dollars at the model's price", async () => {
    const { model, bill } = metered(replying(record(INVOICE)));
    await read(
      { file: "invoice-1", kind: "invoice", fields: { total: 2592 } },
      fileSource(textPdf([TYPED]), "application/pdf"),
      "pdf as text",
      model,
    );

    // Haiku: 0.1 dollars a million input tokens, 0.5 a million output.
    expect(bill).toEqual({
      calls: 1,
      inputTokens: 1_000,
      outputTokens: 200,
      dollars: expect.closeTo(1_000 * 0.1e-6 + 200 * 0.5e-6, 12),
    });
  });
});

describe("build and save", () => {
  let built: Built;
  beforeAll(async () => {
    // A small export: these tests check the files, not the 50,000 rows.
    built = await build(printer, 400);
  });

  it("writes every file the measurement built, and nothing else, into the folder", async () => {
    const dir = await mkdtemp(join(tmpdir(), "formats-"));

    const names = await save(join(dir, "built"), built);

    expect(names).toHaveLength(31);
    expect((await readdir(dir)).sort()).toEqual(["built"]);
    expect((await readdir(join(dir, "built"))).sort()).toEqual(
      [...names].sort(),
    );
    expect(names).toContain("invoice-10-scan.pdf");
    expect(names).toContain("contract-10.docx");
    expect(names).toContain("export.xlsx");
    const saved = await readFile(join(dir, "built", "contract-1.docx"));
    // Declared as Word declares a document, so Word and LibreOffice open it too: the
    // archive's first part, [Content_Types].xml, read from its local header.
    const name = saved.readUInt16LE(26);
    const start = 30 + name + saved.readUInt16LE(28);
    expect(saved.subarray(30, 30 + name).toString()).toBe(
      "[Content_Types].xml",
    );
    expect(
      inflateRawSync(
        saved.subarray(start, start + saved.readUInt32LE(18)),
      ).toString(),
    ).toContain('<Override PartName="/word/document.xml"');
    expect(new Uint8Array(saved)).toEqual(
      filesOf(built).find((f) => f.name === "contract-1.docx")!.data,
    );
  });

  it("builds the 10 invoices and the 10 contracts, each contract read as its text with its changes marked", async () => {
    expect(built.invoices).toHaveLength(10);
    expect(built.contracts).toHaveLength(10);
    const contract = await route(fileSource(built.contracts[0]!.docx, DOCX));
    expect(contract.path).toBe("text");
    expect(contract.parts[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("[-March 1, 2026-][+April 1, 2026+]"),
    });
    expect(
      (
        await route({
          kind: "file",
          data: built.invoices[0]!.scan,
          mediaType: "application/pdf",
        })
      ).path,
    ).toBe("file");
    expect(DOCX).toContain("wordprocessingml");
  });
});

describe("table", () => {
  it("shows each path's score, tokens, dollars and dollars each", () => {
    const text = table([
      {
        set: "Invoices",
        path: "pdf as text",
        model: "claude-haiku-5-5",
        right: 48,
        of: 50,
        bill: {
          calls: 10,
          inputTokens: 16_000,
          outputTokens: 10_000,
          dollars: 0.0066,
        },
        count: 10,
      },
    ]);
    expect(text).toContain(
      "| Invoices | pdf as text | claude-haiku-5-5 | 48 of 50 | 16,000 | 10,000 | 0.0066 | 0.0007 a document |",
    );
  });
});

describe("pnpm formats", () => {
  it("runs on the in-memory database, so a measurement writes nothing to the app's", async () => {
    const scripts = JSON.parse(await readFile("package.json", "utf8")).scripts;
    expect(scripts.formats).toMatch(
      /^DATABASE_URL=memory:\/\/ node .* cli\/formats\.ts$/,
    );
  });
});
