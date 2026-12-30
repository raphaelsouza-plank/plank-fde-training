import { InngestTestEngine, mockCtx } from "@inngest/test";
import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { listDocuments } from "@/lib/documents";
import { getItem, receive } from "@/lib/inbox";
import { listNotifications } from "@/lib/notify";
import { textPdf } from "@/lib/fixtures/pdf";
import { getRequest, listRequests } from "@/lib/requests";

import {
  corrected,
  documentApproval,
  REVIEW_TIMEOUT,
} from "./document-approval";
import { documentReviewed } from "./events";

// The small model, for the run that calls the real classify and extract steps.
const model = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/routing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/routing")>()),
  modelFor: () => model.current,
}));

beforeEach(async () => {
  await query("DELETE FROM documents");
  await query("DELETE FROM inbox");
  await query("DELETE FROM notifications");
  await query("DELETE FROM requests");
  model.current = null;
});

const INVOICE = {
  vendor: "Acme Supplies Co.",
  vendorEmail: null,
  vendorPhone: null,
  number: "INV-4471",
  issueDate: "2026-12-01",
  dueDate: "2026-12-31",
  currency: "USD",
  lines: [],
  subtotal: 1436.44,
  tax: 114.91,
  total: 1551.35,
  terms: "Net 30",
};

const sure = Object.fromEntries(
  Object.keys(INVOICE).map((field) => [field, 0.95]),
);

/** A PDF in the inbox, sent by Dana: one pdf.js can't read, unless `bytes` are given. */
async function received(
  bytes: Uint8Array = new TextEncoder().encode("%PDF-1.7 fake invoice"),
) {
  return receive({
    name: "invoice-6.pdf",
    mediaType: "application/pdf",
    bytes,
    uploadedBy: "dana@acme.example",
  });
}

/** The model's steps mocked by id: classify says invoice, extract gives the record. */
function modelSteps(review: string[], record = INVOICE) {
  const confidence = {
    ...sure,
    ...Object.fromEntries(review.map((f) => [f, 0.4])),
  };
  return [
    { id: "classify", handler: () => "invoice" },
    { id: "extract", handler: () => ({ record, confidence, review }) },
  ];
}

/** The run's engine, with step.waitForEvent replaced by a stub answering `answer`. */
function answering(answer: unknown) {
  return new InngestTestEngine({
    function: documentApproval,
    transformCtx: (raw) => {
      const ctx = mockCtx(raw);
      // A mocked waitForEvent step fails inngest 4's event validation in
      // @inngest/test 1.0.0, so the step tool itself is replaced.
      ctx.step.waitForEvent = vi.fn(() => Promise.resolve(answer)) as never;
      return ctx;
    },
  });
}

/** The run's trigger: the document/received event for inbox item `id`. */
function receivedEvent(id: string): [{ name: string; data: { id: string } }] {
  return [{ name: "document/received", data: { id } }];
}

