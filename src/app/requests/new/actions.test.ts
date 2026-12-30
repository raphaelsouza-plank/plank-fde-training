import { ACCEPTED_LIST, DOCX } from "@/lib/files";
import { xlsx } from "@/lib/fixtures/zip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { track } from "@/lib/analytics";
import { query } from "@/lib/db";

import { listDocuments } from "@/lib/documents";
import { createRequest, listRequests } from "@/lib/requests";

import {
  submitDocument,
  submitRequest,
  type RequestFormState,
} from "./actions";

// Signed in as an admin: src/lib/protected.test.ts checks the refusals.
vi.mock("@/lib/require-user", () => import("@/lib/fixtures/signed-in"));

// In Next.js, redirect() throws to end the action. Stand in with an error that
// carries the target, so the tests can see where the action redirected.
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
}));

// Analytics is tested on its own; here, only which events the action records.
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

// The real requests module, with createRequest a spy a test can make fail.
vi.mock("@/lib/requests", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/requests")>();
  return { ...actual, createRequest: vi.fn(actual.createRequest) };
});

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-real-ip": "203.0.113.7" }),
  // No visitor cookie: the calls are traced as api.
  cookies: async () => ({ get: () => undefined }),
}));

// The real ingest and database; only the model is the SDK's fake, answering in turn.
const model = vi.hoisted(() => ({
  replies: [] as unknown[],
  prompts: [] as unknown[],
  calls: 0,
  unavailable: false,
}));
vi.mock("@/lib/routing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/routing")>();
  const { MockLanguageModelV4 } = await import("ai/test");
  return {
    ...actual,
    modelFor: () => {
      if (model.unavailable) {
        throw new actual.ModelError("The web chat needs ANTHROPIC_API_KEY.");
      }
      return new MockLanguageModelV4({
        doGenerate: async ({ prompt }) => {
          model.calls += 1;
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
      });
    },
  };
});

const INITIAL: RequestFormState = {
  errors: {},
  values: { title: "", details: "", team: "", priority: "medium" },
};

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

