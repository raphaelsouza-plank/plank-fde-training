import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { track } from "@/lib/analytics";
import { CHAT_REQUESTS_PER_HOUR } from "@/lib/chat-access";
import { query } from "@/lib/db";
import { listDocuments } from "@/lib/documents";
import { ACCEPTED_LIST, DOCX } from "@/lib/files";
import { docx, zip } from "@/lib/office-build";
import { listRequests } from "@/lib/requests";

import { maxDuration, POST } from "./route";
import { ErrorResponseSchema, PostResponseSchema } from "./types";

// Signed in as an admin: src/lib/protected.test.ts checks the refusals.
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  authorized: (await import("@/lib/fixtures/signed-in")).authorized,
}));

// The real ingest, extraction and database; only the model is the SDK's fake.
const model = vi.hoisted(() => ({
  replies: [] as unknown[],
  prompts: [] as unknown[],
}));
vi.mock("@/lib/routing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/routing")>();
  const { MockLanguageModelV4: Mock } = await import("ai/test");
  return {
    ...actual,
    modelFor: () =>
      new Mock({
        doGenerate: async ({ prompt }) => {
          model.prompts.push(prompt);
          return {
            content: [
              { type: "text", text: JSON.stringify(model.replies.shift()) },
            ],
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
      }),
  };
});
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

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

/** The model's two answers for an invoice: the kind, then the record. */
function invoiceReplies() {
  return [
    { kind: "invoice" },
    {
      data: INVOICE,
      confidence: Object.keys(INVOICE).map((field) => ({
        field,
        score: field === "terms" ? 0.4 : 0.95,
      })),
    },
  ];
}

