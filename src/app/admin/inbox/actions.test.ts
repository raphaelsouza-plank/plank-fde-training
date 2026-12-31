import { ACCEPTED_LIST, DOCX, XLSX } from "@/lib/files";
import { docx, xlsx } from "@/lib/office-build";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CHAT_REQUESTS_PER_HOUR } from "@/lib/chat-access";
import { INGEST_CALLS } from "@/lib/documents";
import { query } from "@/lib/db";
import {
  getItem,
  INBOX_UPLOADER,
  listInbox,
  MAX_UPLOAD_FILES,
  receive,
  updateItem,
} from "@/lib/inbox";

import { review, runReminders, uploadDocuments } from "./actions";
import { asOwner } from "@/lib/fixtures/owner";

// Signed in as an admin: src/lib/protected.test.ts checks the refusals.
vi.mock("@/lib/require-user", () => import("@/lib/fixtures/signed-in"));

// The engine: what the actions send, and whether sending fails.
const engine = vi.hoisted(() => ({
  sent: [] as unknown[],
  fail: null as Error | null,
}));
vi.mock("@/inngest/client", () => ({
  inngest: {
    send: vi.fn(async (events: unknown) => {
      if (engine.fail) throw engine.fail;
      engine.sent.push(events);
      return { ids: [] };
    }),
  },
}));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-real-ip": "203.0.113.8" }),
}));

