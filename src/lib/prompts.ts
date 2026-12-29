import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import { query } from "./db.ts";

/**
 * Versioned prompts in the `prompts` table, split between visitors for A/B tests. Each
 * prompt (a name such as `workbot/system`) has numbered versions, each with a whole
 * percent of the traffic; the shares add up to 100. A caller's bucket, the FNV-1a hash
 * of the caller modulo 100, picks its version, so the same caller gets the same version
 * while the split stays. A hosted prompt registry (Langfuse's prompt API returns the
 * same fields) would plug in at `promptOf`, the one place that reads them.
 */

/** WorkBot's system prompt in the web chat. */
export const SYSTEM_PROMPT_NAME = "workbot/system";

/** One version of a prompt, as /admin/prompts shows it. */
export type PromptVersion = {
  version: number;
  text: string;
  note: string;
  /** Percent of the traffic, 0 to 100. */
  share: number;
  createdAt: Date;
};

/** The version a caller gets: its number, its text, and its label for traces (`name@version`). */
export type Prompt = { version: number; text: string; label: string };

/** Days a chat's pin is kept after its last use; a chat resumed later picks again. */
export const CHAT_PROMPT_DAYS = 30;

/** About one new chat in this many also deletes pins unused for CHAT_PROMPT_DAYS. */
const PURGE_EVERY = 50;

/** The note version 1 gets when it is seeded from the code. */
export const SEED_NOTE = "Seeded from the code.";

/**
 * A version's text and note: the text can't be empty, since the API rejects an empty block;
 * the note, trimmed, is 500 characters or fewer.
 */
const NewVersionSchema = z.object({
  text: z.string().trim().min(1, "The prompt's text can't be empty."),
  note: z.string().trim().max(500, "Keep the note to 500 characters or fewer."),
});

/** A split: version → whole percent, each 0 to 100, adding up to 100. */
const SharesSchema = z
  .record(
    z.string(),
    z
      .number()
      .int("A share is a whole percent.")
      .min(0, "A share can't be under 0.")
      .max(100, "A share can't be over 100."),
  )
  .refine(
    (shares) => Object.values(shares).reduce((sum, s) => sum + s, 0) === 100,
    "The shares must add up to 100.",
  );

/** A prompt or split the rules refuse: the message says why, for the admin. */
export class PromptError extends Error {
  override name = "PromptError";
}

/** The FNV-1a hash (32-bit) of `text`'s UTF-8 bytes. */
export function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/** A caller's bucket, 0 to 99: the same caller, the same bucket. */
export function bucketOf(caller: string): number {
  return fnv1a(caller) % 100;
}

/**
 * The version whose share covers `bucket`: the shares laid end to end in version order,
 * so with 50/50 buckets 0–49 get the first and 50–99 the second. Throws when the shares
 * don't cover it (they always add up to 100, so that is a broken table).
 */
export function pick<V extends { version: number; share: number }>(
  versions: readonly V[],
  bucket: number,
): V {
  let end = 0;
  for (const version of versions) {
    end += version.share;
    if (bucket < end) return version;
  }
  throw new Error(
    `The prompt's shares add up to ${end}, not 100: no version covers bucket ${bucket}.`,
  );
}

/**
 * Every version of `name`, oldest first, seeding version 1 from `seedText` when the
 * prompt has none yet, so a first look shows the code's prompt.
 */
export async function versions(
  name: string,
  seedText: string,
): Promise<PromptVersion[]> {
  const read = () =>
    query<{
      version: number;
      text: string;
      note: string;
      share: number;
      created_at: Date;
    }>(
      `SELECT version, text, note, share, created_at FROM prompts
       WHERE name = $1 ORDER BY version`,
      [name],
    );
  let rows = await read();
  if (rows.length === 0) {
    await seed(name, seedText);
    rows = await read();
  }
  return rows.map(({ created_at, ...row }) => ({
    ...row,
    createdAt: new Date(created_at),
  }));
}

/**
 * Seeds version 1 of `name` from `text`, with all the traffic. Two seeds at once insert
 * one row: the primary key keeps the other out, and a seeded prompt is never seeded over.
 */
async function seed(name: string, text: string): Promise<void> {
  await query(
    `INSERT INTO prompts (name, version, text, note, share)
     VALUES ($1, 1, $2, $3, 100)
     ON CONFLICT (tenant, name, version) DO NOTHING`,
    [name, text, SEED_NOTE],
  );
}

/**
 * Adds the next version of `name` with no traffic (share 0), so no one gets it until a
 * split gives it some, and returns its number. Throws a PromptError for empty text, or
 * when the prompt has no version 1 yet (`versions` or `promptOf` seed it).
 */
