import "server-only";

import { randomUUID } from "node:crypto";

import type { Lock, QueueEntry, StateAdapter } from "chat";

import { query } from "./db.ts";

/**
 * The Chat SDK's state (thread subscriptions, thread locks, cached values, lists and
 * queues) over one WorkBot table, `chat_state`, through WorkBot's own connection: so
 * the bot's state sits under the same row-level security as every other row, one
 * tenant never sees another's, and the tests run it on the embedded database. The
 * SDK's own Postgres adapter would open its own pool and make its own tables, outside
 * all of that.
 *
 * Each operation is one SQL statement, so each is atomic on its own. A row whose
 * `expires_at` has passed is read as missing, and the nightly job deletes it
 * (src/lib/retention.ts). A list or a queue is one row holding a jsonb array.
 *
 * `dequeue` reads the old head through the UPDATE's FROM clause, a sub-select that
 * locks the queue's row (FOR UPDATE), and pops only while the thread's lock is live:
 * the SDK pops only as the lock's holder, so two readers never race for one entry, and
 * a second pop waits for the first and then reads the queue it left.
 */

/** A value the SDK stores, as jsonb text: what JSON can't hold fails loudly. */
function json(value: unknown): string {
  const text = JSON.stringify(value);
  if (text === undefined)
    throw new Error("The chat state can't store undefined.");
  return text;
}

/** When a value set now with `ttlMs` expires, or null for never. */
function expiry(ttlMs: number | undefined): Date | null {
  return ttlMs ? new Date(Date.now() + ttlMs) : null;
}

/** The rows a key's kind may be live as: not expired. */
const LIVE = "(expires_at IS NULL OR expires_at > now())";

/** A queue entry is live while its own `expiresAt` (Unix ms) is ahead. */
const LIVE_ENTRY = `(entry->>'expiresAt')::bigint > (extract(epoch FROM now()) * 1000)::bigint`;

/**
 * The SQL for the array `array`'s entries that pass `keep`, in order, only its newest
 * `limit` (a parameter: a positive number, or null for all of them; see `limitOf`).
 */
function newest(array: string, keep: string, limit: string): string {
  return `(SELECT coalesce(jsonb_agg(entry ORDER BY n), '[]'::jsonb)
           FROM (SELECT entry, n, row_number() OVER (ORDER BY n DESC) AS rank
                 FROM jsonb_array_elements(${array}) WITH ORDINALITY AS a(entry, n)
                 WHERE ${keep}) kept
           WHERE rank <= coalesce(${limit}::int, rank))`;
}

/** A list's or a queue's limit as `newest` takes it: null for none (missing or not above 0). */
const limitOf = (limit: number | undefined) =>
  limit !== undefined && limit > 0 ? limit : null;

