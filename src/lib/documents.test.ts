import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "./db";
import {
  type Contract,
  type Email,
  type Invoice,
  type Letter,
} from "./document-model";
import {
  ingest,
  listDocuments,
  saveDocument,
  syncContacts,
  toRequest,
  withRules,
} from "./documents";
import { ExtractError } from "./extract";
import { DOCX } from "./files";
import { scanPdf, textPdf } from "./fixtures/pdf";
import { docxFrom } from "./fixtures/zip";
import { createRequest, getRequest, listRequests } from "./requests";

// The unit project runs against an in-memory database; every test starts empty.
beforeEach(async () => {
  await query("DELETE FROM documents");
  await query("DELETE FROM requests");
});

const usage = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};

/**
 * A test model that answers each call with the next reply, as JSON, counts the calls
 * and keeps each call's prompt, as JSON.
 */
function scripted(...replies: unknown[]) {
  let calls = 0;
  const prompts: string[] = [];
  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      calls += 1;
      prompts.push(JSON.stringify(prompt));
      return {
        content: [{ type: "text", text: JSON.stringify(replies.shift()) }],
        finishReason: { unified: "stop", raw: undefined },
        usage,
        warnings: [],
      };
    },
  });
  return { model, calls: () => calls, prompts };
}

const INVOICE: Invoice = {
  vendor: "Acme Supplies Co.",
  vendorEmail: null,
  vendorPhone: null,
  number: "INV-4471",
  issueDate: "2026-12-01",
  dueDate: "2026-12-31",
  currency: "USD",
  lines: [
    {
      description: "Copier paper, 40 cases",
      quantity: 40,
      unitPrice: 32.5,
      amount: 1300,
    },
  ],
  subtotal: 1436.44,
  tax: 114.91,
  total: 1551.35,
  terms: "Net 30",
};

const EMAIL: Email = {
  from: "Dana Reyes <dana.reyes@acme.example>",
  to: ["orders@northwind.example"],
  subject: "Order 5521 arrived damaged",
  intent: "complaint",
  actions: ["Send 4 replacement chairs by Wednesday"],
  urgency: "high",
};

const LETTER: Letter = {
  from: "Jordan Blake",
  to: "Riverside Property Management",
  date: "2026-11-20",
  subject: "Heating not working in unit 4B",
  summary: "The heating in unit 4B has not worked since November 14.",
  fields: [],
  requested: ["Repair the heating within 7 days"],
};

