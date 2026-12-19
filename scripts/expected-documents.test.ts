import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { loadExpected } from "../src/lib/extract-eval";

const ROOT = join(import.meta.dirname, "..");
const EVAL_DIR = join(ROOT, "content", "eval", "documents");

const DATE_FIELDS = new Set(["dueDate", "issueDate", "date"]);
const SKIP_FIELDS = new Set(["currency"]);
const ENUM_FIELDS = new Set(["intent", "urgency", "workplace", "period"]);

const HTML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
  "&nbsp;": " ",
};

function decodeHtmlEntities(text: string): string {
  return text.replace(/&[a-z]+;|&#\d+;/gi, (m) => HTML_ENTITIES[m] ?? m);
}

function normalizeText(text: string): string {
  return text
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function normalizeAmount(value: unknown): number | null {
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    // English: 1,260.00 → 1260 ; 486.50 → 486.5
    const en = /^\s*(?:[A-Z]{3}\s+)?(?:[$€£¥])?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*$/.exec(
      value,
    );
    if (en) return Number(en[1].replace(/,/g, ""));
    // Brazilian: R$ 7.850,00 → 7850
    const pt = /^\s*R\s*\$\s*(\d{1,3}(?:\.\d{3})*)(?:,\d+)?\s*$/.exec(value);
    if (pt) return Number(pt[1].replace(/\./g, ""));
  }
  return null;
}

function extractAmounts(text: string): number[] {
  const amounts: number[] = [];
  // English format with thousands: 1,260.00 or $1,260.00
  const enRegex = /(?:[$€£¥])?\s*\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g;
  let match;
  while ((match = enRegex.exec(text)) !== null) {
    const n = normalizeAmount(match[0]);
    if (n !== null) amounts.push(n);
  }
  // Brazilian format: R$ 7.850,00
  const ptRegex = /R\s*\$\s*\d{1,3}(?:\.\d{3})+(?:,\d+)?\b/g;
  while ((match = ptRegex.exec(text)) !== null) {
    const n = normalizeAmount(match[0]);
    if (n !== null) amounts.push(n);
  }
  // Simple numbers without thousands separators: 486.50 or 22.50
  const simpleRegex = /\b\d+(?:\.\d+)?\b/g;
  while ((match = simpleRegex.exec(text)) !== null) {
    const n = normalizeAmount(match[0]);
    if (n !== null && !amounts.includes(n)) amounts.push(n);
  }
  return amounts;
}

async function documentRawText(file: string): Promise<string> {
  const text = await readFile(join(EVAL_DIR, file), "utf8");
  return decodeHtmlEntities(text);
}

async function documentText(file: string): Promise<string> {
  const raw = await documentRawText(file);
  return normalizeText(raw);
}

function* iterFields(
  fields: Record<string, unknown>,
): Generator<{ field: string; value: unknown }> {
  for (const [field, value] of Object.entries(fields)) {
    if (SKIP_FIELDS.has(field)) continue;
    if (DATE_FIELDS.has(field)) continue;
    if (ENUM_FIELDS.has(field)) continue;

    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      for (const [subField, subValue] of Object.entries(
        value as Record<string, unknown>,
      )) {
        if (SKIP_FIELDS.has(subField)) continue;
        if (DATE_FIELDS.has(subField)) continue;
        if (ENUM_FIELDS.has(subField)) continue;
        yield { field: `${field}.${subField}`, value: subValue };
      }
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === "object" && item !== null) {
          for (const [subField, subValue] of Object.entries(item)) {
            if (SKIP_FIELDS.has(subField)) continue;
            yield { field: `${field}.${subField}`, value: subValue };
          }
        } else {
          yield { field, value: item };
        }
      }
    } else {
      yield { field, value };
    }
  }
}

describe("expected-documents", () => {
  it("every expected value is written in its document", async () => {
    const documents = await loadExpected();
    expect(documents).toHaveLength(19);

    for (const document of documents) {
      const rawText = await documentRawText(document.file);
      const text = normalizeText(rawText);
      const amounts = extractAmounts(rawText);

      for (const { field, value } of iterFields(document.fields)) {
        if (typeof value === "number") {
          const normalized = normalizeAmount(value);
          expect(normalized, `${document.file}: ${field}`).toBeTruthy();
          if (normalized === null) continue;
          expect(
            amounts.some((a) => Math.abs(a - normalized) < 0.005),
            `${document.file}: ${field}`,
          ).toBe(true);
        } else if (typeof value === "string") {
          const normalized = normalizeText(value);
          expect(normalized, `${document.file}: ${field}`).not.toBe("");
          expect(text, `${document.file}: ${field}`).toContain(normalized);
        }
      }
    }
  });
});

/**
 * Given expected documents and maps of file → raw document text and
 * file → normalized document text, returns every expected field value that
 * does not appear in its document.
 */
export function missingValues(
  expected: Array<{ file: string; fields: Record<string, unknown> }>,
  rawTexts: Record<string, string>,
  texts: Record<string, string>,
): Array<{ file: string; field: string }> {
  const missing: Array<{ file: string; field: string }> = [];

  for (const document of expected) {
    const rawText = rawTexts[document.file];
    if (!rawText) continue;
    const text = texts[document.file];
    const amounts = extractAmounts(rawText);

    for (const { field, value } of iterFields(document.fields)) {
      if (typeof value === "number") {
        const normalized = normalizeAmount(value);
        if (
          normalized === null ||
          !amounts.some((a) => Math.abs(a - normalized) < 0.005)
        ) {
          missing.push({ file: document.file, field });
        }
      } else if (typeof value === "string") {
        const normalized = normalizeText(value);
        if (!normalized || !text.includes(normalized)) {
          missing.push({ file: document.file, field });
        }
      }
    }
  }

  return missing;
}

describe("missingValues", () => {
  it("finds the changed invoice number", async () => {
    const documents = await loadExpected();
    const rawTexts: Record<string, string> = {};
    const texts: Record<string, string> = {};
    for (const document of documents) {
      rawTexts[document.file] = await documentRawText(document.file);
      texts[document.file] = await documentText(document.file);
    }

    // Change INV-1045 to INV-1046 in invoice-1.html
    const modified = documents.map((document) =>
      document.file === "invoice-1.html"
        ? { ...document, fields: { ...document.fields, number: "INV-1046" } }
        : document,
    );

    const result = missingValues(modified, rawTexts, texts);
    expect(result).toEqual([{ file: "invoice-1.html", field: "number" }]);
  });
});