describe("document-approval", () => {
  it("files a confident extraction without a review and tells the uploader", async () => {
    const item = await received();
    const t = new InngestTestEngine({ function: documentApproval });

    const { result } = await t.execute({
      events: receivedEvent(item.id),
      steps: modelSteps([]),
    });

    const [request] = await listRequests();
    expect(result).toEqual({
      id: item.id,
      status: "stored",
      requestId: request!.id,
    });
    expect(request).toMatchObject({
      title: "Pay Acme Supplies Co. invoice INV-4471, USD 1,551.35",
      team: "finance",
    });
    expect(await getItem(item.id)).toMatchObject({
      status: "stored",
      requestId: request!.id,
      record: INVOICE,
    });
    // The extract step is mocked as a run from before the two paths remembers it, with
    // no path: the document's path is unknown, not guessed.
    expect(await listDocuments(request!.id)).toMatchObject([
      { name: "invoice-6.pdf", type: "invoice", data: INVOICE, path: null },
    ]);
    expect(await listNotifications("dana@acme.example")).toMatchObject([
      {
        message:
          'Filed "Pay Acme Supplies Co. invoice INV-4471, USD 1,551.35" for Finance.',
        link: `/requests/${request!.id}`,
      },
    ]);
    expect(await listNotifications("finance-reviewers")).toEqual([]);
  });

  it("pauses a doubtful extraction for review, tells the reviewers, then files the approval's corrections", async () => {
    const item = await received();
    const t = new InngestTestEngine({ function: documentApproval });

    // The real tool: the wait is asked for this document's review, for 3 days.
    const paused = await t.executeStep("review", {
      events: receivedEvent(item.id),
      steps: modelSteps(["total", "dueDate"]),
    });
    expect(paused.ctx.step.waitForEvent).toHaveBeenCalledWith("review", {
      event: documentReviewed,
      match: "data.id",
      timeout: "3d",
    });
    expect(REVIEW_TIMEOUT).toBe("3d");

    // A wait that holds its answer back: while it waits, the row awaits review and
    // the reviewers know which fields to check; nothing is filed yet.
    let answer!: (review: unknown) => void;
    const run = answering(
      new Promise((resolve) => {
        answer = resolve;
      }),
    ).execute({
      events: receivedEvent(item.id),
      steps: modelSteps(["total", "dueDate"]),
    });
    await vi.waitFor(async () =>
      expect((await getItem(item.id))?.status).toBe("awaiting_review"),
    );
    expect(await listNotifications("finance-reviewers")).toMatchObject([
      {
        message:
          'Check total, dueDate on "invoice-6.pdf", then approve or reject it.',
        link: `/admin/inbox#${item.id}`,
      },
    ]);
    expect(await listRequests()).toEqual([]);

    answer({
      name: "document/reviewed",
      data: {
        id: item.id,
        decision: "approved",
        corrected: { total: 1651.35, dueDate: "2027-01-05" },
      },
    });
    const { result } = await run;

    const [request] = await listRequests();
    expect(result).toEqual({
      id: item.id,
      status: "stored",
      requestId: request!.id,
    });
    expect(request!.title).toBe(
      "Pay Acme Supplies Co. invoice INV-4471, USD 1,651.35",
    );
    expect(request!.details).toContain("Due 2027-01-05.");
    expect((await getItem(item.id))?.record).toMatchObject({
      total: 1651.35,
      dueDate: "2027-01-05",
    });
  });

  it("fails at once, filing nothing, when the approval's corrections don't fit the kind", async () => {
    const item = await received();

    const run = answering({
      name: "document/reviewed",
      data: {
        id: item.id,
        decision: "approved",
        corrected: { total: "a lot" },
      },
    }).execute({
      events: receivedEvent(item.id),
      steps: modelSteps(["total"]),
    });

    const { error } = await run;
    expect(JSON.stringify(error)).toMatch(/NonRetriableError/);
    expect(JSON.stringify(error)).toMatch(
      /corrections don't fit the invoice schema/,
    );
    expect(await listRequests()).toEqual([]);
  });

  it("fails without retries when its inbox row is gone", async () => {
    const t = new InngestTestEngine({ function: documentApproval });

    const { error } = await t.execute({
      events: receivedEvent("5b1f0f7e-0000-4000-8000-0000000000ff"),
    });

    expect(JSON.stringify(error)).toMatch(/NonRetriableError/);
    expect(JSON.stringify(error)).toMatch(/There is no inbox item/);
  });

  it("drops corrected fields the kind doesn't have", () => {
    expect(corrected("invoice", INVOICE, { total: 10, isAdmin: true })).toEqual(
      { ...INVOICE, total: 10 },
    );
  });

  it("takes an invoice extracted before it had a vendor email and phone, as null", () => {
    const older = Object.fromEntries(
      Object.entries(INVOICE).filter(
        ([field]) =>
          !field.startsWith("vendorE") && !field.startsWith("vendorP"),
      ),
    );
    expect(corrected("invoice", older, { total: 10 })).toEqual({
      ...INVOICE,
      total: 10,
    });
  });

  it("ends a rejection and a review that never came without a request", async () => {
    const rejected = await received();
    const { result: rejection } = await answering({
      name: "document/reviewed",
      data: { id: rejected.id, decision: "rejected", corrected: {} },
    }).execute({
      events: receivedEvent(rejected.id),
      steps: modelSteps(["total"]),
    });

    const expired = await received();
    const { result: timeout } = await answering(null).execute({
      events: receivedEvent(expired.id),
      steps: modelSteps(["total"]),
    });

    expect(rejection).toEqual({ id: rejected.id, status: "rejected" });
    expect(timeout).toEqual({ id: expired.id, status: "expired" });
    expect(await listRequests()).toEqual([]);
    expect((await getItem(rejected.id))?.status).toBe("rejected");
    expect((await getItem(expired.id))?.status).toBe("expired");
    expect(
      (await listNotifications("dana@acme.example")).map((n) => n.message),
    ).toEqual([
      'A reviewer rejected "invoice-6.pdf", so no request was filed.',
      'Nobody reviewed "invoice-6.pdf" within 3 days, so no request was filed.',
    ]);
  });

  it("runs the real classify and extract on a scripted model, writing what they found to the row", async () => {
    const replies = [
      { kind: "invoice" },
      {
        data: INVOICE,
        confidence: Object.keys(INVOICE).map((field) => ({
          field,
          score: 0.95,
        })),
      },
    ];
    const prompts: unknown[] = [];
    model.current = new MockLanguageModelV4({
      doGenerate: async ({ prompt }) => {
        prompts.push(prompt);
        return {
          content: [{ type: "text", text: JSON.stringify(replies.shift()) }],
          finishReason: { unified: "stop", raw: undefined },
          usage: {
            inputTokens: {
              total: 10,
              noCache: 10,
              cacheRead: undefined,
              cacheWrite: undefined,
            },
            outputTokens: { total: 20, text: 20, reasoning: undefined },
          },
          warnings: [],
        };
      },
    });
    const item = await received();
    const t = new InngestTestEngine({ function: documentApproval });

    const { result } = await t.execute({ events: receivedEvent(item.id) });

    expect(prompts).toHaveLength(2);
    // The file's bytes reached the model as a PDF, read from the inbox row.
    expect(JSON.stringify(prompts[0])).toContain(
      '"mediaType":"application/pdf"',
    );
    const row = await getItem(item.id);
    expect(row).toMatchObject({
      status: "stored",
      kind: "invoice",
      record: INVOICE,
      review: [],
    });
    expect(row!.confidence).toMatchObject({ vendor: 0.95, total: 0.95 });
    expect(result).toEqual({
      id: item.id,
      status: "stored",
      requestId: row!.requestId,
    });
    expect(await getRequest(row!.requestId!)).toMatchObject({
      team: "finance",
    });
    expect(await listDocuments(row!.requestId!)).toMatchObject([
      { path: "file" },
    ]);
  });

  it("reads a typed PDF from its text in both steps, and stores that path", async () => {
    const replies = [
      { kind: "invoice" },
      {
        data: INVOICE,
        confidence: Object.keys(INVOICE).map((field) => ({
          field,
          score: 0.95,
        })),
      },
    ];
    const prompts: string[] = [];
    model.current = new MockLanguageModelV4({
      doGenerate: async ({ prompt }) => {
        prompts.push(JSON.stringify(prompt));
        return {
          content: [{ type: "text", text: JSON.stringify(replies.shift()) }],
          finishReason: { unified: "stop", raw: undefined },
          usage: {
            inputTokens: {
              total: 10,
              noCache: 10,
              cacheRead: undefined,
              cacheWrite: undefined,
            },
            outputTokens: { total: 20, text: 20, reasoning: undefined },
          },
          warnings: [],
        };
      },
    });
    const item = await received(
      textPdf([
        [
          "INVOICE INV-4471 from Acme Supplies Co.",
          "Issued 2026-12-01, due 2026-12-31, Net 30",
          "Total USD 1,551.35",
        ],
      ]),
    );
    const t = new InngestTestEngine({ function: documentApproval });

    await t.execute({ events: receivedEvent(item.id) });

    expect(prompts).toHaveLength(2);
    for (const prompt of prompts) {
      expect(prompt).toContain("Page 1\\nINVOICE INV-4471");
      expect(prompt).not.toContain('"type":"file"');
    }
    const row = await getItem(item.id);
    expect(row).toMatchObject({ status: "stored" });
    expect(await listDocuments(row!.requestId!)).toMatchObject([
      { path: "text", data: INVOICE },
    ]);
  });
});

