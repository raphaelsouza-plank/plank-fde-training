import "server-only";

/**
 * A rate limit kept in memory: at most `limit` calls per key in any `per` milliseconds,
 * a sliding window. The simplest that works on one instance; a product behind several
 * instances moves the buckets to the database or a cache, since each instance here
 * counts only its own calls.
 */

export type Limit = { limit: number; per: number };

export type Quota =
  { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * Keys kept at most: past it, the tenth least recently used are dropped at once, so made-up
 * keys can't grow the map without bound, and the cost of dropping is spread over calls.
 */
const MAX_KEYS = 10_000;

/** Each key's call times, oldest first; the map in order of last use, oldest first. */
const buckets = new Map<string, number[]>();

/**
 * Whether one more call for `key` fits within `limit` calls in the last `per` ms, and if
 * not, how many seconds until the oldest call leaves the window. Counts nothing.
 */
export function check(
  key: string,
  { limit, per }: Limit,
  now = Date.now(),
): Quota {
  const calls = (buckets.get(key) ?? []).filter((time) => time > now - per);
  if (calls.length > 0) buckets.set(key, calls);
  else buckets.delete(key);
  if (calls.length < limit) return { allowed: true };
  return {
    allowed: false,
    retryAfterSeconds: Math.max(1, Math.ceil((calls[0]! + per - now) / 1000)),
  };
}

/** Counts a call for `key` now. */
export function record(key: string, now = Date.now()) {
  const calls = buckets.get(key) ?? [];
  // Moved to the end: the map stays in order of last use.
  buckets.delete(key);
  buckets.set(key, [...calls, now]);
  if (buckets.size > MAX_KEYS) {
    let drop = buckets.size - MAX_KEYS * 0.9;
    for (const oldest of buckets.keys()) {
      if (drop-- <= 0) break;
      buckets.delete(oldest);
    }
  }
}

/** Counts a call for `key` if it fits (`check`); a refused call isn't counted. */
export function allow(key: string, limit: Limit, now = Date.now()): Quota {
  const quota = check(key, limit, now);
  if (quota.allowed) record(key, now);
  return quota;
}

/** Forgets every key: for tests, which share one process. */
export function resetRateLimits() {
  buckets.clear();
}