export const chatState: StateAdapter = {
  // WorkBot's connection is opened, and closed, by src/lib/db.ts.
  async connect() {},
  async disconnect() {},

  async subscribe(threadId) {
    await query(
      `INSERT INTO chat_state (kind, key) VALUES ('subscription', $1)
       ON CONFLICT (tenant, kind, key) DO UPDATE SET updated_at = now()`,
      [threadId],
    );
  },

  async unsubscribe(threadId) {
    await query(
      `DELETE FROM chat_state WHERE kind = 'subscription' AND key = $1`,
      [threadId],
    );
  },

  async isSubscribed(threadId) {
    const rows = await query(
      `SELECT 1 FROM chat_state WHERE kind = 'subscription' AND key = $1`,
      [threadId],
    );
    return rows.length > 0;
  },

  async acquireLock(threadId, ttlMs) {
    const [row] = await query<{ token: string; expires_at: Date }>(
      `INSERT INTO chat_state (kind, key, token, expires_at)
       VALUES ('lock', $1, $2, $3)
       ON CONFLICT (tenant, kind, key) DO UPDATE
         SET token = EXCLUDED.token, expires_at = EXCLUDED.expires_at,
             updated_at = now()
         WHERE chat_state.expires_at <= now()
       RETURNING token, expires_at`,
      [threadId, randomUUID(), expiry(ttlMs)],
    );
    return row
      ? { threadId, token: row.token, expiresAt: row.expires_at.getTime() }
      : null;
  },

  async extendLock(lock: Lock, ttlMs) {
    const rows = await query(
      `UPDATE chat_state
       SET expires_at = $3, updated_at = now()
       WHERE kind = 'lock' AND key = $1 AND token = $2 AND expires_at > now()
       RETURNING 1`,
      [lock.threadId, lock.token, new Date(Date.now() + ttlMs)],
    );
    return rows.length > 0;
  },

  async releaseLock(lock) {
    await query(
      `DELETE FROM chat_state WHERE kind = 'lock' AND key = $1 AND token = $2`,
      [lock.threadId, lock.token],
    );
  },

  async forceReleaseLock(threadId) {
    await query(`DELETE FROM chat_state WHERE kind = 'lock' AND key = $1`, [
      threadId,
    ]);
  },

  async get<T>(key: string) {
    const [row] = await query<{ value: T }>(
      `SELECT value FROM chat_state WHERE kind = 'value' AND key = $1 AND ${LIVE}`,
      [key],
    );
    return row ? row.value : null;
  },

  async set(key, value, ttlMs) {
    await query(
      `INSERT INTO chat_state (kind, key, value, expires_at)
       VALUES ('value', $1, $2::text::jsonb, $3)
       ON CONFLICT (tenant, kind, key) DO UPDATE
         SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at,
             updated_at = now()`,
      [key, json(value), expiry(ttlMs)],
    );
  },

  async setIfNotExists(key, value, ttlMs) {
    const rows = await query(
      `INSERT INTO chat_state (kind, key, value, expires_at)
       VALUES ('value', $1, $2::text::jsonb, $3)
       ON CONFLICT (tenant, kind, key) DO UPDATE
         SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at,
             updated_at = now()
         WHERE chat_state.expires_at <= now()
       RETURNING 1`,
      [key, json(value), expiry(ttlMs)],
    );
    return rows.length > 0;
  },

  async setMax(key, value, ttlMs) {
    if (!Number.isFinite(value))
      throw new Error("setMax needs a finite number.");
    await query(
      `INSERT INTO chat_state (kind, key, value, expires_at)
       VALUES ('value', $1, to_jsonb($2::double precision), $3)
       ON CONFLICT (tenant, kind, key) DO UPDATE
         SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at,
             updated_at = now()
         WHERE chat_state.expires_at <= now()
            OR jsonb_typeof(chat_state.value) <> 'number'
            OR (chat_state.value #>> '{}')::double precision < $2::double precision`,
      [key, value, expiry(ttlMs)],
    );
  },

  async delete(key) {
    await query(`DELETE FROM chat_state WHERE kind = 'value' AND key = $1`, [
      key,
    ]);
  },

  async appendToList(key, value, options) {
    // The list, restarted when it expired, gains the value and keeps its newest
    // maxLength (all when there is none); a TTL given moves its expiry.
    await query(
      `INSERT INTO chat_state (kind, key, value, expires_at)
       VALUES ('list', $1, jsonb_build_array($2::text::jsonb), $3)
       ON CONFLICT (tenant, kind, key) DO UPDATE
         SET value = ${newest(
           `CASE WHEN chat_state.expires_at <= now() THEN '[]'::jsonb
                 ELSE chat_state.value END || EXCLUDED.value`,
           "true",
           "$4",
         )},
             expires_at = coalesce(EXCLUDED.expires_at, CASE
               WHEN chat_state.expires_at > now() THEN chat_state.expires_at END),
             updated_at = now()`,
      [key, json(value), expiry(options?.ttlMs), limitOf(options?.maxLength)],
    );
  },

  async getList<T>(key: string) {
    const [row] = await query<{ value: T[] }>(
      `SELECT value FROM chat_state WHERE kind = 'list' AND key = $1 AND ${LIVE}`,
      [key],
    );
    return row ? row.value : [];
  },

  async enqueue(threadId, entry: QueueEntry, maxSize) {
    // Its live entries and the new one, the newest maxSize kept; the row expires with
    // its last entry.
    const [row] = await query<{ depth: number }>(
      `INSERT INTO chat_state (kind, key, value, expires_at)
       VALUES ('queue', $1, jsonb_build_array($2::text::jsonb), $3)
       ON CONFLICT (tenant, kind, key) DO UPDATE
         SET value = ${newest("chat_state.value || EXCLUDED.value", LIVE_ENTRY, "$4")},
             expires_at = GREATEST(chat_state.expires_at, EXCLUDED.expires_at),
             updated_at = now()
       RETURNING jsonb_array_length(value) AS depth`,
      [threadId, json(entry), new Date(entry.expiresAt), limitOf(maxSize)],
    );
    return row!.depth;
  },

  async dequeue(threadId) {
    const [row] = await query<{ head: QueueEntry }>(
      `UPDATE chat_state queue
       SET value = queue.value - 0, updated_at = now()
       FROM (
         SELECT value -> 0 AS head FROM chat_state
         WHERE kind = 'queue' AND key = $1 AND jsonb_array_length(value) > 0
           AND EXISTS (
             SELECT 1 FROM chat_state
             WHERE kind = 'lock' AND key = $1 AND expires_at > now())
         FOR UPDATE
       ) old
       WHERE queue.kind = 'queue' AND queue.key = $1
       RETURNING old.head`,
      [threadId],
    );
    return row ? row.head : null;
  },

  async queueDepth(threadId) {
    const [row] = await query<{ depth: number }>(
      `SELECT count(*)::int AS depth
       FROM chat_state, jsonb_array_elements(value) AS queue(entry)
       WHERE kind = 'queue' AND key = $1 AND ${LIVE_ENTRY}`,
      [threadId],
    );
    return row!.depth;
  },
};

/**
 * Counts one turn for `key` in a window of `windowMs` that starts with its first turn,
 * and answers whether it is within `limit`: past it, nothing is counted. One statement,
 * so two turns at once can't both take the last one.
 */
export async function takeTurn(
  key: string,
  limit: number,
  windowMs: number,
): Promise<boolean> {
  const rows = await query(
    `INSERT INTO chat_state (kind, key, value, expires_at)
     VALUES ('value', $1, '1'::jsonb, $2)
     ON CONFLICT (tenant, kind, key) DO UPDATE
       SET value = CASE WHEN chat_state.expires_at <= now() THEN '1'::jsonb
                        ELSE to_jsonb((chat_state.value #>> '{}')::int + 1) END,
           expires_at = CASE WHEN chat_state.expires_at <= now()
                             THEN EXCLUDED.expires_at ELSE chat_state.expires_at END,
           updated_at = now()
       WHERE chat_state.expires_at <= now()
          OR (chat_state.value #>> '{}')::int < $3
     RETURNING 1`,
    [key, new Date(Date.now() + windowMs), limit],
  );
  return rows.length > 0;
}
