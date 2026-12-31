import "server-only";

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { wrapLanguageModel, type LanguageModel } from "ai";
import ExcelJS from "exceljs";
import { z } from "zod";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for `pnpm formats`.
import { documentSchemas } from "./document-model.ts";
import {
  EVAL_DIR,
  loadExpected,
  score,
  same,
  type FieldResult,
} from "./extract-eval.ts";
import { content, extract, ExtractError, type Source } from "./extract.ts";
import { DOCX } from "./files.ts";
import { docxFrom } from "./office-build.ts";
import { costOf } from "./providers.ts";
import { ask } from "./sheet-questions.ts";
import type { Sheet } from "./sheets.ts";
import { runAs } from "./tool.ts";
import { callUsage, type ProviderUsage } from "./tracing.ts";

/**
 * `pnpm formats`: each way a document reaches the model, measured on the same documents,
 * so the path each format takes (docs/documents.md, D27) rests on numbers. Three sets:
 * the extraction eval's invoices, printed as a PDF with a text layer (read as its text,
 * and again as the file) and as a scan (read as the file); the contracts of
 * `content/eval/contracts.json`, built as Word files with their tracked changes; and 5
 * questions about a seeded 50,000-row export, on the small and the large model. A field
 * scores as the extraction eval scores it (`same`); an answer scores right when it names
 * what the code found and states its figure to the precision it is written in.
 */

/** What a run of calls on one path cost: its calls, tokens and dollars. */
export type Bill = {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  dollars: number;
};

const empty = (): Bill => ({
  calls: 0,
  inputTokens: 0,
  outputTokens: 0,
  dollars: 0,
});

/**
 * `model` with a bill that every call it makes adds to, from the provider's own count of
 * tokens and the price table (`costOf`). Each path gets its own bill as it runs; the
 * traces (`spend`) hold dollars but not tokens, and would need a window per path.
 */
export function metered(model: LanguageModel): {
  model: LanguageModel;
  bill: Bill;
} {
  const bill = empty();
  return {
    bill,
    model: wrapLanguageModel({
      model: model as Parameters<typeof wrapLanguageModel>[0]["model"],
      middleware: {
        specificationVersion: "v4",
        wrapGenerate: async ({ doGenerate, model: inner }) => {
          const result = await doGenerate();
          const usage = callUsage(result.usage as ProviderUsage);
          bill.calls += 1;
          bill.inputTokens += usage.inputTokens ?? 0;
          bill.outputTokens += usage.outputTokens ?? 0;
          bill.dollars += costOf(inner.modelId, usage);
          return result;
        },
      },
    }),
  };
}

// --- Documents: invoices and contracts ---------------------------------------------

/** How a document went to the model: what `content` is asked for, and what it must send. */
const PATHS = {
  "pdf as text": { file: false, sends: "text" },
  "pdf as file": { file: true, sends: "file" },
  "scan as file": { file: false, sends: "file" },
  "word as text": { file: false, sends: "text" },
} as const;
export type DocumentPath = keyof typeof PATHS;

export type Read = { file: string; path: DocumentPath; fields: FieldResult[] };

/**
 * One document read on one path: its parts made as the app makes them (`content`, with
 * `file` to force the whole file), extracted with its kind's schema and scored.
 */
export async function read(
  document: {
    file: string;
    kind: "invoice" | "contract";
    fields: Record<string, unknown>;
  },
  source: Source,
  path: DocumentPath,
  model: LanguageModel,
): Promise<Read> {
  const { file, sends } = PATHS[path];
  const parts = await content(source, { file });
  const sent = parts.some((part) => part.type === "file") ? "file" : "text";
  if (sent !== sends) {
    throw new Error(
      `${document.file} went to the model as its ${sent}, not as the ${sends} its path "${path}" needs.`,
    );
  }
  // A document the model couldn't read scores every field wrong; the run goes on.
  const data = await extract(parts, documentSchemas[document.kind], model).then(
    (result) => result.data,
    (error: unknown) => {
      if (error instanceof ExtractError) return {};
      throw error;
    },
  );
  return { file: document.file, path, fields: score(document, data) };
}

/** A field where reading the text and reading the file gave different values. */
export type Disagreement = {
  file: string;
  field: string;
  expected: unknown;
  text: unknown;
  asFile: unknown;
};

/**
 * The fields where the text path and the file path disagree on the same document: each
 * value matched against the other as the eval matches a value against the expected one.
 */