export async function addVersion(
  name: string,
  text: string,
  note: string,
): Promise<number> {
  const input = NewVersionSchema.safeParse({ text, note });
  if (!input.success) throw new PromptError(input.error.issues[0]!.message);
  const [row] = await query<{ version: number }>(
    `INSERT INTO prompts (name, version, text, note, share)
     SELECT $1, max(version) + 1, $2, $3, 0 FROM prompts WHERE name = $1
     HAVING count(*) > 0
     RETURNING version`,
    [name, input.data.text, input.data.note],
  );
  if (!row) throw new PromptError(`The prompt ${name} has no version 1 yet.`);
  return row.version;
}

/**
 * Saves a new split of `name`'s traffic: `{ version: share }`, whole percents adding up
 * to 100; a version left out gets 0. Throws a PromptError, changing nothing, for a split
 * that breaks those rules or names a version that doesn't exist. One UPDATE writes every
 * share, so no request ever reads half a split.
 */
export async function setShares(
  name: string,
  shares: Record<number, number>,
): Promise<void> {
  const input = SharesSchema.safeParse(shares);
  if (!input.success) throw new PromptError(input.error.issues[0]!.message);
  const known = new Set(
    (
      await query<{ version: number }>(
        "SELECT version FROM prompts WHERE name = $1",
        [name],
      )
    ).map((row) => String(row.version)),
  );
  const unknown = Object.keys(input.data).filter((v) => !known.has(v));
  if (unknown.length > 0) {
    throw new PromptError(
      `The prompt ${name} has no version ${unknown.join(", ")}.`,
    );
  }
  // Versions are never deleted, so every one named still exists; one added since the
  // read above isn't named and gets 0, so the shares still add up to 100. The split goes
  // as two int arrays, not JSON: postgres.js encodes a string bound to jsonb a second
  // time, so `->>` read nothing and production saved every share as 0.
  const entries = Object.entries(input.data);
  await query(
    `UPDATE prompts SET share = coalesce(
       (SELECT t.share FROM unnest($2::int[], $3::int[]) AS t(version, share)
        WHERE t.version = prompts.version), 0)
     WHERE name = $1`,
    [name, entries.map(([v]) => Number(v)), entries.map(([, s]) => s)],
  );
}

/**
 * The version of `name` that `caller` gets, seeding version 1 from `seedText` on first
 * use. With `chat`, the chat keeps the version it started with: the first request pins
 * it, and every later one gets the same, whatever the split says by then. One indexed
 * query on most requests (the versions and the chat's pin together); a new chat adds
 * the pin. At scale, cache the versions for a minute.
 */
export async function promptOf(
  name: string,
  caller: string,
  seedText: string,
  chat?: string,
): Promise<Prompt> {
  const chatHash = chat
    ? createHash("sha256").update(chat).digest("hex")
    : null;
  const read = () =>
    query<{
      version: number;
      text: string;
      share: number;
      pinned: number | null;
      stale: boolean | null;
    }>(
      `SELECT p.version, p.text, p.share, c.version AS pinned,
         c.used_at < now() - interval '1 day' AS stale
       FROM prompts p LEFT JOIN chat_prompts c
         ON c.caller = $2 AND c.chat = $3 AND c.name = p.name
       WHERE p.name = $1 ORDER BY p.version`,
      [name, caller, chatHash ?? ""],
    );

  let rows = await read();
  if (rows.length === 0) {
    await seed(name, seedText);
    rows = await read();
  }
  const toPrompt = (version: number): Prompt => ({
    version,
    text: rows.find((row) => row.version === version)!.text,
    label: `${name}@${version}`,
  });

  // A pinned version always exists: versions are never deleted.
  const { pinned, stale } = rows[0]!;
  if (pinned != null) {
    // A use refreshes the pin's date at most once a day, so a chat in use keeps it.
    if (stale) {
      await query(
        `UPDATE chat_prompts SET used_at = now()
         WHERE caller = $1 AND chat = $2 AND name = $3`,
        [caller, chatHash, name],
      );
    }
    return toPrompt(pinned);
  }

  const chosen = pick(rows, bucketOf(caller)).version;
  if (!chatHash) return toPrompt(chosen);

  if (Math.random() < 1 / PURGE_EVERY) {
    // Housekeeping: a failure is logged, never the chat's failure.
    await query(
      `DELETE FROM chat_prompts WHERE used_at <= now() - make_interval(days => $1)`,
      [CHAT_PROMPT_DAYS],
    ).catch((error) =>
      console.error(`promptOf: old chat pins can't be deleted: ${error}`),
    );
  }
  // Two first requests of a chat at once: the first pin wins, and both get its version.
  const [pin] = await query<{ version: number }>(
    `INSERT INTO chat_prompts (caller, chat, name, version) VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant, caller, chat, name) DO UPDATE SET version = chat_prompts.version
     RETURNING version`,
    [caller, chatHash, name, chosen],
  );
  return toPrompt(pin!.version);
}
