import "server-only";

import { z } from "zod";

// Relative `.ts` imports, not `@/`, so plain Node can load this module too (`pnpm chat`).
import { query } from "./db.ts";
import { currentTenant } from "./tracing.ts";

/**
 * A cache with a stated age, keyed by (tenant, key) in the `cache` table. The tenant is
 * the current `withTrace`'s (`currentTenant()`), so one tenant never receives another's
 * value; with none, nothing is cached. Every read is logged in `cache_reads` with its
 * outcome and the age of what it served, and `cacheSummary` reads that log back.
 */

export type CacheOutcome = "hit" | "stale" | "miss";

/** A value, when it was fetched, and how the read went. */
export type CacheRead<T> = {
  value: T;
  fetchedAt: Date;
  outcome: CacheOutcome;
};

/** Longest key kept, in characters: a URL of up to 2,000 plus a short prefix. */
export const MAX_KEY_LENGTH = 2_100;

/** Reads logged more than this long ago, and values fetched as long ago, are deleted. */
export const KEEP_HOURS = 24;

/** About one read in this many deletes old reads and values. */
const PURGE_EVERY = 100;

const KeySchema = z.string().min(1).max(MAX_KEY_LENGTH);
const MaxAgeSchema = z.number().int().positive();

const EntrySchema = z.object({
  value: z.string(),
  fetched_at: z.coerce.date(),
  age_ms: z.coerce.number(),
});

/** Replacements running in this process, by tenant and key: one at a time each. */
const replacing = new Map<string, Promise<void>>();

/**
 * The value under `key` for the current tenant. A value at most `maxAgeMs` old is a
 * hit; an older one is stale: it is returned at once and `fetch` replaces it in the
 * background, a failure logged and the old value kept. With no value, a miss: `fetch`
 * runs and its value is kept, unless it throws, which passes to the caller and keeps
 * nothing. With no current tenant, every read is a miss and nothing is kept. The value
 * must survive JSON: it is stored as JSON text.
 */
export async function cached<T>(
  key: string,
  maxAgeMs: number,
  fetch: () => Promise<T>,
): Promise<CacheRead<T>> {
  KeySchema.parse(key);
  MaxAgeSchema.parse(maxAgeMs);
  const tenant = currentTenant();
  if (tenant === null) {
    await log("unknown", "miss", 0);
    return { value: await fetch(), fetchedAt: new Date(), outcome: "miss" };
  }

  housekeeping();
  const [row] = await query(
    `SELECT value, fetched_at,
       floor(extract(epoch FROM now() - fetched_at) * 1000) AS age_ms
     FROM cache WHERE tenant = $1 AND key = $2`,
    [tenant, key],
  );
  if (!row) {
    await log(tenant, "miss", 0);
    const value = await fetch();
    const fetchedAt = await store(tenant, key, value);
    return { value, fetchedAt, outcome: "miss" };
  }

  const entry = EntrySchema.parse(row);
  // A clock that moved back reads as age 0, never a negative age.
  const age = Math.max(0, entry.age_ms);
  const outcome = age > maxAgeMs ? "stale" : "hit";
  await log(tenant, outcome, age);
  if (outcome === "stale") replace(tenant, key, fetch);
  return {
    value: JSON.parse(entry.value) as T,
    fetchedAt: entry.fetched_at,
    outcome,
  };
}

/** Keeps `value` under (tenant, key), fetched now, and returns that moment. */
async function store(
  tenant: string,
  key: string,
  value: unknown,
): Promise<Date> {
  const [row] = await query(
    `INSERT INTO cache (tenant, key, value, fetched_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (tenant, key)
       DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at
     RETURNING fetched_at`,
    [tenant, key, JSON.stringify(value)],
  );
  return z.coerce.date().parse(row!.fetched_at);
}

/** Starts replacing a stale value without waiting; never throws. */
function replace<T>(tenant: string, key: string, fetch: () => Promise<T>) {
  const id = JSON.stringify([tenant, key]);
  if (replacing.has(id)) return;
  const done = (async () => {
    try {
      await store(tenant, key, await fetch());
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

/** Waits for every replacement running in this process: for tests. */
export async function replacements(): Promise<void> {
  await Promise.all(replacing.values());
}

async function log(tenant: string, outcome: CacheOutcome, ageMs: number) {
  await query(
    `INSERT INTO cache_reads (tenant, outcome, age_ms) VALUES ($1, $2, $3)`,
    [tenant, outcome, Math.round(ageMs)],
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

const SummarySchema = z.object({
  reads: z.coerce.number(),
  hits: z.coerce.number(),
  stale: z.coerce.number(),
  misses: z.coerce.number(),
  median_age_ms: z.coerce.number().nullable(),
});

export type CacheSummary = {
  reads: number;
  hits: number;
  stale: number;
  misses: number;
  /** Fresh hits over reads, 0 to 1; null with no reads. */
  hitRate: number | null;
  /** The median age, in ms, of what the reads served (a miss's is 0); null with no reads. */
  medianAgeMs: number | null;
};

/** The reads of the last `hours` (24 by default, at most KEEP_HOURS), every tenant's. */
export async function cacheSummary(hours = KEEP_HOURS): Promise<CacheSummary> {
  z.number().positive().max(KEEP_HOURS).parse(hours);
  const [row] = await query(
    `SELECT count(*) AS reads,
       count(*) FILTER (WHERE outcome = 'hit') AS hits,
       count(*) FILTER (WHERE outcome = 'stale') AS stale,
       count(*) FILTER (WHERE outcome = 'miss') AS misses,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY age_ms) AS median_age_ms
     FROM cache_reads WHERE time > now() - make_interval(secs => $1 * 3600)`,
    [hours],
  );
  const summary = SummarySchema.parse(row);
  return {
    reads: summary.reads,
    hits: summary.hits,
    stale: summary.stale,
    misses: summary.misses,
    hitRate: summary.reads > 0 ? summary.hits / summary.reads : null,
    medianAgeMs: summary.median_age_ms,
  };
}