describe("toRequest", () => {
  it("sends an invoice to finance, titled with its vendor, number, currency and total", () => {
    const request = toRequest({ type: "invoice", data: INVOICE });

    expect(request).toMatchObject({
      title: "Pay Acme Supplies Co. invoice INV-4471, USD 1,551.35",
      team: "finance",
      priority: "medium",
    });
    expect(request.details).toContain("Due 2026-12-31.");
    expect(request.details).toContain("- Copier paper, 40 cases: 1,300.00");
  });

  it("leaves out what an invoice doesn't state", () => {
    const request = toRequest({
      type: "invoice",
      data: { ...INVOICE, number: null, currency: null },
    });

    expect(request.title).toBe("Pay Acme Supplies Co. invoice, 1,551.35");
  });

  it("sends a complaint to support, with the email's urgency as the priority", () => {
    const request = toRequest({ type: "email", data: EMAIL });

    expect(request).toMatchObject({
      title: "Complaint: Order 5521 arrived damaged",
      team: "support",
      priority: "high",
    });
    expect(request.details).toContain(
      "- Send 4 replacement chairs by Wednesday",
    );
  });

  it("sends a question to support, and a request or an update to operations", () => {
    const team = (intent: Email["intent"]) =>
      toRequest({ type: "email", data: { ...EMAIL, intent, urgency: "low" } });

    expect(team("question")).toMatchObject({
      team: "support",
      priority: "low",
    });
    expect(team("request").team).toBe("operations");
    expect(team("update").team).toBe("operations");
  });

  it("sends a letter or a form to operations, titled with its subject", () => {
    const request = toRequest({ type: "letter", data: LETTER });

    expect(request).toMatchObject({
      title: "Heating not working in unit 4B",
      team: "operations",
      priority: "medium",
    });
    expect(request.details).toContain("- Repair the heating within 7 days");
  });

  it("falls back when a letter's subject is blank", () => {
    const letter = toRequest({
      type: "letter",
      data: { ...LETTER, subject: "  ", from: "Dana" },
    });
    const email = (subject: string | null) =>
      toRequest({ type: "email", data: { ...EMAIL, subject } }).title;

    expect(letter.title).toBe("Letter from Dana");
    expect(email("")).toBe(email(null));
  });

  it("sends a job posting to operations", () => {
    const request = toRequest({
      type: "job_posting",
      data: {
        title: "Data Analyst",
        company: "Fenwick & Hale Ltd",
        location: "London",
        salary: { min: 45000, max: 55000, currency: "GBP", period: "year" },
        requirements: ["SQL"],
        responsibilities: ["Monthly reports"],
        workplace: "hybrid",
      },
    });

    expect(request).toMatchObject({
      title: "Job posting: Data Analyst (Fenwick & Hale Ltd, London)",
      team: "operations",
    });
    expect(request.details).toContain(
      "Pay: GBP 45,000.00 to 55,000.00 a year.",
    );
  });

  it("keeps the title within 120 characters and the details within 2,000", () => {
    const request = toRequest({
      type: "letter",
      data: { ...LETTER, subject: "x".repeat(300), summary: "y".repeat(5_000) },
    });

    expect(request.title).toHaveLength(120);
    expect(request.title.endsWith("…")).toBe(true);
    expect(request.details.length).toBeLessThanOrEqual(2_000);
  });
});

describe("withRules", () => {
  it("flags an invoice over 5,000 and adds flags to its review list once", () => {
    const big = { ...INVOICE, total: 5000.01 };
    const once = withRules("invoice", big, ["total"]);
    expect(once.review).toEqual(["total", "flags"]);
    expect(once.data.flags).toEqual([
      {
        team: "finance",
        reason: "An invoice over 5,000: the finance lead approves it.",
      },
    ]);
    // Run again on its own output, as saveDocument does after the review: no second flag.
    expect(withRules("invoice", once.data, once.review)).toEqual(once);
  });

  it("leaves an invoice of 5,000 or less, and any other kind, as it was", () => {
    const at = { ...INVOICE, total: 5000 };
    expect(withRules("invoice", at, [])).toEqual({ data: at, review: [] });
    const email = { total: 9000 };
    expect(withRules("email", email, [])).toEqual({ data: email, review: [] });
  });
});

describe("syncContacts", () => {
  it("stores only the contacts never written, leaving one already there as it is", async () => {
    await query("DELETE FROM contacts");
    const request = await createRequest({
      title: "Reply to Dana",
      team: "support",
    });
    // saveDocument writes no contact (keepContact is a write of its own): as if it failed.
    for (const name of ["dana.txt", "dana-again.txt"]) {
      await saveDocument({
        requestId: request.id,
        type: "email",
        name,
        data: EMAIL,
        confidence: {},
        review: [],
        path: "file",
      });
    }

    // Two documents name Dana: one contact, stored once.
    expect(await syncContacts()).toBe(1);
    const [contact] = await query("SELECT id, name FROM contacts");
    expect(contact).toEqual({
      id: "document#dana.reyes@acme.example",
      name: "Dana Reyes",
    });

    await query("UPDATE contacts SET name = 'Dana R.'");
    expect(await syncContacts()).toBe(0);
    expect((await query("SELECT name FROM contacts"))[0]?.name).toBe("Dana R.");
  });
});