beforeEach(async () => {
  await query("DELETE FROM inbox");
  await query("DELETE FROM chat_requests");
  engine.sent = [];
  engine.fail = null;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const pdf = (name: string) =>
  new File(["%PDF-1.7 " + name], name, { type: "application/pdf" });

function upload(files: File[]) {
  const form = new FormData();
  for (const file of files) form.append("documents", file);
  return uploadDocuments({ error: null }, form);
}

describe("uploadDocuments", () => {
  it("keeps each file in the inbox and sends one document/received event for each, in one send", async () => {
    const state = await upload([
      pdf("a.pdf"),
      pdf("b.pdf"),
      pdf("c.pdf"),
      pdf("d.pdf"),
    ]);

    expect(state).toEqual({ error: null });
    const items = await listInbox();
    expect(items).toHaveLength(4);
    expect(items.every((item) => item.status === "received")).toBe(true);
    expect(items.every((item) => item.uploadedBy === INBOX_UPLOADER)).toBe(
      true,
    );
    expect(engine.sent).toHaveLength(1);
    expect(engine.sent[0]).toEqual(
      expect.arrayContaining(
        items.map((item) => ({
          name: "document/received",
          data: { id: item.id },
        })),
      ),
    );
  });

  it("keeps each file under the type its bytes show, whatever its name or the type sent", async () => {
    const state = await upload([
      new File(["%PDF-1.7 scan"], "scan.png", { type: "image/png" }),
      new File([docx(["Invoice"])], "invoice.pdf", { type: "application/pdf" }),
      new File([xlsx([[["Total", "12"]]])], "totals.bin"),
    ]);

    expect(state).toEqual({ error: null });
    const types = Object.fromEntries(
      (await listInbox()).map((item) => [item.name, item.mediaType]),
    );
    expect(types).toEqual({
      "scan.png": "application/pdf",
      "invoice.pdf": DOCX,
      "totals.bin": XLSX,
    });
  });

  it("refuses the whole upload when one file is text named .docx, or a broken zip, before a turn or a row", async () => {
    for (const bad of [
      new File(["just notes"], "notes.docx", { type: DOCX }),
      new File(["PK\u0003\u0004 broken"], "broken.xlsx", { type: XLSX }),
    ]) {
      expect((await upload([pdf("a.pdf"), bad])).error).toBe(
        `${bad.name}: Upload ${ACCEPTED_LIST}. This one is none of them.`,
      );
    }
    expect(await listInbox()).toEqual([]);
    expect(engine.sent).toEqual([]);
    const [turns] = await query(
      "SELECT count(*)::int AS count FROM chat_requests",
    );
    expect(turns).toEqual({ count: 0 });
  });

  it("keeps no rows and shows the error when the events can't be sent", async () => {
    engine.fail = new Error("connect ECONNREFUSED 127.0.0.1:8288");

    const state = await upload([pdf("a.pdf"), pdf("b.pdf")]);

    expect(state.error).toBe(
      "The documents couldn't be sent for reading, so none were kept: connect ECONNREFUSED 127.0.0.1:8288",
    );
    expect(await listInbox()).toEqual([]);
  });

  it(`takes ${INGEST_CALLS} hourly turns per file, one per model call its run makes`, async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(await upload([pdf("a.pdf"), pdf("b.pdf")])).toEqual({ error: null });
    const [turns] = await query(
      "SELECT count(*)::int AS count FROM chat_requests",
    );
    expect(turns).toEqual({ count: 2 * INGEST_CALLS });
  });

  it("refuses files needing more turns than are left, taking none and keeping nothing", async () => {
    const files = Array.from({ length: 6 }, (_, i) => pdf(`${i}.pdf`));
    expect((await upload(files)).error).toMatch(/6 file\(s\) need 12/);
    const [turns] = await query(
      "SELECT count(*)::int AS count FROM chat_requests",
    );
    expect(turns).toEqual({ count: 0 });
    expect(await listInbox()).toEqual([]);
    expect(engine.sent).toEqual([]);
  });

  it(`refuses an upload once the IP used its ${CHAT_REQUESTS_PER_HOUR} turns, keeping and sending nothing`, async () => {
    for (let i = 0; i < CHAT_REQUESTS_PER_HOUR; i++) {
      await query("INSERT INTO chat_requests (ip) VALUES ($1)", [
        "203.0.113.8",
      ]);
    }
    expect((await upload([pdf("a.pdf")])).error).toMatch(/hourly turns/);
    const [turns] = await query(
      "SELECT count(*)::int AS count FROM chat_requests",
    );
    expect(turns).toEqual({ count: CHAT_REQUESTS_PER_HOUR });
    expect(await listInbox()).toEqual([]);
    expect(engine.sent).toEqual([]);
  });

  it("refuses an upload when the turns can't be counted, keeping and sending nothing", async () => {
    await asOwner(() =>
      query("ALTER TABLE chat_requests RENAME TO chat_requests_away"),
    );
    try {
      expect((await upload([pdf("a.pdf")])).error).toBe(
        "Uploading documents isn't available right now.",
      );
    } finally {
      await asOwner(() =>
        query("ALTER TABLE chat_requests_away RENAME TO chat_requests"),
      );
    }
    expect(await listInbox()).toEqual([]);
    expect(engine.sent).toEqual([]);
  });

  it("refuses more than 10 files, or another type, before keeping any", async () => {
    const many = Array.from({ length: MAX_UPLOAD_FILES + 1 }, (_, i) =>
      pdf(`${i}.pdf`),
    );
    expect((await upload(many)).error).toBe(
      "Choose at most 10 files at once, not 11.",
    );

    const text = new File(["hi"], "notes.txt", { type: "text/plain" });
    expect((await upload([pdf("a.pdf"), text])).error).toBe(
      `notes.txt: Upload ${ACCEPTED_LIST}. This one is none of them.`,
    );
    expect((await upload([])).error).toBe(
      `Choose the documents: ${ACCEPTED_LIST}.`,
    );
    expect(await listInbox()).toEqual([]);
    expect(engine.sent).toEqual([]);
    const [turns] = await query(
      "SELECT count(*)::int AS count FROM chat_requests",
    );
    expect(turns).toEqual({ count: 0 });
  });
});

describe("review", () => {
  async function waiting() {
    const item = await receive({
      name: "a.pdf",
      mediaType: "application/pdf",
      bytes: new Uint8Array([1]),
      uploadedBy: "admin",
    });
    await updateItem(item.id, { status: "awaiting_review" });
    return item;
  }

  it("sends document/reviewed for a waiting document", async () => {
    const item = await waiting();

    expect(await review(item.id, "approved")).toEqual({ error: null });
    expect(engine.sent).toEqual([
      {
        name: "document/reviewed",
        data: { id: item.id, decision: "approved", corrected: {} },
      },
    ]);
  });

  it("checks the id and the decision before sending anything", async () => {
    const item = await waiting();

    expect((await review("not-an-id", "approved")).error).toBe(
      "That isn't a review WorkBot knows.",
    );
    expect((await review(item.id, "maybe")).error).toBe(
      "That isn't a review WorkBot knows.",
    );
    await updateItem(item.id, { status: "stored" });
    expect((await review(item.id, "approved")).error).toBe(
      "This document isn't waiting for a review anymore.",
    );
    expect(engine.sent).toEqual([]);
    expect((await getItem(item.id))?.status).toBe("stored");
  });
});

describe("runReminders", () => {
  it("sends reminders/requested for anyone, and takes no turn: it calls no model", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(await runReminders()).toEqual({ error: null });
    expect(engine.sent).toEqual([{ name: "reminders/requested", data: {} }]);
    const [turns] = await query(
      "SELECT count(*)::int AS count FROM chat_requests",
    );
    expect(turns).toEqual({ count: 0 });
  });
});
