import { beforeEach, describe, expect, it } from "vitest";

import { applySchema, query } from "./db";
import { keepContact, saveDocument, type DocumentRecord } from "./documents";
import { anthropic } from "./providers";
import { createRequest } from "./requests";
import { asOwner } from "./fixtures/owner";
import { SCHEMA } from "./schema";
import { Session } from "./session";
import { toolsFor } from "./tools";

const DANA = { role: "employee", noteOwner: "dana" } as const;
import {
  findContacts,
  fromDocument,
  fromIssue,
  fromLogin,
  fromRequest,
  upsertContact,
  upsertTicket,
  type NewTicket,
} from "./unified";

// The unit project runs against an in-memory database; every test starts empty.
beforeEach(async () => {
  await query("DELETE FROM tickets");
  await query("DELETE FROM contacts");
  await query("DELETE FROM requests");
});

const REPO = { owner: "acme", repo: "tickets" };

const tickets = () =>
  query(`SELECT id, team, applied, title, updated_at FROM tickets ORDER BY id`);
const contacts = () =>
  query(
    `SELECT id, source, name, email, phone, company FROM contacts ORDER BY id`,
  );

const INVOICE = {
  vendor: "Lumen Supply",
  vendorEmail: "Billing@Lumen-Supply.com",
  vendorPhone: "(555) 123-4567",
  number: "L-88",
  issueDate: null,
  dueDate: null,
  currency: "USD",
  lines: [],
  subtotal: null,
  tax: null,
  total: 6200,
  terms: null,
};

describe("fromIssue", () => {
  it("maps list_issues' shape and issue_read's get shape to the same ticket", () => {
    const listed = fromIssue(REPO, {
      number: 164,
      title: "Printer jams",
      body: "Floor 2",
      state: "OPEN",
      updated_at: "2026-12-20T10:00:00Z",
      labels: ["hardware"],
      assignees: ["jane"],
    });
    const delivered = fromIssue(REPO, {
      number: 164,
      title: "Printer jams",
      body: "Floor 2",
      state: "open",
      updated_at: "2026-12-20T10:00:00Z",
      labels: [{ name: "hardware" }],
      assignees: [{ login: "jane" }],
    });
    expect(listed).toEqual(delivered);
    expect(listed).toMatchObject({
      id: "github#164",
      source: "github",
      key: "164",
      assignee: "jane",
      labels: ["hardware"],
      link: "https://github.com/acme/tickets/issues/164",
      team: null,
    });
  });

  it("takes an issue whose empty labels and assignees are left out", () => {
    expect(
      fromIssue(REPO, {
        number: 3,
        title: "Lights",
        state: "closed",
        updated_at: "2026-12-20T10:00:00Z",
      }),
    ).toMatchObject({ body: "", labels: [], assignee: null, state: "closed" });
  });
});

describe("fromRequest", () => {
  it("maps a request with its team, so no rule routes it", async () => {
    // "Pay the invoice" would match the finance routing rule, had it no team.
    const request = await createRequest({
      title: "Pay the invoice for the new laptops",
      team: "operations",
      priority: "high",
    });
    expect(fromRequest(request)).toMatchObject({
      id: `workbot#${request.id}`,
      source: "workbot",
      team: "operations",
      priority: "high",
      state: "open",
    });
    expect(await tickets()).toMatchObject([
      { id: `workbot#${request.id}`, team: "operations", applied: [] },
    ]);
  });
});

describe("a document's contact", () => {
  it("is a write of its own, after the document's: saving keeps none, keepContact keeps it", async () => {
    const request = await createRequest({
      title: "Pay Lumen",
      team: "finance",
      priority: "low",
    });
    const saved = await saveDocument({
      requestId: request.id,
      type: "invoice",
      name: "invoice.pdf",
      data: INVOICE,
      confidence: {},
      review: [],
      path: "file",
    });
    expect(await contacts()).toEqual([]);

    await keepContact(saved);

    expect((await contacts()).map((c) => c.id)).toEqual([
      "document#billing@lumen-supply.com",
    ]);
  });
});