describe("saveDocument and listDocuments", () => {
  it("keeps the record, the confidence and the review as objects, oldest first", async () => {
    const request = await createRequest({
      title: "Pay Acme",
      team: "finance",
    });
    await saveDocument({
      requestId: request.id,
      type: "invoice",
      name: "acme.pdf",
      data: INVOICE,
      confidence: { vendor: 1, total: 0.6 },
      review: ["total"],
      path: "file",
    });
    await saveDocument({
      requestId: request.id,
      type: "email",
      name: "second.txt",
      data: EMAIL,
      confidence: {},
      review: [],
      path: "file",
    });

    const documents = await listDocuments(request.id);

    expect(documents.map((document) => document.name)).toEqual([
      "acme.pdf",
      "second.txt",
    ]);
    expect(documents[0]).toMatchObject({
      type: "invoice",
      data: INVOICE,
      confidence: { vendor: 1, total: 0.6 },
      review: ["total"],
    });
    const [raw] = await query(
      "SELECT jsonb_typeof(data) AS data, jsonb_typeof(review) AS review FROM documents LIMIT 1",
    );
    expect(raw).toEqual({ data: "object", review: "array" });
  });

  it("leaves out a row that doesn't read as a document, instead of failing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const request = await createRequest({ title: "Pay Acme", team: "finance" });
    await saveDocument({
      requestId: request.id,
      type: "invoice",
      name: "good.pdf",
      data: INVOICE,
      confidence: {},
      review: [],
      path: "file",
    });
    await query(
      `INSERT INTO documents (id, request_id, type, name, data, confidence, review)
       VALUES ($1, $2, 'recipe', 'bad.txt', '{}', '{}', '[]')`,
      [crypto.randomUUID(), request.id],
    );

    const documents = await listDocuments(request.id);

    expect(documents.map((document) => document.name)).toEqual(["good.pdf"]);
    expect(console.error).toHaveBeenCalledOnce();
  });

  it("finds none for an id that isn't a uuid", async () => {
    expect(await listDocuments("not-an-id")).toEqual([]);
  });
});

