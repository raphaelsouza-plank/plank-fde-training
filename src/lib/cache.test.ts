import { beforeEach, describe, expect, it, vi } from "vitest";

import { cached, cacheSummary, replacements } from "./cache";
import { query } from "./db";
import { API_CALLER, withTrace } from "./tracing";
import { asOwner } from "./fixtures/owner";

const HOUR = 60 * 60 * 1000;

/** Runs `fn` under `caller`, as a route or the terminal does. */
const as = <T>(caller: string, fn: () => Promise<T>) =>
  withTrace({ caller, name: "test", prompt: "test" }, fn);

/** Makes the caller's value under `key` `ms` old. */
const age = (caller: string, key: string, ms: number) =>
  query(
    `UPDATE cache SET fetched_at = now() - make_interval(secs => $3 / 1000.0)
     WHERE caller = $1 AND key = $2`,
    [caller, key, ms],
  );

const reads = () =>
  query<{ caller: string; outcome: string; age_ms: string | number }>(
    "SELECT caller, outcome, age_ms FROM cache_reads ORDER BY time",
  );

beforeEach(async () => {
  await query("DELETE FROM cache");
  await query("DELETE FROM cache_reads");
  vi.restoreAllMocks();
});

describe("cached", () => {
  it("on a miss, fetches, keeps the value and logs a miss of age 0", async () => {
    const fetch = vi.fn(async () => ({ text: "v1" }));
    const read = await as("ana", () => cached("page:a", HOUR, fetch));

    expect(read).toMatchObject({ value: { text: "v1" }, outcome: "miss" });
    expect(read.fetchedAt).toBeInstanceOf(Date);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await reads()).toEqual([
      { caller: "ana", outcome: "miss", age_ms: expect.anything() },
    ]);
    expect(Number((await reads())[0]!.age_ms)).toBe(0);
  });

  it("on a fresh hit, returns the kept value and its fetch time without fetching", async () => {
    const first = await as("ana", () =>
      cached("page:a", HOUR, async () => "v1"),
    );
    const fetch = vi.fn(async () => "v2");
    const read = await as("ana", () => cached("page:a", HOUR, fetch));

    expect(read).toMatchObject({ value: "v1", outcome: "hit" });
    expect(read.fetchedAt.getTime()).toBe(first.fetchedAt.getTime());
    expect(fetch).not.toHaveBeenCalled();
    expect((await reads()).map((row) => row.outcome)).toEqual(["miss", "hit"]);
  });

  it("on a stale read, returns the old value at once and starts the replacement without waiting for it", async () => {
    await as("ana", () => cached("page:a", HOUR, async () => "v1"));
    await age("ana", "page:a", 2 * HOUR);

    let finish: (value: string) => void = () => {};
    const fetch = vi.fn(
      () => new Promise<string>((resolve) => (finish = resolve)),
    );
    // The replacement never resolves until the test says so: the read must not wait.
    const read = await as("ana", () => cached("page:a", HOUR, fetch));

    expect(read).toMatchObject({ value: "v1", outcome: "stale" });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [log] = (await reads()).slice(-1);
    expect(log!.outcome).toBe("stale");
    expect(Number(log!.age_ms)).toBeGreaterThanOrEqual(2 * HOUR - 1_000);

    // Then the next read is a hit of the new value.
    finish("v2");
    await replacements();
    const next = await as("ana", () =>
      cached("page:a", HOUR, async () => "v3"),
    );
    expect(next).toMatchObject({ value: "v2", outcome: "hit" });
  });

  it("starts one replacement at a time for the same caller and key", async () => {
    await as("ana", () => cached("page:a", HOUR, async () => "v1"));
    await age("ana", "page:a", 2 * HOUR);
    const fetch = vi.fn(async () => "v2");

    await Promise.all([
      as("ana", () => cached("page:a", HOUR, fetch)),
      as("ana", () => cached("page:a", HOUR, fetch)),
    ]);
    await replacements();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps the old value when the replacement fails, and logs the failure", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await as("ana", () => cached("page:a", HOUR, async () => "v1"));
    await age("ana", "page:a", 2 * HOUR);

    await as("ana", () =>
      cached("page:a", HOUR, async () => {
        throw new Error("The site is down.");
      }),
    );
    await replacements();

    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("The site is down."),
    );
    expect(await query("SELECT value FROM cache")).toEqual([
      { value: JSON.stringify("v1") },
    ]);
    const read = await as("ana", () =>
      cached("page:a", 10 * HOUR, async () => "v3"),
    );
    expect(read).toMatchObject({ value: "v1", outcome: "hit" });
  });

  it("keeps nothing when a miss's fetch fails, and passes the error on", async () => {
    await expect(
      as("ana", () =>
        cached("page:a", HOUR, async () => {
          throw new Error("Not found.");
        }),
      ),
    ).rejects.toThrow("Not found.");
    expect(await query("SELECT * FROM cache")).toEqual([]);
    expect((await reads()).map((row) => row.outcome)).toEqual(["miss"]);
  });

  it("never gives one caller another's value under the same key", async () => {
    await as("ana", () => cached("page:a", HOUR, async () => "ana's"));
    const ben = await as("ben", () =>
      cached("page:a", HOUR, async () => "ben's"),
    );
    expect(ben).toMatchObject({ value: "ben's", outcome: "miss" });
    expect(
      await as("ana", () => cached("page:a", HOUR, async () => "x")),
    ).toMatchObject({ value: "ana's", outcome: "hit" });
    expect(
      await as("ben", () => cached("page:a", HOUR, async () => "x")),
    ).toMatchObject({ value: "ben's", outcome: "hit" });
  });

  it("keeps nothing with no caller: outside withTrace, or under unknown, every read is a miss", async () => {
    const fetch = vi.fn(async () => "fresh");
    await cached("page:a", HOUR, fetch);
    await cached("page:a", HOUR, fetch);
    await as("unknown", () => cached("page:a", HOUR, fetch));

    expect(fetch).toHaveBeenCalledTimes(3);
    expect(await query("SELECT * FROM cache")).toEqual([]);
    expect(await reads()).toEqual(
      Array(3).fill({
        caller: "unknown",
        outcome: "miss",
        age_ms: expect.anything(),
      }),
    );
  });

  it("keeps nothing under api, the caller every request without a visitor cookie shares", async () => {
    const fetch = vi.fn(async () => "fresh");
    await as(API_CALLER, () => cached("page:a", HOUR, fetch));
    await as(API_CALLER, () => cached("page:a", HOUR, fetch));

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await query("SELECT * FROM cache")).toEqual([]);
    expect((await reads()).map((row) => row.outcome)).toEqual(["miss", "miss"]);
  });

  it("throws a clear error, and keeps nothing, for a value JSON can't hold", async () => {
    await expect(
      as("ana", () => cached("page:a", HOUR, async () => undefined)),
    ).rejects.toThrow(
      'cache: "page:a" fetched undefined, which can\'t be kept.',
    );
    expect(await query("SELECT * FROM cache")).toEqual([]);
  });

  it("still returns the fetched value when it can't be kept, and logs why", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    // Every write to the cache fails; reads still work.
    await asOwner(() =>
      query(
        "ALTER TABLE cache ADD CONSTRAINT no_writes CHECK (false) NOT VALID",
      ),
    );
    try {
      const read = await as("ana", () =>
        cached("page:a", HOUR, async () => "v1"),
      );
      expect(read).toMatchObject({ value: "v1", outcome: "miss" });
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('cache: "page:a" can\'t be kept'),
      );
    } finally {
      await asOwner(() => query("ALTER TABLE cache DROP CONSTRAINT no_writes"));
    }
  });

  it("refuses an empty key and a max age that isn't a positive whole number", async () => {
    const fetch = vi.fn(async () => "v");
    await expect(as("ana", () => cached("", HOUR, fetch))).rejects.toThrow();
    await expect(as("ana", () => cached("a\0b", HOUR, fetch))).rejects.toThrow(
      "A cache key can't hold a NUL character.",
    );
    await expect(as("ana", () => cached("k", 0, fetch))).rejects.toThrow();
    await expect(as("ana", () => cached("k", 1.5, fetch))).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    expect(await reads()).toEqual([]);
  });
});