describe("fromDocument", () => {
  it("maps an invoice's vendor, an email's sender and a letter's writer, keyed by the lower-cased email", () => {
    expect(fromDocument({ type: "invoice", data: INVOICE })).toEqual({
      id: "document#billing@lumen-supply.com",
      source: "document",
      name: "Lumen Supply",
      email: "billing@lumen-supply.com",
      phone: "(555) 123-4567",
      company: null,
    });
    expect(
      fromDocument({
        type: "email",
        data: {
          from: '"Dana Reyes" <Dana@Acme.example>',
          to: [],
          subject: null,
          intent: "question",
          actions: [],
          urgency: "low",
        },
      }),
    ).toMatchObject({
      id: "document#dana@acme.example",
      name: "Dana Reyes",
    });
    expect(
      fromDocument({
        type: "letter",
        data: {
          from: "Jordan Blake, Blake & Co (jordan@blake.co)",
          to: null,
          date: null,
          subject: null,
          summary: "A lease.",
          fields: [],
          requested: [],
        },
      }),
    ).toMatchObject({
      id: "document#jordan@blake.co",
      name: "Jordan Blake, Blake & Co",
    });
  });

  it("keys an email by the address in angle brackets, never one in the display name", () => {
    expect(
      fromDocument({
        type: "email",
        data: {
          from: '"ceo@victim.com" <Attacker@Evil.com>',
          to: [],
          subject: null,
          intent: "update",
          actions: [],
          urgency: "low",
        },
      }),
    ).toMatchObject({
      id: "document#attacker@evil.com",
      email: "attacker@evil.com",
      name: "ceo@victim.com",
    });
  });

  it("maps a job posting, and a person with no email, to nothing", () => {
    expect(
      fromDocument({
        type: "job_posting",
        data: {
          title: "Buyer",
          company: "Acme",
          location: null,
          salary: null,
          requirements: [],
          responsibilities: [],
          workplace: null,
        },
      }),
    ).toBeNull();
    expect(
      fromDocument({
        type: "invoice",
        data: { ...INVOICE, vendorEmail: null },
      }),
    ).toBeNull();
    const letter = {
      type: "letter",
      data: { from: "Jordan Blake" },
    } as DocumentRecord;
    expect(fromDocument(letter)).toBeNull();
  });
});

describe("upsertContact", () => {
  it("keeps a contact seen twice as one row, filling only the fields it lacked", async () => {
    await upsertContact(fromDocument({ type: "invoice", data: INVOICE })!);
    await upsertContact({
      ...fromDocument({ type: "invoice", data: INVOICE })!,
      name: "Someone Else",
      // The rules would rewrite it, but the row keeps its phone: no change to log.
      phone: "555.999.0000",
      company: "other.example",
      email: "billing@lumen-supply.com",
    });
    expect(await contacts()).toEqual([
      {
        id: "document#billing@lumen-supply.com",
        source: "document",
        name: "Lumen Supply",
        email: "billing@lumen-supply.com",
        // The rules: the phone in E.164, the company from the email's domain.
        phone: "+15551234567",
        company: "lumen-supply.com",
      },
    ]);
    const [row] = await query<{ applied: { rule: string }[] }>(
      `SELECT applied FROM contacts`,
    );
    expect(row!.applied.map((change) => change.rule)).toEqual([
      "phone-e164",
      "company-from-email",
    ]);
  });

  it("fills a field the row lacked from a later sighting", async () => {
    const vendor = fromDocument({ type: "invoice", data: INVOICE })!;
    await upsertContact({ ...vendor, phone: null });
    await upsertContact(vendor);
    expect((await contacts())[0]).toMatchObject({ phone: "+15551234567" });
  });

  it("never merges a GitHub login with a document sender of the same name", async () => {
    await upsertContact(fromLogin("dana"));
    await upsertContact(
      fromDocument({
        type: "email",
        data: {
          from: "dana <dana@acme.example>",
          to: [],
          subject: null,
          intent: "update",
          actions: [],
          urgency: "low",
        },
      })!,
    );
    expect((await contacts()).map((c) => c.id)).toEqual([
      "document#dana@acme.example",
      "github#dana",
    ]);
  });
});

describe("upsertTicket", () => {
  const issue = (title: string, updated_at: string): NewTicket =>
    fromIssue(REPO, { number: 7, title, state: "open", updated_at });

  it("stores a ticket with the team the rules gave it, and the rule", async () => {
    expect(
      await upsertTicket(
        issue("Refund for order 88 is late", "2026-12-20T10:00:00Z"),
      ),
    ).toBe(true);
    expect(await tickets()).toMatchObject([
      {
        id: "github#7",
        team: "finance",
        applied: [
          { rule: "route-finance", field: "team", from: null, to: "finance" },
        ],
      },
    ]);
  });

  it("drops a version older than the row's, and takes a newer one", async () => {
    await upsertTicket(issue("Printer jams", "2026-12-20T10:00:00Z"));
    expect(
      await upsertTicket(issue("Printer jammed (old)", "2026-12-19T10:00:00Z")),
    ).toBe(false);
    expect((await tickets())[0]).toMatchObject({ title: "Printer jams" });

    // The version it holds, sent again, isn't written a second time.
    expect(
      await upsertTicket(issue("Printer jams", "2026-12-20T10:00:00Z")),
    ).toBe(false);

    await upsertTicket(issue("Printer fixed", "2026-12-21T10:00:00Z"));
    expect(await tickets()).toMatchObject([{ title: "Printer fixed" }]);
  });
});

