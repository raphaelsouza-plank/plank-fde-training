// Keeps the extraction eval's answers honest: every expected value in
// content/eval/documents/expected.json is written in its document, so a typo in an
// expected value fails here, for free, rather than as a model error in a paid run.
// Enums and dates are the model's reading, not the document's words, so they are skipped.

import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { EVAL_DIR, loadExpected, type Expected } from "../src/lib/extract-eval";
import { htmlToText } from "../src/lib/web";

const ROOT = path.join(import.meta.dirname, "..");
const DIR = path.join(ROOT, EVAL_DIR);

/** Fields whose value is a choice from a list (or a currency code), not a copied word. */
const SKIPPED = new Set([
  "currency",
  "intent",
  "urgency",
  "workplace",
  "period",
]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Lowercase, accents gone, every run of whitespace one space. */
const words = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

/**
 * Numbers as bare digits: a decimal part of 1 or 2 digits loses its trailing zeros
 * ("2,592.00" and "7.850,00" become "2,592" and "7.850", "22.50" becomes "22.5"), then
 * the `,` and `.` between digits go, so they read "2592", "7850" and "225". A thousands
 * group ("150,000") has 3 digits, so it stays whole. Currency symbols don't matter,
 * since a number is only found between non-digits.
 */
const digits = (text: string) =>
  text
    .replace(/(?<=\d)[.,](\d{1,2})(?!\d)/g, (_, decimals: string) =>
      decimals.replace(/0+$/, ""),
    )
    .replace(/(?<=\d)[.,](?=\d)/g, "");

/** A document's text, as the eval's model would read it. */
function textOf(file: string): string {
  const raw = readFileSync(path.join(DIR, file), "utf8");
  return file.endsWith(".html") ? htmlToText(raw).text : raw;
}

/** Every value under `value` that can be checked, with its path from the record. */
function* leaves(
  value: unknown,
  field: string,
): Generator<{ field: string; value: string | number }> {
  const name = field
    .replace(/\[\d+\]$/, "")
    .split(".")
    .at(-1)!;
  if (SKIPPED.has(name)) return;
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries())
      yield* leaves(item, `${field}[${i}]`);
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value))
      yield* leaves(item, `${field}.${key}`);
  } else if (typeof value === "number") {
    yield { field, value };
  } else if (typeof value === "string" && !DATE.test(value)) {
    yield { field, value };
  }
}

/** Whether `value` is written in `text`: a number by its digits, a string by its words. */
function isWritten(value: string | number, text: string): boolean {
  if (typeof value === "number") {
    const number = digits(String(value));
    return new RegExp(`(?<!\\d)${number}(?!\\d)`).test(digits(text));
  }
  return words(text).includes(words(value));
}

/** The expected values not written in their document, by file and field. */
function missingValues(
  expected: Expected[],
  texts: Record<string, string>,
): { file: string; field: string }[] {
  const missing: { file: string; field: string }[] = [];
  for (const document of expected) {
    const text = texts[document.file] ?? "";
    for (const [key, value] of Object.entries(document.fields)) {
      for (const leaf of leaves(value, key)) {
        if (!isWritten(leaf.value, text))
          missing.push({ file: document.file, field: leaf.field });
      }
    }
  }
  return missing;
}

describe("expected.json", () => {
  it("every expected value is written in its document", async () => {
    const expected = await loadExpected(DIR);
    const texts = Object.fromEntries(
      expected.map((document) => [document.file, textOf(document.file)]),
    );

    for (const document of expected) {
      for (const [key, value] of Object.entries(document.fields)) {
        for (const leaf of leaves(value, key)) {
          const text = texts[document.file]!;
          const found =
            typeof leaf.value === "number" ? digits(text) : words(text);
          expect(
            isWritten(leaf.value, text),
            `${document.file}: ${leaf.field} (${JSON.stringify(leaf.value)}) is not in ${found.slice(0, 80)}…`,
          ).toBe(true);
        }
      }
    }
    expect(missingValues(expected, texts)).toEqual([]);

    const typo = expected.map((document) =>
      document.fields.number === "INV-1045"
        ? { ...document, fields: { ...document.fields, number: "INV-1046" } }
        : document,
    );
    expect(missingValues(typo, texts)).toEqual([
      { file: "invoice-1.html", field: "number" },
    ]);
  });

  it("reads numbers by their digits, whatever the separators", () => {
    expect(digits("$2,592.00")).toBe("$2592");
    expect(digits("R$ 7.850,00")).toBe("R$ 7850");
    expect(digits("$22.50 and $1,551.35")).toBe("$225 and $155135");
    expect(digits(String(486.5))).toBe("4865");
    expect(digits("$150,000")).toBe("$150000");
  });
});