/** Posts JSON, with no Authorization header. */
function postJson(body: unknown) {
  return POST(
    new Request("http://localhost/api/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

/** Posts a file under `document` as multipart form data. */
function postFile(file: File) {
  const form = new FormData();
  form.set("document", file);
  return POST(
    new Request("http://localhost/api/documents", {
      method: "POST",
      body: form,
    }),
  );
}

beforeEach(async () => {
  await query("DELETE FROM documents");
  await query("DELETE FROM requests");
  await query("DELETE FROM chat_requests");
  model.replies = invoiceReplies();
  model.prompts = [];
  vi.mocked(track).mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function invalidBody(response: Response) {
  expect(response.status).toBe(400);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  return ErrorResponseSchema.parse(await response.json());
}

describe("POST /api/documents", () => {
  it("files a request from text and answers 201 with the request and the document", async () => {
    const response = await postJson({
      text: "INVOICE INV-4471\nAcme Supplies Co.\nTotal due: USD 1,551.35",
    });

    expect(response.status).toBe(201);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const { request, document } = PostResponseSchema.parse(
      await response.json(),
    );
    expect(request).toMatchObject({
      title: "Pay Acme Supplies Co. invoice INV-4471, USD 1,551.35",
      team: "finance",
      status: "open",
    });
    expect(document).toMatchObject({
      requestId: request.id,
      type: "invoice",
      name: "Text",
      data: INVOICE,
      review: ["terms"],
    });
    expect((await listRequests()).map((stored) => stored.id)).toEqual([
      request.id,
    ]);
    expect(await listDocuments(request.id)).toHaveLength(1);
    expect(track).toHaveBeenCalledExactlyOnceWith("request_submitted", {
      requestId: request.id,
      team: "finance",
      priority: "medium",
      channel: "document",
    });
  });

  it("files a request from a PDF sent as form data, whose bytes reach the model as a file", async () => {
    const response = await postFile(
      new File(["%PDF-1.7 fake"], "invoice-6.pdf", { type: "application/pdf" }),
    );

    expect(response.status).toBe(201);
    const { document } = PostResponseSchema.parse(await response.json());
    expect(document.name).toBe("invoice-6.pdf");
    expect(JSON.stringify(model.prompts[0])).toContain(
      '"mediaType":"application/pdf"',
    );
  });

  it("counts 2 turns of the hourly budget, one per model call", async () => {
    await postJson({ text: "Invoice INV-4471" });

    const [row] = await query(
      "SELECT count(*)::int AS count FROM chat_requests",
    );
    expect(row).toEqual({ count: 2 });
  });

  it("answers 400 for a body that isn't JSON, before the model", async () => {
    const body = await invalidBody(await postJson("{ text: "));

    expect(body.issues[0]!.code).toBe("invalid_json");
    expect(model.prompts).toHaveLength(0);
  });

  it("answers 400 for a body with neither text nor url", async () => {
    const body = await invalidBody(await postJson({ message: "hi" }));

    expect(body.error).toBe("Invalid request");
    expect(body.issues.length).toBeGreaterThan(0);
    expect(model.prompts).toHaveLength(0);
  });

  it("answers 400 for empty text, naming the field", async () => {
    const body = await invalidBody(await postJson({ text: "   " }));

    expect(JSON.stringify(body.issues)).toContain("text");
  });

  it("answers 400 for a URL that isn't http or https, or isn't public", async () => {
    const ftp = await invalidBody(
      await postJson({ url: "ftp://example.com/a" }),
    );
    expect(JSON.stringify(ftp.issues)).toContain("url");

    const local = await invalidBody(
      await postJson({ url: "http://127.0.0.1/admin" }),
    );
    expect(local.issues[0]).toMatchObject({
      code: "invalid_url",
      path: ["url"],
    });
    expect(model.prompts).toHaveLength(0);
  });

  it("answers 400 for a file of another type, or none under document", async () => {
    const text = await invalidBody(
      await postFile(new File(["hello"], "notes.txt", { type: "text/plain" })),
    );
    expect(text.issues[0]).toMatchObject({
      code: "invalid_value",
      path: ["document"],
    });

    const form = new FormData();
    form.set("file", new File(["x"], "a.pdf", { type: "application/pdf" }));
    const missing = await invalidBody(
      await POST(
        new Request("http://localhost/api/documents", {
          method: "POST",
          body: form,
        }),
      ),
    );
    expect(missing.issues[0]!.path).toEqual(["document"]);
    expect(model.prompts).toHaveLength(0);
  });

  it("reads a PDF named .png and sent as image/png as a PDF, by its bytes", async () => {
    const response = await postFile(
      new File(["%PDF-1.7 fake"], "invoice-6.png", { type: "image/png" }),
    );

    expect(response.status).toBe(201);
    expect(JSON.stringify(model.prompts[0])).toContain(
      '"mediaType":"application/pdf"',
    );
  });

  it("files a request from a Word document, whose text reaches the model", async () => {
    const response = await postFile(
      new File(
        [docx(["Invoice INV-4471 from Acme Supplies Co."])],
        "invoice.pdf",
        {
          type: "application/pdf",
        },
      ),
    );

    expect(response.status).toBe(201);
    const prompt = JSON.stringify(model.prompts[0]);
    expect(prompt).toContain("Invoice INV-4471 from Acme Supplies Co.");
    expect(prompt).not.toContain('"type":"file"');
  });

  it("answers 400 listing the accepted formats for text named .docx, a presentation or a broken zip, before the model or the budget", async () => {
    const pptx = zip([{ name: "ppt/presentation.xml", data: "<p/>" }]);
    const cases: [File, string][] = [
      [
        new File(["just some notes"], "notes.docx", { type: DOCX }),
        "This one is none of them.",
      ],
      [new File([pptx], "deck.pptx"), "This one is a PowerPoint presentation."],
      // PK\3\4 and nothing a zip reader can read: an unknown format, not a 500.
      [
        new File(["PK\u0003\u0004 broken archive"], "broken.docx", {
          type: DOCX,
        }),
        "This one is none of them.",
      ],
    ];
    for (const [file, what] of cases) {
      const response = await postFile(file);
      expect(response.status).toBe(400);
      const body = ErrorResponseSchema.parse(await response.json());
      expect(body.issues[0]).toMatchObject({
        code: "invalid_value",
        path: ["document"],
        message: `Upload ${ACCEPTED_LIST}. ${what}`,
      });
    }
    expect(model.prompts).toHaveLength(0);
    const [turns] = await query(
      "SELECT count(*)::int AS count FROM chat_requests",
    );
    expect(turns).toEqual({ count: 0 });
    const [stored] = await query(
      "SELECT count(*)::int AS count FROM documents",
    );
    expect(stored).toEqual({ count: 0 });
  });

  it("answers 400 for a Word document whose text can't be unpacked, before the model or the budget", async () => {
    const broken = zip([
      {
        name: "word/document.xml",
        data: "x",
        packed: new Uint8Array([0xff, 0xff]),
      },
    ]);
    const response = await postFile(new File([broken], "invoice.docx"));

    expect(response.status).toBe(400);
    const body = ErrorResponseSchema.parse(await response.json());
    expect(body.issues[0]!.message).toMatch(
      /^The file looks like a Word document \(\.docx\) but can't be read/,
    );
    expect(model.prompts).toHaveLength(0);
    const [turns] = await query(
      "SELECT count(*)::int AS count FROM chat_requests",
    );
    expect(turns).toEqual({ count: 0 });
  });

  it("files from a caller with no Authorization header, on a deployment too", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "production");
    expect(
      (await postJson({ text: "Invoice INV-1 for 120 dollars" })).status,
    ).toBe(201);
  });

  it("doesn't count a refused body: a 400 takes no turn", async () => {
    expect((await postJson("{")).status).toBe(400);
    const [row] = await query(
      "SELECT count(*)::int AS count FROM chat_requests",
    );
    expect(row).toEqual({ count: 0 });
  });

  it("answers 429 when fewer than 2 turns are left this hour, before the model", async () => {
    for (let turn = 0; turn < CHAT_REQUESTS_PER_HOUR - 1; turn += 1) {
      await query("INSERT INTO chat_requests (ip) VALUES ($1)", ["unknown"]);
    }

    const response = await postJson({ text: "Invoice INV-4471" });

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBeTruthy();
    expect(model.prompts).toHaveLength(0);
  });

  it("answers 502 and stores nothing when the model can't say what the document is", async () => {
    model.replies = [{ kind: "recipe" }];

    const response = await postJson({ text: "x" });

    expect(response.status).toBe(502);
    ErrorResponseSchema.parse(await response.json());
    expect(await listRequests()).toEqual([]);
  });

  it("still answers 201 when analytics fails after the request is filed", async () => {
    vi.mocked(track).mockRejectedValueOnce(new Error("PostHog is down"));

    const response = await postJson({ text: "Invoice INV-4471" });

    expect(response.status).toBe(201);
    expect(await listRequests()).toHaveLength(1);
  });

  it("gives itself 120 seconds", () => {
    expect(maxDuration).toBe(120);
  });
});