describe("findContacts and find_contact", () => {
  beforeEach(async () => {
    await upsertContact(fromDocument({ type: "invoice", data: INVOICE })!);
  });

  it.each(["(555) 123-4567", "555.123.4567", "+1 555 123 4567", "5551234567"])(
    "finds the one contact by the phone typed as %s",
    async (phone) => {
      expect((await findContacts(phone)).map((c) => c.id)).toEqual([
        "document#billing@lumen-supply.com",
      ]);
    },
  );

  it("finds by part of a name, email or company, and nothing for a miss", async () => {
    expect(await findContacts("lumen")).toHaveLength(1);
    expect(await findContacts("555-999-0000")).toEqual([]);
    expect(await findContacts("%")).toEqual([]);
  });

  it("is offered to signed-in people only, never to the public", () => {
    expect(
      toolsFor({ role: "viewer", noteOwner: "dana" }).map((t) => t.name),
    ).toContain("find_contact");
    expect(toolsFor(null).map((t) => t.name)).not.toContain("find_contact");
  });

  it("lets the terminal chat find a contact by a phone typed differently, on a scripted model", async () => {
    const bodies: { messages: unknown[] }[] = [];
    const replies = [toolUse("(555) 123-4567"), answer("That's Lumen Supply.")];
    const fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return stream(replies.shift()!);
    }) as typeof globalThis.fetch;
    const session = new Session({
      provider: anthropic({ apiKey: "test", fetch }),
      tools: toolsFor(DANA),
    });

    const text: string[] = [];
    await session.send("Who called from (555) 123-4567?", (t) => text.push(t));

    expect(text.join("")).toBe("That's Lumen Supply.");
    const sent = JSON.stringify(bodies[1]!.messages.at(-1));
    expect(sent).toContain("tool_result");
    expect(sent).toContain("document#billing@lumen-supply.com");
    expect(sent).toContain("+15551234567");
  });
});

describe("the migration", () => {
  it("re-keys the owner/repo#N rows to github#N once, and drops number", async () => {
    await asOwner(async () => {
      await query("DROP TABLE tickets");
      // The table as it was before the one shape, with a row of the old kind.
      await query(
        SCHEMA.find((s) => s.includes("CREATE TABLE IF NOT EXISTS tickets"))!,
      );
      await query(
        `INSERT INTO tickets (id, source, number, title, body, state, assignee, labels, link, updated_at)
         VALUES ('acme/tickets#164', 'github', 164, 'Printer jams', '', 'open', null, '[]',
                 'https://github.com/acme/tickets/issues/164', now())`,
      );

      // Twice: every statement is safe to run again.
      for (let run = 0; run < 2; run += 1) await applySchema(query);
    });

    expect(await query(`SELECT id, key, team, applied FROM tickets`)).toEqual([
      { id: "github#164", key: "164", team: null, applied: [] },
    ]);
    expect(
      await query(
        `SELECT 1 FROM information_schema.columns
         WHERE table_name = 'tickets' AND column_name = 'number'`,
      ),
    ).toEqual([]);
  });
});

/** Anthropic's stream for one reply: its events as server-sent events. */
function stream(events: object[]): Response {
  return new Response(
    events
      .map(
        (event) =>
          `event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`,
      )
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

const start = {
  type: "message_start",
  message: {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-haiku-5-5",
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 1 },
  },
};
const end = (stopReason: string) => [
  {
    type: "message_delta",
    delta: { stop_reason: stopReason, stop_sequence: null },
    usage: { output_tokens: 5 },
  },
  { type: "message_stop" },
];

/** Claude calls find_contact with `query`. */
function toolUse(query: string) {
  return [
    start,
    {
      type: "content_block_start",
      index: 0,
      content_block: {
        type: "tool_use",
        id: "toolu_01",
        name: "find_contact",
        input: {},
      },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: {
        type: "input_json_delta",
        partial_json: JSON.stringify({ query }),
      },
    },
    { type: "content_block_stop", index: 0 },
    ...end("tool_use"),
  ];
}

/** Claude answers with `text`. */
function answer(text: string) {
  return [
    start,
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text },
    },
    { type: "content_block_stop", index: 0 },
    ...end("end_turn"),
  ];
}
