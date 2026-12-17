import "server-only";

/**
 * A rate limit kept in memory: at most `limit` calls per key in any `per` milliseconds,
 * a sliding window. The simplest that works on one instance; a product behind several
 * instances moves the buckets to the database or a cache, since each instance here
 * counts only its own calls.
 */

export type Limit = { limit: number; per: number };

/** The chat's burst limit per browser: 20 messages in 5 minutes. */
export const CHAT_BURST: Limit = { limit: 20, per: 5 * 60_000 };

/** Keys kept before the idle ones are swept, so the map can't grow without bound. */
const MAX_KEYS = 10_000;

/** Each key's call times, oldest first, all within its window. */
const buckets = new Map<string, number[]>();

/**
 * Counts a call for `key` if it is within `limit` calls in the last `per` ms. A refused
 * call isn't counted, and says how many seconds until the oldest call leaves the window.
 */
export function allow(
  key: string,
  { limit, per }: Limit,
  now = Date.now(),
): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
  const calls = (buckets.get(key) ?? []).filter((time) => time > now - per);
  if (calls.length >= limit) {
    buckets.set(key, calls);
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((calls[0]! + per - now) / 1000)),
    };
  }
  calls.push(now);
  buckets.set(key, calls);
  if (buckets.size > MAX_KEYS) sweep(now - per);
  return { allowed: true };
}

/** Drops the keys with no call since `since`. */
function sweep(since: number) {
  for (const [key, calls] of buckets) {
    if (calls.at(-1)! <= since) buckets.delete(key);
  }
}

/** Forgets every key: for tests, which share one process. */
export function resetRateLimits() {
  buckets.clear();
}