describe("cacheSummary", () => {
  it("counts the reads, the hit rate and the median age of what they served", async () => {
    // A miss, two hits and a stale read of a value 2 hours old.
    await as("ana", () => cached("page:a", HOUR, async () => "v1"));
    await as("ana", () => cached("page:a", HOUR, async () => "v1"));
    await as("ana", () => cached("page:a", HOUR, async () => "v1"));
    await age("ana", "page:a", 2 * HOUR);
    await as("ana", () => cached("page:a", HOUR, async () => "v2"));
    await replacements();

    const summary = await cacheSummary();
    expect(summary).toMatchObject({
      reads: 4,
      hits: 2,
      stale: 1,
      misses: 1,
      hitRate: 0.5,
    });
    // The middle two ages are the hits', a few ms each: the stale read's 2 h is not.
    expect(summary.medianAgeMs).toBeGreaterThanOrEqual(0);
    expect(summary.medianAgeMs).toBeLessThan(60_000);
  });

  it("gives the median of the ages logged: halfway between the middle two", async () => {
    await query(
      `INSERT INTO cache_reads (caller, outcome, age_ms) VALUES
         ('ana', 'miss', 0), ('ana', 'hit', 10000), ('ben', 'hit', 30000),
         ('ben', 'stale', 7200000)`,
    );
    expect(await cacheSummary()).toMatchObject({
      reads: 4,
      hitRate: 0.5,
      medianAgeMs: 20_000,
    });
  });

  it("counts only the last 24 hours, and answers nulls with no reads", async () => {
    await query(
      `INSERT INTO cache_reads (time, caller, outcome, age_ms)
       VALUES (now() - interval '25 hours', 'ana', 'hit', 5)`,
    );
    expect(await cacheSummary()).toEqual({
      reads: 0,
      hits: 0,
      stale: 0,
      misses: 0,
      hitRate: null,
      medianAgeMs: null,
    });
  });
});
