import { existsSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";

import { DOCUMENT_KINDS, documentSchemas } from "./document-model";
import { EvalError } from "./eval-cases";
import {
  amountOf,
  EVAL_DIR,
  failed,
  EVAL_THRESHOLD,
  evaluate,
  loadExpected,
  pageOf,
  renderAs,
  row,
  same,
  score,
  summary,
  TABLE_HEADER,
  type DocumentResult,
  type Expected,
} from "./extract-eval";

const usage = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};

/** A test model that answers each call with the next reply, as JSON, and counts them. */
function scripted(replies: unknown[]) {
  let calls = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      calls += 1;
      return {
        content: [{ type: "text", text: JSON.stringify(replies.shift()) }],
        finishReason: { unified: "stop", raw: undefined },
        usage,
        warnings: [],
      };
    },
  });
  return { model, calls: () => calls };
}

/** A full record of `kind` that holds the expected fields, the rest left empty. */
function recordFor(expected: Expected): Record<string, unknown> {
  const empty: Record<string, unknown> = {};
  for (const [field, schema] of Object.entries(
    documentSchemas[expected.kind].shape,
  )) {
    const parsed = (
      schema as { safeParse: (v: unknown) => { success: boolean } }
    ).safeParse;
    empty[field] = parsed(null).success ? null : parsed([]).success ? [] : "";
  }
  if (expected.kind === "email") {
    empty.intent = "update";
    empty.urgency = "low";
  }
  return { ...empty, ...expected.fields };
}

/** The extract reply for a record: every field 0.9 sure. */
function answer(data: Record<string, unknown>) {
  return {
    data,
    confidence: Object.keys(data).map((field) => ({ field, score: 0.9 })),
  };
}

/** The documents written by hand, before any generated one was kept. */
const handWritten = async () =>
  (await loadExpected()).filter((document) => document.source === "golden");

describe("expected.json", () => {
  it("holds 20 hand-written documents: 7 invoices, 5 emails, 5 job postings, 3 letters or forms and no contract yet", async () => {
    const documents = await handWritten();

    expect(documents).toHaveLength(20);
    const count = (kind: string) =>
      documents.filter((document) => document.kind === kind).length;
    expect(DOCUMENT_KINDS.map(count)).toEqual([7, 5, 3, 5, 0]);
  });

  it("names files that exist, once each", async () => {
    const documents = await loadExpected();

    for (const document of documents) {
      expect(existsSync(join(EVAL_DIR, document.file)), document.file).toBe(
        true,
      );
    }
    expect(new Set(documents.map((document) => document.file)).size).toBe(
      documents.length,
    );
  });

  it("checks only fields the kind has, each with a value its schema accepts", async () => {
    for (const document of await loadExpected()) {
      const shape = documentSchemas[document.kind].shape as Record<
        string,
        { safeParse: (value: unknown) => { success: boolean } }
      >;
      for (const [field, value] of Object.entries(document.fields)) {
        expect(shape[field], `${document.file}: ${field}`).toBeDefined();
        expect(
          shape[field]!.safeParse(value).success,
          `${document.file}: ${field}`,
        ).toBe(true);
      }
    }
  });

  it("scores 5 fields a document, 100 in all", async () => {
    const documents = await loadExpected();

    for (const document of documents) {
      expect(Object.keys(document.fields), document.file).toHaveLength(5);
    }
  });

  it("covers the layouts and cases the eval is for", async () => {
    const documents = await handWritten();
    const field = (prefix: string, key: string) =>
      documents
        .filter((document) => document.file.startsWith(prefix))
        .map((document) => document.fields[key]);

    expect(new Set(field("invoice", "currency")).size).toBeGreaterThanOrEqual(
      3,
    );
    expect(field("email", "intent")).toEqual([
      "complaint",
      "update",
      "question",
      "complaint",
      "request",
    ]);
    expect(new Set(field("job", "workplace"))).toEqual(
      new Set(["remote", "hybrid", "onsite"]),
    );
    const periods = field("job", "salary").map(
      (salary) => (salary as { period: string }).period,
    );
    expect(periods).toContain("hour");
    expect(periods).toContain("year");
  });
});