export function disagreements(text: Read[], file: Read[]): Disagreement[] {
  return text.flatMap((asText, i) => {
    const asFile = file[i];
    if (asFile?.file !== asText.file) {
      throw new Error(
        `The text and the file reads are not of the same documents, in the same order.`,
      );
    }
    return asText.fields.flatMap((field, f) => {
      const other = asFile.fields[f]!;
      // Each way round: `same` reads the expected value's words inside the extracted one.
      if (same(field.actual, other.actual) || same(other.actual, field.actual))
        return [];
      return [
        {
          file: asText.file,
          field: field.field,
          expected: field.expected,
          text: field.actual,
          asFile: other.actual,
        },
      ];
    });
  });
}

const ContractCaseSchema = z.strictObject({
  file: z.string().regex(/^[a-z0-9-]+\.docx$/),
  /** Who made the tracked changes. */
  author: z.string().min(1),
  /** The paragraphs, [+inserted+] and [-deleted-] as Word's tracked changes. */
  paragraphs: z.array(z.string().min(1)).min(1),
  fields: z.record(z.string(), z.unknown()),
});
const CONTRACTS_FILE = "content/eval/contracts.json";

/** The contracts to build as Word files, checked: 10 of them, each file once. */
async function loadContracts() {
  const file = CONTRACTS_FILE;
  const cases = z
    .array(ContractCaseSchema)
    .length(10)
    .parse(JSON.parse(await readFile(file, "utf8")));
  const names = cases.map((each) => each.file);
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  if (twice) throw new Error(`${file} names ${twice} twice.`);
  return cases;
}

// --- The export and its questions -------------------------------------------------

const EXPORT_ROWS = 50_000;
const YEAR = 2026;
const DAYS = 365;
const REGIONS = ["North", "South", "East", "West"] as const;
const PRODUCTS = [
  "Pallets",
  "Shrink wrap",
  "Strapping",
  "Corner boards",
  "Labels",
  "Tape",
] as const;
const STATUSES = ["paid", "pending", "refunded"] as const;

export type Order = {
  order: string;
  date: Date;
  region: (typeof REGIONS)[number];
  product: (typeof PRODUCTS)[number];
  quantity: number;
  unitPrice: number;
  status: (typeof STATUSES)[number];
};

/** A small seeded generator (mulberry32): the same numbers on every run, from 0 to 1. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/**
 * The export's orders, the same on every run: one a day in turn through every day of
 * 2026, the 29th to the 31st included (an earlier generator stopped at the 28th, which
 * a model's check of the data caught), each with a seeded region, product, quantity,
 * unit price and status.
 */
export function exportOrders(count = EXPORT_ROWS): Order[] {
  const next = random(145);
  const pick = <T>(items: readonly T[]) =>
    items[Math.floor(next() * items.length)]!;
  return Array.from({ length: count }, (_, i) => {
    const roll = next();
    return {
      order: `SO-${String(i + 1).padStart(5, "0")}`,
      date: new Date(Date.UTC(YEAR, 0, 1 + (i % DAYS))),
      region: pick(REGIONS),
      product: pick(PRODUCTS),
      quantity: 1 + Math.floor(next() * 12),
      unitPrice: Math.round((5 + next() * 245) * 100) / 100,
      status: roll < 0.8 ? "paid" : roll < 0.92 ? "pending" : "refunded",
    };
  });
}

/** The orders as an Excel workbook: a header, then one row an order. */
export async function exportWorkbook(orders: Order[]): Promise<Uint8Array> {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Orders");
  sheet.addRow([
    "Order",
    "Order date",
    "Region",
    "Product",
    "Quantity",
    "Unit price",
    "Status",
  ]);
  for (const order of orders) {
    sheet.addRow([
      order.order,
      order.date,
      order.region,
      order.product,
      order.quantity,
      order.unitPrice,
      order.status,
    ]);
  }
  return new Uint8Array(await book.xlsx.writeBuffer());
}

/** What the code found: a figure, and a name the answer must give when there is one. */
export type Truth = { figure: number; name?: string };

export type Question = { question: string; truth: (orders: Order[]) => Truth };

const revenue = (order: Order) => order.quantity * order.unitPrice;
const cents = (value: number) => Math.round(value * 100) / 100;

