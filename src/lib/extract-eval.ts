import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";

import { type LanguageModel } from "ai";
import { z } from "zod";

import {
  DOCUMENT_KINDS,
  documentSchemas,
  type DocumentKind,
} from "./document-model.ts";
import { caseFields, EvalError, parseCases } from "./eval-cases.ts";
import {
  classify,
  content,
  extract,
  ExtractError,
  type Source,
} from "./extract.ts";

/**
 * The extraction eval: fixed documents in `content/eval/documents`, each with its kind
 * and the fields to check in `expected.json`. Every document is drawn by Chrome (an
 * invoice printed to PDF, anything else as a screenshot), classified, then extracted
 * with its expected kind's schema, so a wrong kind doesn't also cost its fields. Each
 * checked field is compared with `same`, and each document becomes a Markdown row.
 *
 * A wrong field is a question, not a verdict: the expected value may be the one to fix,
 * which is why a row shows both values.
 */

export const EVAL_DIR = "content/eval/documents";
/** The share of fields right under which the eval fails. */
export const EVAL_THRESHOLD = 0.9;

export const ExpectedSchema = z
  .array(
    z.strictObject({
      // A file beside expected.json; its name without the extension is the case's id.
      file: z.string().regex(/^[a-z0-9-]+\.(html|txt)$/),
      kind: z.enum(DOCUMENT_KINDS),
      fields: z.record(z.string(), z.unknown()),
      ...caseFields,
    }),
  )
  .min(1);
export type Expected = z.infer<typeof ExpectedSchema>[number];

/** A document's case id: its file name without the extension. */
export const documentId = (expected: Pick<Expected, "file">) =>
  expected.file.replace(/\.[a-z]+$/, "");

/**
 * The expected kinds and fields, from `expected.json` in `dir`, checked; a document that
 * doesn't fit, or an id twice, throws an EvalError.
 */
export async function loadExpected(dir = EVAL_DIR): Promise<Expected[]> {
  const file = join(dir, "expected.json");
  const documents = parseCases(
    await readFile(file, "utf8"),
    file,
    ExpectedSchema,
  );
  const ids = documents.map(documentId);
  const twice = ids.find((id, i) => ids.indexOf(id) !== i);
  if (twice) throw new EvalError(`${file} has the id "${twice}" twice.`);
  return documents;
}

/**
 * An amount written as text ("$1,080.00", "R$ 245.80", "1080", "45,000 GBP"), as a
 * number, or null for anything else: a date, an id such as "INV-1045", a word. Commas are
 * taken as thousands separators.
 */
export function amountOf(text: string): number | null {
  // An optional currency code ("USD 1,080") or symbol, the number, an optional code after.
  const match =
    /^\s*(?:[A-Z]{3}\s+)?(?:R\$|[$€£¥])?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(?:[A-Z]{3})?\s*$/.exec(
      text,
    );
  return match ? Number(match[1]!.replace(/,/g, "")) : null;
}

/** Lowercase words and digits only, thousands separators dropped: "Café, Inc." reads "cafe inc". */
function words(text: string): string {
  return text
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Whether an extracted value matches the expected one, leniently where documents vary
 * and strictly where they don't:
 * - a number within half a cent;
 * - a string whose words contain the expected words, so "Maria Gonzalez" matches
 *   "Maria Gonzalez, Bluefin Logistics" (an exact match failed names inside a longer
 *   line), but a shortened title doesn't match the full one;
 * - a list that has, for every expected item, an item that matches it (the expected
 *   list names the items that must be there, not all of them);
 * - an object whose every expected key matches;
 * - null only by null, an empty string or an empty list.
 */
export function same(expected: unknown, actual: unknown): boolean {
  if (expected === null || expected === undefined) {
    return (
      actual === null ||
      actual === undefined ||
      actual === "" ||
      (Array.isArray(actual) && actual.length === 0)
    );
  }
  if (typeof expected === "number") {
    return typeof actual === "number" && Math.abs(actual - expected) < 0.005;
  }
  if (typeof expected === "string") {
    if (typeof actual !== "string" && typeof actual !== "number") return false;
    // An amount matches an amount by value, however each is written.
    const want = amountOf(expected);
    const got = typeof actual === "number" ? actual : amountOf(actual);
    if (want !== null && got !== null) return Math.abs(want - got) < 0.005;
    const wanted = words(expected);
    const text = ` ${words(String(actual))} `;
    return wanted === "" ? text.trim() === "" : text.includes(` ${wanted} `);
  }
  if (typeof expected === "boolean") return actual === expected;
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      expected.every((item) =>
        actual.some((candidate) => same(item, candidate)),
      )
    );
  }
  if (typeof expected === "object") {
    if (
      actual === null ||
      typeof actual !== "object" ||
      Array.isArray(actual)
    ) {
      return false;
    }
    return Object.entries(expected).every(([key, value]) =>
      same(value, (actual as Record<string, unknown>)[key]),
    );
  }
  return false;
}

export type FieldResult = {
  field: string;
  expected: unknown;
  actual: unknown;
  right: boolean;
};

export type DocumentResult = {
  file: string;
  kind: DocumentKind;
  /** The kind classify gave, or null when it failed. */
  classified: DocumentKind | null;
  fields: FieldResult[];
  /** Model calls for the extraction, corrections included (0 when it failed). */
  attempts: number;
  /** Why classify or extract gave up, or null. */
  error: string | null;
};