describe("loadExpected", () => {
  const valid = {
    file: "email-1.txt",
    kind: "email",
    fields: { from: "Dana" },
    source: "golden",
  };
  async function load(documents: unknown): Promise<unknown> {
    const dir = await mkdtemp(join(tmpdir(), "expected-"));
    await writeFile(join(dir, "expected.json"), JSON.stringify(documents));
    return loadExpected(dir);
  }

  it("reads source and smoke, smoke false by default", async () => {
    expect(
      await load([valid, { ...valid, file: "a.html", smoke: true }]),
    ).toEqual([
      { ...valid, smoke: false },
      { ...valid, file: "a.html", smoke: true },
    ]);
  });

  it.each([
    [
      "a document without a source",
      { ...valid, source: undefined },
      /source is one of/,
    ],
    ["an unknown source", { ...valid, source: "made-up" }, /source is one of/],
    ["an unknown field", { ...valid, score: 1 }, /score/],
    ["a file outside the folder", { ...valid, file: "../secret.txt" }, /file/],
  ])("refuses %s before any model call", async (_, document, message) => {
    await expect(load([document])).rejects.toThrow(EvalError);
    await expect(load([document])).rejects.toThrow(message);
  });

  it("refuses an id twice: the same file name with another extension", async () => {
    await expect(
      load([valid, { ...valid, file: "email-1.html" }]),
    ).rejects.toThrow('has the id "email-1" twice');
  });
});

describe("same", () => {
  it("finds a name inside a longer line", () => {
    expect(same("Maria Gonzalez", "Maria Gonzalez, Bluefin Logistics")).toBe(
      true,
    );
    expect(same("Dana Reyes", "Dana Reyes <dana.reyes@acme.example>")).toBe(
      true,
    );
    expect(
      same(
        "ar@fenwickhale.example",
        "Accounts Receivable <ar@fenwickhale.example>",
      ),
    ).toBe(true);
  });

  it("fails a shortened value, and a word that only starts the same", () => {
    expect(same("Warehouse Associate", "Warehouse")).toBe(false);
    expect(same("Reno", "Renoir Street")).toBe(false);
  });

  it("ignores case, accents and punctuation", () => {
    expect(same("$245.80", "245.80")).toBe(true);
    expect(same("Cedar Street Café Supply", "CEDAR STREET CAFE SUPPLY")).toBe(
      true,
    );
    expect(same("2026-12-03", "2026-12-03")).toBe(true);
    expect(same("2026-12-03", "2026-03-12")).toBe(false);
  });

  it("compares amounts written as text by value, however each is written", () => {
    expect(same("$1,080.00", "1080.00")).toBe(true);
    expect(same("$245.80", 245.8)).toBe(true);
    expect(same("R$ 7.850", "R$ 7.85")).toBe(true);
    expect(same("$245.80", "$245.81")).toBe(false);
    expect(
      same("Order 5521 arrived damaged", "Order 5,521 arrived damaged"),
    ).toBe(true);
  });

  it("reads an amount, never a date or a word, as a number", () => {
    expect(amountOf("$1,080.00")).toBe(1080);
    expect(amountOf("£45,000")).toBe(45000);
    expect(amountOf("R$ 245.80")).toBe(245.8);
    expect(amountOf("1080")).toBe(1080);
    expect(amountOf("2026-12-03")).toBeNull();
    expect(amountOf("INV-1045")).toBeNull();
    expect(amountOf("Reno")).toBeNull();
  });

  it("compares numbers within half a cent, and never a number with a string", () => {
    expect(same(486.5, 486.5)).toBe(true);
    expect(same(486.5, 486.504)).toBe(true);
    expect(same(486.5, 486.51)).toBe(false);
    expect(same(2592, "2592")).toBe(false);
  });

  it("needs every expected list item, in any order, among others", () => {
    expect(
      same(
        ["orders@northwind.example"],
        [
          "Sales <sales@northwind.example>",
          "Northwind Office Supply <orders@northwind.example>",
        ],
      ),
    ).toBe(true);
    expect(same(["a@x.example", "b@x.example"], ["a@x.example"])).toBe(false);
    expect(same(["a"], null)).toBe(false);
  });

  it("matches every expected key of an object, nested in a list or not", () => {
    const salary = { min: 18, max: 21, currency: "USD", period: "hour" };
    expect(same(salary, { ...salary })).toBe(true);
    expect(same(salary, { ...salary, period: "year" })).toBe(false);
    expect(same(salary, null)).toBe(false);
    expect(
      same(
        [{ label: "Amount", value: "$245.80" }],
        [
          { label: "Employee name", value: "Ana Silva" },
          { label: "Amount (USD)", value: "245.80" },
        ],
      ),
    ).toBe(true);
  });

  it("takes null only as null, an empty string or an empty list", () => {
    expect(same(null, null)).toBe(true);
    expect(same(null, "")).toBe(true);
    expect(same(null, [])).toBe(true);
    expect(same(null, "2026-12-03")).toBe(false);
  });
});