beforeEach(async () => {
  await query("DELETE FROM documents");
  await query("DELETE FROM requests");
  await query("DELETE FROM chat_requests");
  model.replies = [];
  model.calls = 0;
  model.prompts = [];
  vi.mocked(track).mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("submitRequest", () => {
  it("stores a valid request and redirects to the list", async () => {
    await expect(
      submitRequest(
        INITIAL,
        form({
          title: "  Fix the login page ",
          details: "It times out.",
          team: "engineering",
          priority: "high",
        }),
      ),
    ).rejects.toThrow("redirect:/requests");

    expect(await listRequests()).toMatchObject([
      {
        title: "Fix the login page",
        details: "It times out.",
        team: "engineering",
        priority: "high",
      },
    ]);
  });

  it("uses the default priority when none is chosen", async () => {
    await expect(
      submitRequest(
        INITIAL,
        form({ title: "Fix the login page", team: "design", priority: "" }),
      ),
    ).rejects.toThrow("redirect:/requests");

    expect((await listRequests())[0]?.priority).toBe("medium");
  });

  it("returns field errors and the submitted values, and stores nothing", async () => {
    const state = await submitRequest(
      INITIAL,
      form({
        title: "   ",
        details: "Some details",
        team: "",
        priority: "low",
      }),
    );

    expect(state.errors).toEqual({
      title: ["Title is required."],
      team: ["Choose a team."],
    });
    expect(state.values).toEqual({
      title: "   ",
      details: "Some details",
      team: "",
      priority: "low",
    });
    expect(await listRequests()).toEqual([]);
  });

  it("rejects values outside the allowed teams and priorities", async () => {
    const state = await submitRequest(
      INITIAL,
      form({ title: "Fix it", team: "marketing", priority: "someday" }),
    );

    expect(state.errors).toEqual({
      team: ["Choose a team."],
      priority: ["Choose a priority."],
    });
  });

  it("treats missing fields as empty", async () => {
    const state = await submitRequest(INITIAL, new FormData());

    expect(Object.keys(state.errors).sort()).toEqual(["team", "title"]);
  });

  it("records request_submitted with the new request's id, team and priority", async () => {
    await expect(
      submitRequest(
        INITIAL,
        form({ title: "Fix the login page", team: "design", priority: "high" }),
      ),
    ).rejects.toThrow("redirect:/requests");

    const [request] = await listRequests();
    expect(track).toHaveBeenCalledExactlyOnceWith("request_submitted", {
      requestId: request!.id,
      team: "design",
      priority: "high",
    });
  });

  it("keeps what was typed and returns an error, without redirecting, when the request can't be saved", async () => {
    vi.mocked(createRequest).mockRejectedValueOnce(
      new Error("database is down"),
    );
    const values = {
      title: "Fix the login page",
      details: "It times out.",
      team: "engineering",
      priority: "high",
    };

    await expect(submitRequest(INITIAL, form(values))).resolves.toEqual({
      errors: {},
      values,
      formError: "The request couldn't be saved. Try again.",
    });
    expect(track).not.toHaveBeenCalled();
  });

  it("records nothing when the form is invalid", async () => {
    await submitRequest(INITIAL, form({ title: "", team: "" }));

    expect(track).not.toHaveBeenCalled();
  });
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

/** The form the page sends: the file under `document`. */
function documentForm(file: File | null) {
  const data = new FormData();
  if (file) data.set("document", file);
  return data;
}

const PDF = new File(["%PDF-1.7 fake"], "invoice-6.pdf", {
  type: "application/pdf",
});

describe("submitDocument", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("doesn't count a refused file: no turn taken and no model called", async () => {
    const text = new File(["hello"], "notes.txt", { type: "text/plain" });
    for (const file of [null, text]) {
      expect(
        (await submitDocument({ error: null }, documentForm(file))).error,
      ).toBeTruthy();
    }
    expect(model.calls).toBe(0);
    const [turns] = await query(
      "SELECT count(*)::int AS count FROM chat_requests WHERE ip = $1",
      ["203.0.113.7"],
    );
    expect(turns).toEqual({ count: 0 });
  });

  it("still lands on the filed request when analytics fails", async () => {
    vi.mocked(track).mockRejectedValueOnce(new Error("PostHog is down"));
    model.replies = [
      { kind: "invoice" },
      {
        data: INVOICE,
        confidence: Object.keys(INVOICE).map((field) => ({
          field,
          score: 0.9,
        })),
      },
    ];

    const redirected = await submitDocument(
      { error: null },
      documentForm(PDF),
    ).catch((error: Error) => error.message);

    const [request] = await listRequests();
    expect(redirected).toBe(`redirect:/requests/${request!.id}`);
  });

  it("files the PDF as a finance request, keeps its record, takes 2 turns and redirects to it", async () => {
    model.replies = [
      { kind: "invoice" },
      {
        data: INVOICE,
        confidence: Object.keys(INVOICE).map((field) => ({
          field,
          score: field === "terms" ? 0.4 : 0.95,
        })),
      },
    ];

    const redirected = await submitDocument(
      { error: null },
      documentForm(PDF),
    ).catch((error: Error) => error.message);

    const [request] = await listRequests();
    expect(redirected).toBe(`redirect:/requests/${request!.id}`);
    expect(request).toMatchObject({
      title: "Pay Acme Supplies Co. invoice INV-4471, USD 1,551.35",
      team: "finance",
    });
    expect(await listDocuments(request!.id)).toMatchObject([
      { name: "invoice-6.pdf", type: "invoice", review: ["terms"] },
    ]);
    expect(model.calls).toBe(2);
    const [turns] = await query(
      "SELECT count(*)::int AS count FROM chat_requests WHERE ip = $1",
      ["203.0.113.7"],
    );
    expect(turns).toEqual({ count: 2 });
    expect(track).toHaveBeenCalledWith("request_submitted", {
      requestId: request!.id,
      team: "finance",
      priority: "medium",
      channel: "document",
    });
  });

  it("reads a PDF named .png and sent as image/png as a PDF, and a workbook named .pdf as its cells", async () => {
    const invoice = () => [
      { kind: "invoice" },
      {
        data: INVOICE,
        confidence: Object.keys(INVOICE).map((field) => ({
          field,
          score: 0.95,
        })),
      },
    ];
    model.replies = invoice();
    await submitDocument(
      { error: null },
      documentForm(
        new File(["%PDF-1.7 fake"], "scan.png", { type: "image/png" }),
      ),
    ).catch(() => {});
    expect(JSON.stringify(model.prompts[0])).toContain(
      '"mediaType":"application/pdf"',
    );

    model.replies = invoice();
    await submitDocument(
      { error: null },
      documentForm(
        new File(
          [
            xlsx([
              [
                ["Vendor", "Total"],
                ["Acme Supplies Co.", "1551.35"],
              ],
            ]),
          ],
          "sheet.pdf",
          {
            type: "application/pdf",
          },
        ),
      ),
    ).catch(() => {});
    expect(JSON.stringify(model.prompts[2])).toContain(
      "Acme Supplies Co.\\t1551.35",
    );
    expect(await listRequests()).toHaveLength(2);
  });

  it("refuses a text file named .docx before a turn, a model call or a stored request", async () => {
    const state = await submitDocument(
      { error: null },
      documentForm(new File(["just notes"], "notes.docx", { type: DOCX })),
    );

    expect(state.error).toBe(
      `Upload ${ACCEPTED_LIST}. This one is none of them.`,
    );
    expect(model.calls).toBe(0);
    const [turns] = await query(
      "SELECT count(*)::int AS count FROM chat_requests",
    );
    expect(turns).toEqual({ count: 0 });
    expect(await listRequests()).toEqual([]);
  });

  it("refuses another type of file before a turn or a model call", async () => {
    const state = await submitDocument(
      { error: null },
      documentForm(new File(["hi"], "notes.txt", { type: "text/plain" })),
    );

    expect(state.error).toBe(
      `Upload ${ACCEPTED_LIST}. This one is none of them.`,
    );
    expect(model.calls).toBe(0);
    expect(await listRequests()).toEqual([]);
  });

  it("asks for a file when none was chosen", async () => {
    const state = await submitDocument({ error: null }, documentForm(null));

    expect(state.error).toBe(`Choose the document: ${ACCEPTED_LIST}.`);
  });

  it("answers with an error and stores nothing when the model can't read the document", async () => {
    model.replies = [{ kind: "recipe" }];

    const state = await submitDocument({ error: null }, documentForm(PDF));

    expect(state.error).toMatch(/couldn't read that document/);
    expect(await listRequests()).toEqual([]);
  });

  it("takes no turn when no model can read documents", async () => {
    model.unavailable = true;
    try {
      const state = await submitDocument({ error: null }, documentForm(PDF));
      expect(state.error).toMatch(/can't read documents right now/);
    } finally {
      model.unavailable = false;
    }
    const [turns] = await query(
      "SELECT count(*)::int AS count FROM chat_requests",
    );
    expect(turns).toEqual({ count: 0 });
  });

  it("answers with the limit when fewer than 2 turns are left this hour", async () => {
    for (let turn = 0; turn < 9; turn += 1) {
      await query("INSERT INTO chat_requests (ip) VALUES ($1)", [
        "203.0.113.7",
      ]);
    }

    const state = await submitDocument({ error: null }, documentForm(PDF));

    expect(state.error).toMatch(/takes 2 of your 10 hourly turns/);
    expect(model.calls).toBe(0);
  });
});