/** A document that couldn't go through the eval at all (Chrome failed to draw it). */
export function failed(expected: Expected, error: string): DocumentResult {
  return {
    file: expected.file,
    kind: expected.kind,
    classified: null,
    fields: score(expected, {}),
    attempts: 0,
    error,
  };
}

/** Compares each expected field with the extracted record. */
export function score(
  expected: Pick<Expected, "fields">,
  data: Record<string, unknown>,
): FieldResult[] {
  return Object.entries(expected.fields).map(([field, value]) => ({
    field,
    expected: value,
    actual: data[field],
    right: same(value, data[field]),
  }));
}

/**
 * One document through the eval: classify it, then extract it with its expected kind's
 * schema, from the same parts, and score the expected fields. A step that gives up (an
 * ExtractError) is recorded on the document, its fields scored wrong, so one document
 * can't stop the run; any other error is thrown.
 */
export async function evaluate(
  expected: Expected,
  source: Source,
  model: LanguageModel,
): Promise<DocumentResult> {
  const parts = await content(source);
  const errors: string[] = [];
  let classified: DocumentKind | null = null;
  try {
    classified = await classify(parts, model);
  } catch (error) {
    if (!(error instanceof ExtractError)) throw error;
    errors.push(`classify: ${error.message}`);
  }
  let data: Record<string, unknown> = {};
  let attempts = 0;
  try {
    const result = await extract(parts, documentSchemas[expected.kind], model);
    data = result.data;
    attempts = result.attempts;
  } catch (error) {
    if (!(error instanceof ExtractError)) throw error;
    errors.push(`extract: ${error.message}`);
  }
  return {
    file: expected.file,
    kind: expected.kind,
    classified,
    fields: score(expected, data),
    attempts,
    error: errors.length > 0 ? errors.join(" ") : null,
  };
}

/** How a document is drawn: an invoice as a PDF, anything else as a PNG. */
export function renderAs(kind: DocumentKind): "pdf" | "png" {
  return kind === "invoice" ? "pdf" : "png";
}

/** A document file as the HTML Chrome draws: HTML as it is, text in a monospace page. */
export function pageOf(file: string, text: string): string {
  const extension = extname(file).toLowerCase();
  if (extension === ".html" || extension === ".htm") return text;
  const escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return `<!doctype html><html><body style="margin:40px;background:#fff;color:#111"><pre style="font:16px/1.5 Menlo,Consolas,monospace;white-space:pre-wrap">${escaped}</pre></body></html>`;
}

/** A value as it reads in a table cell: JSON, one line, at most 80 characters. */
function cell(value: unknown, max = 80): string {
  const text = JSON.stringify(value ?? null) ?? "null";
  const short = text.length > max ? `${text.slice(0, max - 3)}...` : text;
  return short.replace(/\|/g, "\\|").replace(/\s+/g, " ");
}

export const TABLE_HEADER = [
  "| # | Document | Kind | Classified | Fields right | To look at |",
  "| - | -------- | ---- | ---------- | ------------ | ---------- |",
].join("\n");

/** A document's Markdown row: the wrong fields with the expected and extracted values. */
export function row(index: number, result: DocumentResult): string {
  const right = result.fields.filter((field) => field.right).length;
  const misses = result.fields
    .filter((field) => !field.right)
    .map(
      (field) =>
        `${field.field}: ${cell(field.expected)} → ${cell(field.actual)}`,
    );
  const classified =
    result.classified === result.kind
      ? result.classified
      : `**${result.classified ?? "none"}**`;
  if (result.error) misses.unshift(`**${cell(result.error, 200)}**`);
  return `| ${index} | ${result.file} | ${result.kind} | ${classified} | ${right}/${result.fields.length} | ${misses.join("; ") || "—"} |`;
}

export type Summary = {
  documents: number;
  kindsRight: number;
  fields: number;
  fieldsRight: number;
  /** Fields right over fields scored, from 0 to 1. */
  share: number;
  passed: boolean;
  text: string;
};

/** The totals that end the table, and whether the share of fields right clears `threshold`. */
export function summary(
  results: DocumentResult[],
  threshold = EVAL_THRESHOLD,
): Summary {
  const kindsRight = results.filter((r) => r.classified === r.kind).length;
  const fields = results.reduce((sum, r) => sum + r.fields.length, 0);
  const fieldsRight = results.reduce(
    (sum, r) => sum + r.fields.filter((field) => field.right).length,
    0,
  );
  const share = fields === 0 ? 0 : fieldsRight / fields;
  const passed = share >= threshold;
  const percent = (value: number) => `${Math.round(value * 100)}%`;
  // A failed run rounds its share down and the threshold up, so the share always reads
  // under the threshold it missed, whole percent or not (the epsilon absorbs 0.9 * 100
  // being 90.00000000000001).
  const shown = passed
    ? percent(share)
    : `${fields === 0 ? 0 : Math.floor((fieldsRight * 100) / fields)}%`;
  const missed = `${Math.ceil(threshold * 100 - 1e-9)}%`;
  return {
    documents: results.length,
    kindsRight,
    fields,
    fieldsRight,
    share,
    passed,
    text:
      `Kinds right: ${kindsRight} of ${results.length}. ` +
      `Fields right: ${fieldsRight} of ${fields} (${shown}). ` +
      (passed
        ? `Passed (at least ${percent(threshold)}).`
        : `FAILED: under ${missed}.`),
  };
}
