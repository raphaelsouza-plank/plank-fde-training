import "server-only";

import { z } from "zod";

// Relative `.ts` imports, not `@/`, so plain Node can load this module too (`pnpm chat`).
import { query } from "./db.ts";
import { API_CALLER, currentCaller, UNTRACED } from "./tracing.ts";

/**
 * A cache with a stated age, keyed by (caller, key) in the `cache` table. The caller is
 * the current `withTrace`'s (`currentCaller()`), so one caller never receives another's
 * value; with none, nothing is cached. Every read is logged in `cache_reads` with its
 * outcome and the age of what it served, and `cacheSummary` reads that log back.
 */

type CacheOutcome = "hit" | "stale" | "miss";

/** Reads logged more than this long ago, and values fetched as long ago, are deleted. */
const KEEP_HOURS = 24;

/** About one read in this many deletes old reads and values. */
const PURGE_EVERY = 100;

/** A key of at most 2,100 characters: a URL of up to MAX_URL_LENGTH plus a short prefix. */
const KeySchema = z
  .string()
  .min(1)
  .max(2_100)
  // Postgres text can't hold a NUL: refused here, with a clear message, not by the database.
  .refine(
    (key) => !key.includes("\0"),
    "A cache key can't hold a NUL character.",
  );
const MaxAgeSchema = z.number().int().positive();

const EntrySchema = z.object({
  value: z.string(),
  fetched_at: z.coerce.date(),
  age_ms: z.coerce.number(),
});

/**
 * Callers that aren't one caller's own: `unknown` (outside any `withTrace`) and `api`
 * (every request without a visitor cookie). Nothing is kept for them, so no caller can
 * see or plant another's copy.
 */
const SHARED_CALLERS = new Set([UNTRACED.caller, API_CALLER]);

/** Replacements running in this process, by caller and key: one at a time each. */
const replacing = new Map<string, Promise<void>>();

/**
 * The value under `key` for the current caller. A value at most `maxAgeMs` old is a
 * hit; an older one is stale: it is returned at once and `fetch` replaces it in the
 * background, a failure logged and the old value kept. With no value, a miss: `fetch`
 * runs and its value is kept, unless it throws, which passes to the caller and keeps
 * nothing; so does a value JSON can't hold (undefined). A failed write is logged and
 * the value still returned. Under a shared caller (`SHARED_CALLERS`), every read is a
 * miss and nothing is kept. A kept value comes back `unknown`: the caller parses it.
 */
export async function cached(
  key: string,
  maxAgeMs: number,
  fetch: () => Promise<unknown>,
): Promise<{ value: unknown; fetchedAt: Date; outcome: CacheOutcome }> {
  KeySchema.parse(key);
  MaxAgeSchema.parse(maxAgeMs);
  const caller = currentCaller();
  if (SHARED_CALLERS.has(caller)) {
    const [, value] = await Promise.all([log(caller, "miss", 0), fetch()]);
    return { value, fetchedAt: new Date(), outcome: "miss" };
  }

  housekeeping();
  const [row] = await query(
    `SELECT value, fetched_at,
       greatest(0, floor(extract(epoch FROM now() - fetched_at) * 1000)) AS age_ms
     FROM cache WHERE caller = $1 AND key = $2`,
    [caller, key],
  );
  if (!row) {
    const [, value] = await Promise.all([log(caller, "miss", 0), fetch()]);
    const json = toJson(key, value);
    const fetchedAt = await store(caller, key, json).catch((error: unknown) => {
      console.error(`cache: "${key}" can't be kept: ${error}`);
      return new Date();
    });
    return { value, fetchedAt, outcome: "miss" };
  }

  const entry = EntrySchema.parse(row);
  const outcome = entry.age_ms > maxAgeMs ? "stale" : "hit";
  await log(caller, outcome, entry.age_ms);
  if (outcome === "stale") replace(caller, key, fetch);
  return {
    value: JSON.parse(entry.value),
    fetchedAt: entry.fetched_at,
    outcome,
  };
}

/** `value` as JSON text; throws for a value JSON can't hold, such as undefined. */
function toJson(key: string, value: unknown): string {
  const json = JSON.stringify(value);
  if (json === undefined) {
    throw new TypeError(
      `cache: "${key}" fetched ${String(value)}, which can't be kept.`,
    );
  }
  return json;
}

/** Keeps `json` under (caller, key), fetched now, and returns that moment. */
async function store(caller: string, key: string, json: string): Promise<Date> {
  const [row] = await query(
    `INSERT INTO cache (caller, key, value, fetched_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (tenant, caller, key)
       DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at
     RETURNING fetched_at`,
    [caller, key, json],
  );
  return z.coerce.date().parse(row!.fetched_at);
}

/** Starts replacing a stale value without waiting; never throws. */
function replace(caller: string, key: string, fetch: () => Promise<unknown>) {
  const id = JSON.stringify([caller, key]);
  if (replacing.has(id)) return;
  const done = (async () => {
    try {
      await store(caller, key, toJson(key, await fetch()));
    } catch (error) {
      console.error(
        `cache: "${key}" can't be replaced; the old value stays: ${error}`,
      );
    } finally {
      replacing.delete(id);
    }
  })();
  replacing.set(id, done);
}

/**
 * Waits for every replacement running in this process: the chat route hands it to
 * `after()`, so a serverless function isn't frozen before a stale page is replaced.
 */
export async function replacements(): Promise<void> {
  await Promise.all(replacing.values());
}

async function log(caller: string, outcome: CacheOutcome, ageMs: number) {
  await query(
    `INSERT INTO cache_reads (caller, outcome, age_ms) VALUES ($1, $2, $3)`,
    [caller, outcome, ageMs],
  );
}

/** Now and then, deletes old reads and values; a failure is logged, never the read's. */
function housekeeping() {
  if (Math.random() >= 1 / PURGE_EVERY) return;
  const old = `now() - make_interval(hours => ${KEEP_HOURS})`;
  void Promise.all([
    query(`DELETE FROM cache_reads WHERE time <= ${old}`),
    query(`DELETE FROM cache WHERE fetched_at <= ${old}`),
  ]).catch((error) =>
    console.error(`cache: old reads and values can't be deleted: ${error}`),
  );
}

const SummarySchema = z
  .object({
    reads: z.coerce.number(),
    hits: z.coerce.number(),
    stale: z.coerce.number(),
    misses: z.coerce.number(),
    median_age_ms: z.coerce.number().nullable(),
  })
  .transform(({ median_age_ms, ...counts }) => ({
    ...counts,
    /** Fresh hits over reads, 0 to 1; null with no reads. */
    hitRate: counts.reads > 0 ? counts.hits / counts.reads : null,
    /** The median age, in ms, of what the reads served (a miss's is 0); null with no reads. */
    medianAgeMs: median_age_ms,
  }));

export type CacheSummary = z.output<typeof SummarySchema>;

/** The reads of the last 24 hours, every caller's. */
export async function cacheSummary(): Promise<CacheSummary> {
  const [row] = await query(
    `SELECT count(*) AS reads,
       count(*) FILTER (WHERE outcome = 'hit') AS hits,
       count(*) FILTER (WHERE outcome = 'stale') AS stale,
       count(*) FILTER (WHERE outcome = 'miss') AS misses,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY age_ms) AS median_age_ms
     FROM cache_reads WHERE time > now() - make_interval(hours => ${KEEP_HOURS})`,
  );
  return SummarySchema.parse(row);
}
