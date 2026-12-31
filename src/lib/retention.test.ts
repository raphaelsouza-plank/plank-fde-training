import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createUser, issueKey, startSession } from "./auth";
import { config } from "./config";
import { query } from "./db";
import {
  fileOf,
  getItem,
  receive,
  updateItem,
  type InboxStatus,
  type InboxUpdate,
} from "./inbox";
import { createRequest } from "./requests";
import { exportSheet } from "./fixtures/sheets";
import { purge } from "./retention";
import { DEFAULTS } from "./settings";
import { saveConversation } from "./history";
import { storeSheet } from "./sheets";

// Rows are written straight into each table with a chosen time, as far past or short of
// its window as a test needs; a second deployment sharing the database is stood in for
// by switching app.tenant on the app's connection, as src/lib/tenancy.test.ts does.
const WINDOWS = DEFAULTS.retention;
const OTHER = "harbor-dental";
const setTenant = (tenant: string) =>
  query(`SELECT set_config('app.tenant', $1, false)`, [tenant]);

const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

async function trace(at: Date): Promise<void> {
  await query(
    `INSERT INTO traces (time, caller, name, prompt, model, input, output, cached, dollars, ok)
     VALUES ($1, 'system', 'test', 'p', 'm', 1, 1, 0, 0, true)`,
    [at],
  );
}
const cacheRead = (at: Date) =>
  query(
    `INSERT INTO cache_reads (time, caller, outcome, age_ms) VALUES ($1, 'system', 'hit', 0)`,
    [at],
  );
const syncLog = (at: Date) =>
  query(`INSERT INTO sync_log (time, kind, lag_s) VALUES ($1, 'pull', 0)`, [
    at,
  ]);

/** A document at `status`, with `fields`, its run last touched `days` ago. */
async function document(
  status: InboxStatus,
  days: number,
  fields: InboxUpdate = {},
) {
  const item = await receive({
    name: `${status}.pdf`,
    mediaType: "application/pdf",
    bytes: new Uint8Array([1, 2, 3]),
    uploadedBy: "admin",
  });
  await updateItem(item.id, { status, ...fields });
  await query(`UPDATE inbox SET updated_at = $2 WHERE id = $1`, [
    item.id,
    ago(days),
  ]);
  return item.id;
}

