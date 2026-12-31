import type { UIMessage } from "ai";
import { z } from "zod";

import { CHANNELS } from "./channel-names.ts";
import { query } from "./db.ts";

/**
 * Each chat's conversation as the server keeps it: whose it is (its person, the chat's
 * memory owner) and its UI messages, each marked with the channel it came by in its
 * metadata. Every channel reads and writes the same copy, so a turn taken on one is
 * part of the next answer on another. Only the conversation's person reads it or writes
 * it: the read and the save both match the stored person in SQL.
 */

/** Stored messages: UI messages whose metadata each names its channel. */
export const StoredMessagesSchema = z.array(
  z.looseObject({
    id: z.string().min(1),
    role: z.enum(["system", "user", "assistant"]),
    parts: z.array(z.unknown()),
    metadata: z.looseObject({ channel: z.enum(CHANNELS) }),
  }),
);

/** The conversation `id` as `person` left it, or null when they have none by that id. */
export async function loadConversation(
  person: string,
  id: string,
): Promise<UIMessage[] | null> {
  const [row] = await query<{ messages: unknown }>(
    `SELECT messages FROM conversations WHERE id = $1 AND person = $2`,
    [id, person],
  );
  if (!row) return null;
  // A row that doesn't fit (written by an older or another channel's code) isn't used:
  // the browser's copy stands, rather than every turn of the chat failing.
  const parsed = StoredMessagesSchema.safeParse(row.messages);
  if (!parsed.success) {
    console.error(
      `Conversation ${id} doesn't fit the stored schema: ${parsed.error.message}`,
    );
    return null;
  }
  return parsed.data as UIMessage[];
}

/** The newest messages a conversation keeps: older ones are dropped at each save. */
export const MAX_STORED_MESSAGES = 200;

/**
 * Keeps the newest MAX_STORED_MESSAGES of `messages` as conversation `id` of `person`. A
 * message whose metadata names no channel from CHANNELS is refused before anything is
 * written. The update applies only
 * where the stored person is `person`, so a request that carries someone else's
 * conversation id changes nothing: returns whether the copy was written.
 */
export async function saveConversation(
  person: string,
  id: string,
  messages: UIMessage[],
): Promise<boolean> {
  const checked = StoredMessagesSchema.parse(
    messages.slice(-MAX_STORED_MESSAGES),
  );
  const rows = await query(
    `INSERT INTO conversations (id, person, messages)
     VALUES ($1, $2, $3::text::jsonb)
     ON CONFLICT (tenant, id) DO UPDATE
       SET messages = EXCLUDED.messages, updated_at = now()
       WHERE conversations.person = EXCLUDED.person
     RETURNING 1`,
    [id, person, JSON.stringify(withoutNul(checked))],
  );
  return rows.length === 1;
}

/**
 * `value` with every NUL dropped from its strings and its keys: jsonb can't hold one,
 * so a message carrying one is kept without it rather than failing its save.
 */
function withoutNul(value: unknown): unknown {
  if (typeof value === "string") return value.replaceAll("\u0000", "");
  if (Array.isArray(value)) return value.map(withoutNul);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [
        key.replaceAll("\u0000", ""),
        withoutNul(inner),
      ]),
    );
  }
  return value;
}

/**
 * Forgets every conversation the server keeps for `person`, with the senders on other
 * channels that continue them (one that sent STOP is only detached, back to a person of
 * its own with a new conversation, so it stays silent until START), their unused link
 * codes and the replies sent to them
 * by SMS or WhatsApp; answers how many
 * conversations went.
 */
export async function forgetConversations(person: string): Promise<number> {
  const [counts] = await query<{ conversations: number }>(
    `WITH conversations AS (
       DELETE FROM conversations WHERE person = $1 RETURNING 1),
     channels AS (DELETE FROM channels WHERE person = $1 AND NOT opted_out),
     silenced AS (
       UPDATE channels
       SET person = channel || ':' || address, -- ownPerson in channels.ts
           conversation = gen_random_uuid()::text
       WHERE person = $1 AND opted_out),
     link_codes AS (DELETE FROM link_codes WHERE person = $1),
     outbound AS (DELETE FROM outbound WHERE person = $1)
     SELECT (SELECT count(*)::int FROM conversations) AS conversations`,
    [person],
  );
  return counts!.conversations;
}

/** The conversation `person` wrote in last, or null when they have none. */
export async function latestConversation(
  person: string,
): Promise<string | null> {
  const [row] = await query<{ id: string }>(
    `SELECT id FROM conversations WHERE person = $1
     ORDER BY updated_at DESC LIMIT 1`,
    [person],
  );
  return row?.id ?? null;
}

/**
 * The conversation a turn answers: the server's copy, then each of the browser's
 * messages the server doesn't have (by id), in the browser's order. A turn taken on
 * another channel comes from the server's copy; one whose save hasn't landed yet comes
 * from the browser's. On a regenerate, the browser has dropped the reply it replaces:
 * the server's copy is cut after the browser's last message too, so the old reply
 * isn't answered again or kept beside the new one.
 */
export function merge(
  stored: UIMessage[],
  browser: UIMessage[],
  regenerate = false,
): UIMessage[] {
  const last = browser.at(-1)?.id;
  const cut = regenerate
    ? stored.findIndex((message) => message.id === last)
    : -1;
  const kept = cut === -1 ? stored : stored.slice(0, cut + 1);
  const known = new Set(kept.map((message) => message.id));
  return [...kept, ...browser.filter((message) => !known.has(message.id))];
}
