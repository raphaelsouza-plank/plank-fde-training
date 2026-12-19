// Quick verification of expected-documents test logic (no vitest needed)
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const EVAL_DIR = join(ROOT, "content", "eval", "documents");

const DATE_FIELDS = new Set(["dueDate", "issueDate", "date"]);
const SKIP_FIELDS = new Set(["currency"]);
const ENUM_FIELDS = new Set(["intent", "urgency", "workplace", "period"]);

const HTML_ENTITIES = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
  "&nbsp;": " ",
};

function decodeHtmlEntities(text) {
  return text.replace(/&[a-z]+;|&#\d+;/gi, (m) => HTML_ENTITIES[m] ?? m);
}

function normalizeText(text) {
  return text
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function normalizeAmount(value) {
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const en = /^\s*(?:[A-Z]{3}\s+)?(?:[$€£¥])?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*$/.exec(value);
    if (en) return Number(en[1].replace(/,/g, ""));
    const pt = /^\s*R\s*\$\s*(\d{1,3}(?:\.\d{3})*)(?:,\d+)?\s*$/.exec(value);
    if (pt) return Number(pt[1].replace(/\./g, ""));
  }
  return null;
}

function extractAmounts(text) {
  const amounts = [];
  const enRegex = /(?:[$€£¥])?\s*\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g;
  let match;
  while ((match = enRegex.exec(text)) !== null) {
    const n = normalizeAmount(match[0]);
    if (n !== null) amounts.push(n);
  }
  const ptRegex = /R\s*\$\s*\d{1,3}(?:\.\d{3})+(?:,\d+)?\b/g;
  while ((match = ptRegex.exec(text)) !== null) {
    const n = normalizeAmount(match[0]);
    if (n !== null) amounts.push(n);
  }
  const simpleRegex = /\b\d+(?:\.\d+)?\b/g;
  while ((match = simpleRegex.exec(text)) !== null) {
    const n = normalizeAmount(match[0]);
    if (n !== null && !amounts.includes(n)) amounts.push(n);
  }
  return amounts;
}

async function documentRawText(file) {
  const text = await readFile(join(EVAL_DIR, file), "utf8");
  return decodeHtmlEntities(text);
}

async function documentText(file) {
  const raw = await documentRawText(file);
  return normalizeText(raw);
}

function* iterFields(fields) {
  for (const [field, value] of Object.entries(fields)) {
    if (SKIP_FIELDS.has(field)) continue;
    if (DATE_FIELDS.has(field)) continue;
    if (ENUM_FIELDS.has(field)) continue;

    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      for (const [subField, subValue] of Object.entries(value)) {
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

async function main() {
  const expected = JSON.parse(await readFile(join(EVAL_DIR, "expected.json"), "utf8"));
  console.log(`Loaded ${expected.length} documents from expected.json`);

  // Test 1: Check every expected value is in its document
  let allPass = true;
  for (const document of expected) {
    const rawText = await documentRawText(document.file);
    const text = normalizeText(rawText);
    const amounts = extractAmounts(rawText);

    for (const { field, value } of iterFields(document.fields)) {
      if (typeof value === "number") {
        const normalized = normalizeAmount(value);
        if (!amounts.some((a) => Math.abs(a - normalized) < 0.005)) {
          console.log(`FAIL: ${document.file}:${field} - number "${value}" not found in document amounts`);
          allPass = false;
        }
      } else if (typeof value === "string") {
        const normalized = normalizeText(value);
        if (!normalized || !text.includes(normalized)) {
          console.log(`FAIL: ${document.file}:${field} - string "${value}" → "${normalized}" not found in document`);
          allPass = false;
        }
      }
    }
  }

  if (allPass) {
    console.log("PASS: All 19 documents have all expected values present");
  }

  // Test 2: missingValues with INV-1045 → INV-1046
  const rawTexts = {};
  const texts = {};
  for (const document of expected) {
    rawTexts[document.file] = await documentRawText(document.file);
    texts[document.file] = await documentText(document.file);
  }

  const modified = expected.map((doc) =>
    doc.file === "invoice-1.html"
      ? { ...doc, fields: { ...doc.fields, number: "INV-1046" } }
      : doc,
  );

  const missing = [];
  for (const document of modified) {
    const rawText = rawTexts[document.file];
    if (!rawText) continue;
    const text = texts[document.file];
    const amounts = extractAmounts(rawText);

    for (const { field, value } of iterFields(document.fields)) {
      if (typeof value === "number") {
        const normalized = normalizeAmount(value);
        if (!normalized || !amounts.some((a) => Math.abs(a - normalized) < 0.005)) {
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

  console.log("\nmissingValues result:", JSON.stringify(missing));
  const expectedResult = [{ file: "invoice-1.html", field: "number" }];
  const match = JSON.stringify(missing) === JSON.stringify(expectedResult);
  console.log(match ? "PASS: missingValues returns correct result" : "FAIL: missingValues result mismatch");
}

main().catch(console.error);