const count = async (table: string) =>
  Number(
    (await query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`))[0]!.n,
  );

const NONE = {
  traces: 0,
  cacheReads: 0,
  syncLog: 0,
  sessions: 0,
  documents: 0,
  sheets: 0,
  conversations: 0,
  channels: 0,
  linkCodes: 0,
  outbound: 0,
  chatState: 0,
};

beforeEach(async () => {
  for (const table of [
    "traces",
    "cache_reads",
    "sync_log",
    "sessions",
    "inbox",
    "requests",
    "sheets",
    "conversations",
    "channels",
    "link_codes",
    "outbound",
    "chat_state",
  ]) {
    await query(`DELETE FROM ${table}`);
  }
});
afterEach(() => setTenant(config.customer));

describe("purge", () => {
  it("deletes traces past 90 days and cache reads and sync log entries past 30, and keeps the newer ones", async () => {
    await trace(ago(WINDOWS.traces + 1));
    await trace(ago(WINDOWS.traces - 1));
    await cacheRead(ago(WINDOWS.cacheReads + 1));
    await cacheRead(ago(WINDOWS.cacheReads - 1));
    await syncLog(ago(WINDOWS.syncLog + 1));
    await syncLog(ago(WINDOWS.syncLog - 1));

    expect(await purge(WINDOWS)).toEqual({
      ...NONE,
      traces: 1,
      cacheReads: 1,
      syncLog: 1,
    });
    expect([
      await count("traces"),
      await count("cache_reads"),
      await count("sync_log"),
    ]).toEqual([1, 1, 1]);
    // The ones kept are the newer ones.
    const [kept] = await query<{ time: Date }>(`SELECT time FROM traces`);
    expect(kept!.time.getTime()).toBeGreaterThan(ago(WINDOWS.traces).getTime());
  });

  it("deletes every session past its expiry, and keeps a live one", async () => {
    const user = await createUser({
      name: "Dana",
      kind: "person",
      role: "viewer",
    });
    const { key } = await issueKey(user.id);
    const live = await startSession(key);
    await query(
      `INSERT INTO sessions (id, key_id, hash, expires_at)
       SELECT $1, key_id, repeat('0', 64), now() - interval '1 second' FROM sessions`,
      [crypto.randomUUID()],
    );

    expect((await purge(WINDOWS)).sessions).toBe(1);
    const left = await query<{ expires_at: Date }>(
      `SELECT expires_at FROM sessions`,
    );
    expect(left.map((row) => row.expires_at)).toEqual([live!.expiresAt]);
  });

  it("deletes a document's original 30 days after its run ended, and keeps its record and its request", async () => {
    const request = await createRequest({
      title: "Pay the invoice",
      details: "From the inbox",
      team: "finance",
      priority: "medium",
    });
    const id = await document("stored", WINDOWS.documents + 1, {
      kind: "invoice",
      record: { total: 120 },
      requestId: request.id,
    });
    const recent = await document("rejected", WINDOWS.documents - 1);

    expect((await purge(WINDOWS)).documents).toBe(1);
    expect(await getItem(id)).toMatchObject({
      original: false,
      kind: "invoice",
      record: { total: 120 },
      requestId: request.id,
      status: "stored",
    });
    await expect(fileOf(id)).rejects.toThrow(/original .* was deleted/);
    expect(await count("requests")).toBe(1);
    expect((await getItem(recent))!.original).toBe(true);
  });

  it("deletes the original of every ended run, stored, rejected, expired or failed", async () => {
    const ended = await Promise.all(
      (["stored", "rejected", "expired", "failed"] as const).map((status) =>
        document(status, WINDOWS.documents + 1),
      ),
    );
    expect((await purge(WINDOWS)).documents).toBe(4);
    for (const id of ended) expect((await getItem(id))!.original).toBe(false);
  });

  it("keeps the original of a document still in its run, however old", async () => {
    const running = await Promise.all(
      (["received", "extracted", "awaiting_review"] as const).map((status) =>
        document(status, 10 * 365),
      ),
    );
    expect((await purge(WINDOWS)).documents).toBe(0);
    for (const id of running) {
      expect((await fileOf(id))!.data).toEqual(new Uint8Array([1, 2, 3]));
    }
  });

  it("deletes a sheet, its file, columns and totals, 30 days after it was uploaded, and keeps a newer one", async () => {
    for (const days of [WINDOWS.sheets + 1, WINDOWS.sheets - 1]) {
      const { id } = await storeSheet({
        name: "orders.xlsx",
        bytes: await exportSheet(2),
        uploadedBy: "Agent",
      });
      await query(`UPDATE sheets SET created_at = $1 WHERE id = $2`, [
        ago(days),
        id,
      ]);
    }
    expect((await purge(WINDOWS)).sheets).toBe(1);
    expect(await count("sheets")).toBe(1);
    expect((await purge(WINDOWS)).sheets).toBe(0);
  });

  it("deletes a conversation 90 days after its last message, and keeps a newer one", async () => {
    for (const days of [WINDOWS.conversations + 1, WINDOWS.conversations - 1]) {
      const id = `chat-${days}`;
      await saveConversation("visitor-1", id, [
        {
          id: "m1",
          role: "user",
          parts: [{ type: "text", text: "Hi" }],
          metadata: { channel: "web" },
        },
      ]);
      await query(`UPDATE conversations SET updated_at = $1 WHERE id = $2`, [
        ago(days),
        id,
      ]);
    }
    expect((await purge(WINDOWS)).conversations).toBe(1);
    expect(await count("conversations")).toBe(1);
    expect((await purge(WINDOWS)).conversations).toBe(0);
  });

  it("deletes a sender 90 days after it last wrote, and every expired link code", async () => {
    for (const days of [WINDOWS.conversations + 1, WINDOWS.conversations - 1]) {
      await query(
        `INSERT INTO channels (channel, address, person, conversation, last_seen)
         VALUES ('sms', $1, 'someone', 'chat-1', $2)`,
        [`+1510555${String(days).padStart(4, "0")}`, ago(days)],
      );
    }
    for (const [hash, expires] of [
      ["spent", "now() - interval '1 second'"],
      ["live", "now() + interval '10 minutes'"],
    ]) {
      await query(
        `INSERT INTO link_codes (hash, person, conversation, expires_at)
         VALUES ($1, 'someone', 'chat-1', ${expires})`,
        [hash],
      );
    }
    const counts = await purge(WINDOWS);
    expect([counts.channels, counts.linkCodes]).toEqual([1, 1]);
    expect([await count("channels"), await count("link_codes")]).toEqual([
      1, 1,
    ]);
    const again = await purge(WINDOWS);
    expect([again.channels, again.linkCodes]).toEqual([0, 0]);
  });

  it("keeps a sender that sent STOP past the window, so it stays silent until START", async () => {
    await query(
      `INSERT INTO channels (channel, address, person, conversation, last_seen, opted_out)
       VALUES ('sms', '+15105550142', 'someone', 'chat-1', $1, true)`,
      [ago(WINDOWS.conversations + 30)],
    );
    expect((await purge(WINDOWS)).channels).toBe(0);
    expect(await count("channels")).toBe(1);
  });

  it("deletes a reply sent by SMS or WhatsApp 90 days after it was queued", async () => {
    for (const days of [WINDOWS.conversations + 1, WINDOWS.conversations - 1]) {
      await query(
        `INSERT INTO outbound (id, person, channel, address, body, created_at)
         VALUES ($1, 'someone', 'sms', '+15105550142', 'Hi', $2)`,
        [`reply-${days}`, ago(days)],
      );
    }
    expect((await purge(WINDOWS)).outbound).toBe(1);
    expect(await count("outbound")).toBe(1);
    expect((await purge(WINDOWS)).outbound).toBe(0);
  });

  it("deletes the Slack bot's state past its expiry, and a thread it follows idle past the window", async () => {
    await query(
      `INSERT INTO chat_state (kind, key, value, expires_at, updated_at) VALUES
         ('value', 'expired', '1', now() - interval '1 second', now()),
         ('value', 'live', '1', now() + interval '1 hour', now()),
         ('value', 'forever', '1', NULL, now()),
         ('subscription', 'idle', NULL, NULL, $1),
         ('subscription', 'in-use', NULL, NULL, $2)`,
      [ago(WINDOWS.conversations + 1), ago(WINDOWS.conversations - 1)],
    );
    expect((await purge(WINDOWS)).chatState).toBe(2);
    expect(
      (
        await query<{ key: string }>("SELECT key FROM chat_state ORDER BY key")
      ).map((row) => row.key),
    ).toEqual(["forever", "in-use", "live"]);
    expect((await purge(WINDOWS)).chatState).toBe(0);
  });

  it("deletes nothing on a second run straight after the first", async () => {
    await trace(ago(WINDOWS.traces + 1));
    await cacheRead(ago(WINDOWS.cacheReads + 1));
    await syncLog(ago(WINDOWS.syncLog + 1));
    await document("failed", WINDOWS.documents + 1);
    await trace(ago(1));

    expect(await purge(WINDOWS)).not.toEqual(NONE);
    expect(await purge(WINDOWS)).toEqual(NONE);
    expect(await count("traces")).toBe(1);
  });

  it("keeps a row one day inside a shortened window, and deletes one a day past it", async () => {
    await trace(ago(6));
    await trace(ago(8));
    expect((await purge({ ...WINDOWS, traces: 7 })).traces).toBe(1);
    expect(await count("traces")).toBe(1);
  });

  it("deletes only this deployment's rows, never another tenant's", async () => {
    await setTenant(OTHER);
    await trace(ago(WINDOWS.traces + 1));
    await syncLog(ago(WINDOWS.syncLog + 1));
    await setTenant(config.customer);
    await trace(ago(WINDOWS.traces + 1));

    expect(await purge(WINDOWS)).toMatchObject({ traces: 1, syncLog: 0 });
    await setTenant(OTHER);
    expect([await count("traces"), await count("sync_log")]).toEqual([1, 1]);
    await query(`DELETE FROM traces`);
    await query(`DELETE FROM sync_log`);
  });

  it("touches no other table", async () => {
    const tables = (
      await query<{ name: string }>(
        `SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`,
      )
    )
      .map((row) => row.name)
      .filter(
        (name) =>
          ![
            "traces",
            "cache_reads",
            "sync_log",
            "sessions",
            "inbox",
            "sheets",
            "conversations",
          ].includes(name),
      );
    // An old row in every other table that has a time to be old by.
    await createRequest({
      title: "Old request",
      details: "Filed long ago",
      team: "operations",
      priority: "low",
    });
    await query(`UPDATE requests SET created_at = $1`, [ago(10 * 365)]);
    const before = await Promise.all(tables.map(count));

    await purge(WINDOWS);
    expect(await Promise.all(tables.map(count))).toEqual(before);
  });
});