/** The 5 questions, each with the answer the code computes from the orders. */
export const QUESTIONS: Question[] = [
  {
    question:
      "What was the total revenue (quantity times unit price) of the paid orders placed in March 2026?",
    truth: (orders) => ({
      figure: cents(
        orders
          .filter((o) => o.status === "paid" && o.date.getUTCMonth() === 2)
          .reduce((sum, o) => sum + revenue(o), 0),
      ),
    }),
  },
  {
    question: "How many orders were placed on the 31st day of a month?",
    truth: (orders) => ({
      figure: orders.filter((o) => o.date.getUTCDate() === 31).length,
    }),
  },
  {
    question:
      "Which region had the most paid revenue (quantity times unit price) in 2026, and how much was it?",
    truth: (orders) => {
      const totals = new Map<string, number>();
      for (const o of orders) {
        if (o.status === "paid")
          totals.set(o.region, (totals.get(o.region) ?? 0) + revenue(o));
      }
      const [name, figure] = [...totals].sort((a, b) => b[1] - a[1])[0]!;
      return { name, figure: cents(figure) };
    },
  },
  {
    question:
      "How many orders were refunded in the second quarter (April through June)?",
    truth: (orders) => ({
      figure: orders.filter(
        (o) =>
          o.status === "refunded" && [3, 4, 5].includes(o.date.getUTCMonth()),
      ).length,
    }),
  },
  {
    question: "What was the average quantity per order, to two decimal places?",
    truth: (orders) => ({
      figure: cents(
        orders.reduce((sum, o) => sum + o.quantity, 0) / orders.length,
      ),
    }),
  },
];

const SCALES: Record<string, number> = {
  thousand: 1e3,
  k: 1e3,
  million: 1e6,
  m: 1e6,
  billion: 1e9,
  bn: 1e9,
  b: 1e9,
};

/**
 * Every figure written in `text`, with how precisely it is written: "$2.2 million" is
 * 2,200,000 to the nearest 100,000, "2,785" is 2,785 to the nearest 1, "48.25" is 48.25
 * to the nearest 0.01. A number inside a word ("Q2", "SO-00012") isn't a figure.
 */
export function figures(text: string): { value: number; step: number }[] {
  const pattern =
    /(?<![\w.-])-?\$?\s?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?)(?:\s*(thousand|million|billion|bn|[kmb])\b)?/gi;
  return [...text.matchAll(pattern)].map((match) => {
    const scale = match[3] ? SCALES[match[3].toLowerCase()]! : 1;
    const decimals = match[2]?.length ?? 0;
    return {
      value: Number(match[1]!.replaceAll(",", "")) * scale,
      step: 10 ** -decimals * scale,
    };
  });
}

/**
 * Whether `text` states `figure` to the precision it is written in: some figure in it
 * that `figure` rounds to. "$2.2 million" states 2,199,846; "2,785 orders" does not
 * state 2,784.
 */
export function states(text: string, figure: number): boolean {
  return figures(text).some(
    ({ value, step }) => Math.abs(figure - value) <= step / 2 + 1e-9,
  );
}

/** An answer is right when it names what the code found and states its figure. */
export function answerRight(answer: string | null, truth: Truth): boolean {
  if (answer === null) return false;
  const named =
    truth.name === undefined ||
    new RegExp(`\\b${truth.name}\\b`, "i").test(answer);
  return named && states(answer, truth.figure);
}

export type Answered = {
  question: string;
  truth: Truth;
  answer: string | null;
  right: boolean;
  queries: number;
};

/**
 * The questions asked of the export, read once (`readSheet`), on `model`, as a viewer
 * asks them on a sheet's page (`ask`), each scored against `truths`, the code's answers
 * in the order of QUESTIONS.
 */
export async function askAll(
  sheet: Sheet,
  truths: Truth[],
  model: LanguageModel,
): Promise<Answered[]> {
  const answered: Answered[] = [];
  for (const [i, { question }] of QUESTIONS.entries()) {
    const want = truths[i]!;
    const result = await runAs("viewer", () => ask(sheet, question, model));
    answered.push({
      question,
      truth: want,
      answer: result.answer,
      right: answerRight(result.answer, want),
      queries: result.queries.length,
    });
  }
  return answered;
}

// --- The files the measurement reads --------------------------------------------

/** An invoice printed twice: as a PDF with a text layer, and as a scan with none. */
export type Printed = { pdf: Uint8Array; scan: Uint8Array };

/** Prints an invoice's HTML; Chrome in `pnpm formats`, a stand-in in the tests. */
export type Printer = (html: string) => Promise<Printed>;

