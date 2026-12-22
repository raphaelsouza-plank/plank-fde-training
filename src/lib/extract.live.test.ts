/**
 * Extraction on real documents, run only by `pnpm test:live` (only this one: `pnpm
 * test:live src/lib/extract.live.test.ts`). It needs Chrome (or Playwright's Chromium)
 * and ANTHROPIC_API_KEY in `.env.local`. Chrome prints an invoice to a one-page PDF and
 * screenshots a filled-in visitor form; the small model, Claude Haiku 5.5, extracts
 * each, and the damaged-delivery email in `content/eval/documents/email-1.txt`: 3 calls
 * when every first answer matches, about $0.002, and at most 9 (3 attempts each) of
 * 4,000 output tokens, about $0.02. The Claude CLI has no AI SDK adapter, so it is
 * skipped with LIVE_PROVIDER=claude.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { modelFor } from "./routing";
import { EmailSchema, InvoiceSchema, LetterSchema } from "./document-model";
import { extract, fromPath } from "./extract";
import {
  INVOICE,
  invoicePdf,
  VISITOR,
  visitorFormPng,
} from "./fixtures/documents";

const viaCli = process.env.LIVE_PROVIDER === "claude";

afterEach(() => {
  vi.unstubAllEnvs();
});

function report(name: string, result: unknown) {
  console.info(`${name}:\n${JSON.stringify(result, null, 2)}`);
}

describe.skipIf(viaCli)("document extraction", () => {
  it("reads an invoice PDF's vendor, number, due date and total", async () => {
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    const result = await extract(
      { kind: "file", data: await invoicePdf(), mediaType: "application/pdf" },
      InvoiceSchema,
      modelFor("extract"),
    );
    report("invoice.pdf", result);

    expect(result.data.vendor).toMatch(/Northwind Office Supply/);
    expect(result.data.number).toBe(INVOICE.number);
    expect(result.data.dueDate).toBe(INVOICE.dueDate);
    expect(result.data.total).toBe(INVOICE.total);
  });

  it("reads the visitor's name among a form image's fields", async () => {
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    const result = await extract(
      { kind: "file", data: await visitorFormPng(), mediaType: "image/png" },
      LetterSchema,
      modelFor("extract"),
    );
    report("visitor-form.png", result);

    expect(result.data.fields.map((field) => field.value)).toContain(
      VISITOR.name,
    );
  });

  it("reads the damaged-delivery email as a complaint with high urgency", async () => {
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    const result = await extract(
      await fromPath("content/eval/documents/email-1.txt"),
      EmailSchema,
      modelFor("extract"),
    );
    report("email-1.txt", result);

    expect(result.data.intent).toBe("complaint");
    expect(result.data.urgency).toBe("high");
  });
});