const EMAIL: Expected = {
  file: "email-1.txt",
  kind: "email",
  fields: {
    from: "Dana Reyes",
    subject: "Order 5521 arrived damaged",
    intent: "complaint",
    urgency: "high",
  },
  source: "golden",
  smoke: false,
};

describe("evaluate", () => {
  it("classifies, then extracts with the expected kind's schema from the same parts: 2 calls", async () => {
    const data = recordFor(EMAIL);
    const { model, calls } = scripted([{ kind: "letter" }, answer(data)]);

    const result = await evaluate(
      EMAIL,
      { kind: "text", text: "From: Dana Reyes" },
      model,
    );

    expect(calls()).toBe(2);
    expect(result.classified).toBe("letter");
    expect(result.kind).toBe("email");
    expect(result.fields.every((field) => field.right)).toBe(true);
  });
});

describe("a document that fails", () => {
  it("records why, scores its fields wrong, and doesn't stop the run", async () => {
    const empty = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [],
        finishReason: { unified: "content-filter", raw: "refusal" },
        usage,
        warnings: [],
      }),
    });

    const result = await evaluate(
      EMAIL,
      { kind: "text", text: "From: Dana Reyes" },
      empty,
    );

    expect(result.classified).toBeNull();
    expect(result.attempts).toBe(0);
    expect(result.fields.every((field) => !field.right)).toBe(true);
    expect(result.error).toMatch(/^classify: .*finish reason: content-filter/);
    expect(result.error).toMatch(
      /extract: No record matched the schema after 3 attempts/,
    );
    const line = row(2, result);
    expect(line).toMatch(
      /^\| 2 \| email-1\.txt \| email \| \*\*none\*\* \| 0\/4 \| \*\*"classify: /,
    );
    expect(summary([result]).text).toMatch(
      /^Kinds right: 0 of 1\. Fields right: 0 of 4 \(0%\)/,
    );
  });
});

describe("a document Chrome couldn't draw", () => {
  it("gets a row with the error and every field wrong", () => {
    const result = failed(
      EMAIL,
      "render: Target page, context or browser has been closed",
    );

    expect(result.classified).toBeNull();
    expect(result.fields.every((field) => !field.right)).toBe(true);
    expect(row(3, result)).toMatch(
      /^\| 3 \| email-1\.txt \| email \| \*\*none\*\* \| 0\/4 \| \*\*"render: Target page/,
    );
  });
});

describe("score and row", () => {
  const result: DocumentResult = {
    file: "email-1.txt",
    kind: "email",
    classified: "letter",
    attempts: 1,
    error: null,
    fields: score(EMAIL, {
      ...recordFor(EMAIL),
      intent: "request",
      urgency: "high",
    }),
  };

  it("marks each expected field right or wrong", () => {
    expect(result.fields.map((field) => [field.field, field.right])).toEqual([
      ["from", true],
      ["subject", true],
      ["intent", false],
      ["urgency", true],
    ]);
  });

  it("prints a Markdown row with the fields right, and each miss as expected → extracted", () => {
    expect(row(6, result)).toBe(
      '| 6 | email-1.txt | email | **letter** | 3/4 | intent: "complaint" → "request" |',
    );
  });

  it("prints a dash when nothing is wrong, and the kind plain when it is right", () => {
    const right = { ...result, classified: "email" as const, fields: [] };

    expect(row(1, right)).toBe("| 1 | email-1.txt | email | email | 0/0 | — |");
    expect(TABLE_HEADER.split("\n")).toHaveLength(2);
  });

  it("keeps a cell on one line, without breaking the table", () => {
    const odd = {
      ...result,
      fields: [
        {
          field: "subject",
          expected: "a | b",
          actual: "line one\nline two",
          right: false,
        },
      ],
    };

    expect(row(1, odd)).toContain('"a \\| b" → "line one\\nline two"');
    expect(row(1, odd).split("\n")).toHaveLength(1);
  });
});