export type Built = {
  invoices: {
    file: string;
    fields: Record<string, unknown>;
    pdf: Uint8Array;
    scan: Uint8Array;
  }[];
  contracts: {
    file: string;
    fields: Record<string, unknown>;
    docx: Uint8Array;
  }[];
  workbook: Uint8Array;
  /** The code's answer to each of QUESTIONS, so the 50,000 orders needn't be kept. */
  truths: Truth[];
};

/**
 * Every file the measurement reads: the extraction eval's invoices printed both ways,
 * the contracts built as Word files with their tracked changes, and the export of
 * `rows` orders (50,000 for the measurement; the tests build a smaller one).
 */
export async function build(
  print: Printer,
  rows = EXPORT_ROWS,
): Promise<Built> {
  const invoices = (await loadExpected()).filter(
    (each) => each.kind === "invoice",
  );
  const orders = exportOrders(rows);
  return {
    invoices: await Promise.all(
      invoices.map(async (invoice) => ({
        file: invoice.file.replace(/\.html$/, ""),
        fields: invoice.fields,
        ...(await print(await readFile(join(EVAL_DIR, invoice.file), "utf8"))),
      })),
    ),
    contracts: (await loadContracts()).map((contract) => ({
      file: contract.file.replace(/\.docx$/, ""),
      fields: contract.fields,
      docx: docxFrom(contract.paragraphs, contract.author),
    })),
    workbook: await exportWorkbook(orders),
    truths: QUESTIONS.map((q) => q.truth(orders)),
  };
}

/** The built files as they are saved by `--save`: each under its own name. */
export function filesOf(built: Built): { name: string; data: Uint8Array }[] {
  return [
    ...built.invoices.flatMap((invoice) => [
      { name: `${invoice.file}.pdf`, data: invoice.pdf },
      { name: `${invoice.file}-scan.pdf`, data: invoice.scan },
    ]),
    ...built.contracts.map((contract) => ({
      name: `${contract.file}.docx`,
      data: contract.docx,
    })),
    { name: "export.xlsx", data: built.workbook },
  ];
}

/** Writes the built files into `dir`, made if missing; nothing is written anywhere else. */
export async function save(dir: string, built: Built): Promise<string[]> {
  await mkdir(dir, { recursive: true });
  const files = filesOf(built);
  for (const file of files) await writeFile(join(dir, file.name), file.data);
  return files.map((file) => file.name);
}

/** A built file as the source the app makes of an upload: a PDF, or a Word file. */
export const fileSource = (
  data: Uint8Array,
  mediaType: "application/pdf" | typeof DOCX,
): Source => ({ kind: "file", data, mediaType });

// --- The table --------------------------------------------------------------------

export type Row = {
  set: string;
  path: string;
  model: string;
  right: number;
  of: number;
  bill: Bill;
  /** The documents or questions the dollars are shared over. */
  count: number;
};

const money = (dollars: number) => dollars.toFixed(4);

/** The row of one document path: its fields right over its fields, on its bill. */
export function rowOf(
  set: string,
  path: DocumentPath,
  model: string,
  reads: Read[],
  bill: Bill,
): Row {
  const fields = reads.flatMap((each) => each.fields);
  return {
    set,
    path,
    model,
    right: fields.filter((field) => field.right).length,
    of: fields.length,
    bill,
    count: reads.length,
  };
}

/** The measurement as one Markdown table: score, tokens and dollars per path. */
export function table(rows: Row[]): string {
  const header = [
    "| Set | Path | Model | Right | Input tokens | Output tokens | Dollars | Dollars each |",
    "| --- | ---- | ----- | ----- | ------------ | ------------- | ------- | ------------ |",
  ];
  const lines = rows.map(
    (row) =>
      `| ${row.set} | ${row.path} | ${row.model} | ${row.right} of ${row.of} | ${row.bill.inputTokens.toLocaleString("en-US")} | ${row.bill.outputTokens.toLocaleString("en-US")} | ${money(row.bill.dollars)} | ${money(row.bill.dollars / row.count)} a ${row.set === "Export" ? "question" : "document"} |`,
  );
  return [...header, ...lines].join("\n");
}

/** The disagreements as a Markdown list, or a line saying there were none. */
export function disagreementList(found: Disagreement[]): string {
  if (found.length === 0)
    return "The text and the file gave the same value for every field.";
  const value = (v: unknown) => JSON.stringify(v ?? null);
  return found
    .map(
      (each) =>
        `- ${each.file}, ${each.field}: the text gave ${value(each.text)}, the file ${value(each.asFile)} (expected ${value(each.expected)})`,
    )
    .join("\n");
}