describe("an invoice the rules flag", () => {
  it("waits for review with flags on its review list, then saves the flag and keeps the vendor as a contact", async () => {
    await query("DELETE FROM contacts");
    const big = {
      ...INVOICE,
      vendorEmail: "Billing@Acme-Supplies.com",
      total: 6200,
    };
    const replies = [
      { kind: "invoice" },
      {
        data: big,
        confidence: Object.keys(big).map((field) => ({ field, score: 0.95 })),
      },
    ];
    model.current = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [{ type: "text", text: JSON.stringify(replies.shift()) }],
        finishReason: { unified: "stop", raw: undefined },
        usage: {
          inputTokens: {
            total: 10,
            noCache: 10,
            cacheRead: undefined,
            cacheWrite: undefined,
          },
          outputTokens: { total: 20, text: 20, reasoning: undefined },
        },
        warnings: [],
      }),
    });
    const item = await received();
    const flag = {
      team: "finance",
      reason: "An invoice over 5,000: the finance lead approves it.",
    };

    const { result } = await answering({
      data: { id: item.id, decision: "approved", corrected: {} },
    }).execute({ events: receivedEvent(item.id) });

    // Every field was sure, yet the flag sent it to the reviewers.
    expect(await listNotifications("finance-reviewers")).toMatchObject([
      { message: 'Check flags on "invoice-6.pdf", then approve or reject it.' },
    ]);
    const row = await getItem(item.id);
    expect(row).toMatchObject({ status: "stored", review: ["flags"] });
    expect(result).toMatchObject({ status: "stored" });
    expect(await listDocuments(row!.requestId!)).toMatchObject([
      { review: ["flags"], data: { total: 6200, flags: [flag] } },
    ]);
    expect(await query(`SELECT id, name, company FROM contacts`)).toEqual([
      {
        id: "document#billing@acme-supplies.com",
        name: "Acme Supplies Co.",
        company: "acme-supplies.com",
      },
    ]);
  });
});

describe("its failure handler", () => {
  it("marks the row failed with the error once the retries are spent", async () => {
    const item = await received();
    const onFailure = documentApproval.opts.onFailure as unknown as (ctx: {
      event: { data: { event: { data: { id: string } } } };
      error: Error;
    }) => Promise<unknown>;

    await onFailure({
      event: { data: { event: { data: { id: item.id } } } },
      error: new Error("The model is overloaded."),
    });

    expect(documentApproval.opts.retries).toBe(3);
    expect(await getItem(item.id)).toMatchObject({
      status: "failed",
      error: "The model is overloaded.",
    });
  });
});