describe("summary", () => {
  const doc = (
    kindRight: boolean,
    right: number,
    of: number,
  ): DocumentResult => ({
    file: "x",
    kind: "email",
    classified: kindRight ? "email" : "letter",
    attempts: 1,
    error: null,
    fields: Array.from({ length: of }, (_, index) => ({
      field: `f${index}`,
      expected: 1,
      actual: 1,
      right: index < right,
    })),
  });

  it("ends with the kinds right and the fields right out of those scored, with the percentage", () => {
    const results = [
      ...Array.from({ length: 17 }, () => doc(true, 5, 5)),
      doc(true, 2, 5),
    ];

    expect(summary(results).text).toBe(
      "Kinds right: 18 of 18. Fields right: 87 of 90 (97%). Passed (at least 90%).",
    );
  });

  it("fails under the 90% threshold", () => {
    const results = [doc(false, 8, 10), doc(true, 9, 10)];
    const total = summary(results);

    expect(EVAL_THRESHOLD).toBe(0.9);
    expect(total.passed).toBe(false);
    expect(total.text).toBe(
      "Kinds right: 1 of 2. Fields right: 17 of 20 (85%). FAILED: under 90%.",
    );
  });

  it("passes at exactly the threshold", () => {
    expect(summary([doc(true, 9, 10)]).passed).toBe(true);
  });

  it("never shows the threshold beside FAILED", () => {
    const results = [
      ...Array.from({ length: 19 }, () => doc(true, 9, 10)),
      doc(true, 8, 10),
    ];
    const total = summary(results);

    expect(total.fieldsRight).toBe(179);
    expect(total.fields).toBe(200);
    expect(total.text).toContain("(89%). FAILED");
    expect(total.text).not.toMatch(/\(90%\)\. FAILED/);
  });

  it("shows a failed share under a threshold that isn't a whole percent", () => {
    const total = summary([doc(true, 1807, 2000)], 0.904);

    expect(total.passed).toBe(false);
    expect(total.text).toContain("(90%). FAILED: under 91%.");
  });
});

describe("the eval over every document, with a scripted model", () => {
  it("prints 20 rows and ends with 20 of 20 kinds and 100 of 100 fields when every answer is the expected one", async () => {
    const documents = await handWritten();
    const results: DocumentResult[] = [];
    for (const document of documents) {
      const { model } = scripted([
        { kind: document.kind },
        answer(recordFor(document)),
      ]);
      results.push(
        await evaluate(document, { kind: "text", text: document.file }, model),
      );
    }

    const rows = results.map((result, index) => row(index + 1, result));
    expect(rows).toHaveLength(20);
    expect(rows.every((line) => line.endsWith("| 5/5 | — |"))).toBe(true);
    expect(summary(results).text).toBe(
      "Kinds right: 20 of 20. Fields right: 100 of 100 (100%). Passed (at least 90%).",
    );
  });
});

describe("rendering", () => {
  it("draws an invoice as a PDF and anything else as a PNG", () => {
    expect(renderAs("invoice")).toBe("pdf");
    expect(renderAs("email")).toBe("png");
    expect(renderAs("letter")).toBe("png");
    expect(renderAs("job_posting")).toBe("png");
  });

  it("keeps HTML as it is, and puts text in an escaped monospace page", () => {
    expect(pageOf("job-1.html", "<h1>Hi</h1>")).toBe("<h1>Hi</h1>");
    const page = pageOf("email-1.txt", "From: A <a@x.example>\n\nHi & bye");
    expect(page).toContain(
      '<pre style="font:16px/1.5 Menlo,Consolas,monospace;white-space:pre-wrap">From: A &lt;a@x.example&gt;\n\nHi &amp; bye</pre>',
    );
  });
});