describe("ingest", () => {
  it("classifies, extracts, files the request and saves the record: 2 calls, 1 request, 1 row", async () => {
    const { model, calls } = scripted(
      { kind: "invoice" },
      {
        data: INVOICE,
        confidence: Object.keys(INVOICE).map((field) => ({
          field,
          score: field === "tax" ? 0.5 : 0.95,
        })),
      },
    );

    const { request, document } = await ingest(
      { kind: "text", text: "INVOICE INV-4471 from Acme Supplies Co." },
      "invoice-6.pdf",
      model,
    );

    expect(calls()).toBe(2);
    expect(request).toMatchObject({
      title: "Pay Acme Supplies Co. invoice INV-4471, USD 1,551.35",
      team: "finance",
      status: "open",
    });
    expect(await getRequest(request.id)).toEqual(request);
    expect(document).toMatchObject({
      requestId: request.id,
      type: "invoice",
      name: "invoice-6.pdf",
      data: INVOICE,
      review: ["tax"],
    });
    expect(await listDocuments(request.id)).toEqual([document]);
  });

  it("files a typed PDF from its text and a scan of the same invoice from the file, with the same fields", async () => {
    const answers = () =>
      scripted(
        { kind: "invoice" },
        {
          data: INVOICE,
          confidence: Object.keys(INVOICE).map((field) => ({
            field,
            score: 0.95,
          })),
        },
      );
    const typed = answers();
    const scan = answers();

    const fromText = await ingest(
      {
        kind: "file",
        data: textPdf([
          [
            "INVOICE INV-4471 from Acme Supplies Co.",
            "Issued 2026-12-01, due 2026-12-31, Net 30",
            "Total USD 1,551.35",
          ],
        ]),
        mediaType: "application/pdf",
      },
      "invoice-typed.pdf",
      typed.model,
    );
    const fromFile = await ingest(
      { kind: "file", data: scanPdf(1), mediaType: "application/pdf" },
      "invoice-scan.pdf",
      scan.model,
    );

    // Both routed, classified and extracted in 2 calls each, no more.
    expect([typed.calls(), scan.calls()]).toEqual([2, 2]);
    for (const prompt of typed.prompts) {
      expect(prompt).toContain("Page 1\\nINVOICE INV-4471");
      expect(prompt).not.toContain('"type":"file"');
    }
    for (const prompt of scan.prompts) {
      expect(prompt).toContain('"mediaType":"application/pdf"');
      expect(prompt).not.toContain("Page 1");
    }
    expect(fromText.document).toMatchObject({ path: "text", data: INVOICE });
    expect(fromFile.document).toMatchObject({ path: "file", data: INVOICE });
    expect(fromFile.request.title).toBe(fromText.request.title);
    expect(await listDocuments(fromText.request.id)).toEqual([
      fromText.document,
    ]);
  });

  it("files a PDF pdf.js can't read from the file, never failing on it", async () => {
    const { model, prompts } = scripted(
      { kind: "invoice" },
      { data: INVOICE, confidence: [] },
    );

    const { document } = await ingest(
      {
        kind: "file",
        data: new TextEncoder().encode("%PDF-1.7 broken invoice"),
        mediaType: "application/pdf",
      },
      "broken.pdf",
      model,
    );

    expect(document.path).toBe("file");
    expect(prompts[0]).toContain('"mediaType":"application/pdf"');
  });

  it("files a Word contract whose governing law was changed from Delaware to California with California as its law, keeping both changes", async () => {
    const contract: Contract = {
      title: "Supply Agreement",
      parties: [
        { name: "Acme Supplies Co.", role: "Supplier" },
        { name: "Fieldstone Supply", role: "Customer" },
      ],
      effectiveDate: "2027-01-01",
      endDate: null,
      renewal: null,
      obligations: [],
      terminationNotice: "30 days' written notice",
      terminationCauses: [],
      governingLaw: "California",
      changes: [
        { kind: "deletion", text: "Delaware" },
        { kind: "insertion", text: "California" },
      ],
    };
    const { model, calls, prompts } = scripted(
      { kind: "contract" },
      // A reply that copies the marks is refused and corrected, never stored.
      {
        data: { ...contract, governingLaw: "[-Delaware-][+California+]" },
        confidence: [],
      },
      { data: contract, confidence: [] },
    );
    const word = docxFrom(
      [
        "SUPPLY AGREEMENT",
        "Supplier | Acme Supplies Co.",
        "Customer | Fieldstone Supply",
        "This Agreement is governed by the laws of [-Delaware-][+California+].",
      ],
      "A. Reviewer",
    );

    const { request, document } = await ingest(
      { kind: "file", data: word, mediaType: DOCX },
      "supply-agreement.docx",
      model,
    );

    // The model read the text with the change in its place, and the table's rows.
    expect(prompts[0]).toContain(
      "governed by the laws of [-Delaware-][+California+].",
    );
    expect(prompts[0]).toContain("Supplier | Acme Supplies Co.");
    expect(prompts[2]).toContain("still carries a change mark");
    expect(calls()).toBe(3);
    expect(document).toMatchObject({
      type: "contract",
      path: "text",
      data: contract,
    });
    expect(request).toMatchObject({
      title:
        "Contract: Supply Agreement with Acme Supplies Co., Fieldstone Supply",
      team: "operations",
    });
    expect(request.details).toContain("Governing law: California.");
  });

  it("stores no contract whose law the model keeps writing with its change marks", async () => {
    const marked = {
      data: {
        title: "Supply Agreement",
        parties: [],
        effectiveDate: null,
        endDate: null,
        renewal: null,
        obligations: [],
        terminationNotice: null,
        terminationCauses: [],
        governingLaw: "[-Delaware-][+California+]",
        changes: [],
      },
      confidence: [],
    };
    const { model } = scripted({ kind: "contract" }, marked, marked, marked);

    await expect(
      ingest(
        {
          kind: "file",
          data: docxFrom(["Governed by [-Delaware-][+California+] law."], "A"),
          mediaType: DOCX,
        },
        "contract.docx",
        model,
      ),
    ).rejects.toThrow(ExtractError);
    expect(await listRequests()).toEqual([]);
  });

  it("stores nothing when the model can't say what the document is", async () => {
    const { model } = scripted({ kind: "recipe" });

    await expect(
      ingest({ kind: "text", text: "x" }, "x.txt", model),
    ).rejects.toThrow(ExtractError);
    expect(await listRequests()).toEqual([]);
  });
});
