import type { Message, QueueEntry } from "chat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { chatState as state, takeTurn } from "./chat-state";
import { config } from "./config";
import { query } from "./db";

const OTHER = "harbor-dental";
const setTenant = (tenant: string) =>
  query(`SELECT set_config('app.tenant', $1, false)`, [tenant]);

beforeEach(() => query("DELETE FROM chat_state"));
afterEach(async () => {
  vi.useRealTimers();
  await setTenant(config.customer);
});

const THREAD = "slack:C0123456789:1767225600.000100";

/** A queue entry for message `id`, live for `ms` from now. */
const entry = (id: string, ms = 60_000): QueueEntry => ({
  enqueuedAt: Date.now(),
  expiresAt: Date.now() + ms,
  message: { id, text: id } as unknown as Message,
});

/** Moves every row's expiry `ms` into the past, as if that much time had gone by. */
const age = (ms: number) =>
  query(
    `UPDATE chat_state SET expires_at = expires_at - make_interval(secs => $1::double precision / 1000)`,
    [ms],
  );

describe("subscriptions", () => {
  it("follow a thread until unsubscribed, once however often subscribed", async () => {
    expect(await state.isSubscribed(THREAD)).toBe(false);
    await state.subscribe(THREAD);
    await state.subscribe(THREAD);
    expect(await state.isSubscribed(THREAD)).toBe(true);
    expect(
      await query("SELECT kind FROM chat_state WHERE key = $1", [THREAD]),
    ).toEqual([{ kind: "subscription" }]);
    await state.unsubscribe(THREAD);
    expect(await state.isSubscribed(THREAD)).toBe(false);
  });
});

describe("locks", () => {
  it("go to one holder until released, extended only with their token", async () => {
    const lock = await state.acquireLock(THREAD, 30_000);
    expect(lock).toMatchObject({ threadId: THREAD });
    expect(lock!.expiresAt).toBeGreaterThan(Date.now());
    expect(await state.acquireLock(THREAD, 30_000)).toBeNull();

    expect(await state.extendLock(lock!, 60_000)).toBe(true);
    expect(await state.extendLock({ ...lock!, token: "stolen" }, 60_000)).toBe(
      false,
    );
    await state.releaseLock({ ...lock!, token: "stolen" });
    expect(await state.acquireLock(THREAD, 30_000)).toBeNull();

    await state.releaseLock(lock!);
    expect(await state.acquireLock(THREAD, 30_000)).not.toBeNull();
  });

  it("can be taken once expired, and an expired one is never extended back", async () => {
    const lock = await state.acquireLock(THREAD, 30_000);
    await age(31_000);
    expect(await state.extendLock(lock!, 60_000)).toBe(false);
    const next = await state.acquireLock(THREAD, 30_000);
    expect(next!.token).not.toBe(lock!.token);
  });

  it("are force-released whoever holds them", async () => {
    await state.acquireLock(THREAD, 30_000);
    await state.forceReleaseLock(THREAD);
    expect(await state.acquireLock(THREAD, 30_000)).not.toBeNull();
  });
});

describe("values", () => {
  it("are set, read, replaced and deleted, and read as missing once expired", async () => {
    expect(await state.get("k")).toBeNull();
    await state.set("k", { a: 1 });
    expect(await state.get("k")).toEqual({ a: 1 });
    await state.set("k", "two", 1_000);
    expect(await state.get("k")).toBe("two");
    await age(2_000);
    expect(await state.get("k")).toBeNull();
    await state.set("k", 3);
    await state.delete("k");
    expect(await state.get("k")).toBeNull();
  });

  it("are set if missing or expired only", async () => {
    expect(await state.setIfNotExists("dedupe", 1, 1_000)).toBe(true);
    expect(await state.setIfNotExists("dedupe", 2, 1_000)).toBe(false);
    expect(await state.get("dedupe")).toBe(1);
    await age(2_000);
    expect(await state.setIfNotExists("dedupe", 3, 1_000)).toBe(true);
    expect(await state.get("dedupe")).toBe(3);
  });

  it("keep the greater number with setMax, and refuse what isn't finite", async () => {
    await state.setMax!("stop", 5);
    await state.setMax!("stop", 3);
    expect(await state.get("stop")).toBe(5);
    await state.setMax!("stop", 9);
    expect(await state.get("stop")).toBe(9);
    await expect(state.setMax!("stop", Number.NaN)).rejects.toThrow(/finite/);
  });

  it("refuse undefined rather than store nothing", async () => {
    await expect(state.set("k", undefined)).rejects.toThrow(/undefined/);
  });
});

describe("lists", () => {
  it("keep values in order, only the newest maxLength, read as empty once expired", async () => {
    expect(await state.getList("history")).toEqual([]);
    for (const n of [1, 2, 3, 4]) {
      await state.appendToList("history", { n }, { maxLength: 3 });
    }
    expect(await state.getList("history")).toEqual([
      { n: 2 },
      { n: 3 },
      { n: 4 },
    ]);

    await state.appendToList("history", { n: 5 }, { ttlMs: 1_000 });
    await age(2_000);
    expect(await state.getList("history")).toEqual([]);
    await state.appendToList("history", { n: 6 });
    expect(await state.getList("history")).toEqual([{ n: 6 }]);
  });
});

describe("queues", () => {
  it("pop in order for the lock's holder, and count only live entries", async () => {
    await state.acquireLock(THREAD, 30_000);
    expect(await state.enqueue(THREAD, entry("a"), 10)).toBe(1);
    expect(await state.enqueue(THREAD, entry("b"), 10)).toBe(2);
    expect(await state.queueDepth(THREAD)).toBe(2);

    expect((await state.dequeue(THREAD))!.message.id).toBe("a");
    expect((await state.dequeue(THREAD))!.message.id).toBe("b");
    expect(await state.dequeue(THREAD)).toBeNull();
    expect(await state.queueDepth(THREAD)).toBe(0);
  });

  it("keep the newest maxSize and drop entries past their own expiry", async () => {
    await state.enqueue(THREAD, entry("stale", -1), 10);
    for (const id of ["a", "b", "c"]) {
      await state.enqueue(THREAD, entry(id), 2);
    }
    await state.acquireLock(THREAD, 30_000);
    expect((await state.dequeue(THREAD))!.message.id).toBe("b");
    expect((await state.dequeue(THREAD))!.message.id).toBe("c");
    expect(await state.dequeue(THREAD)).toBeNull();
  });

  it("pop nothing while no one holds the thread's live lock", async () => {
    await state.enqueue(THREAD, entry("a"), 10);
    expect(await state.dequeue(THREAD)).toBeNull();

    await state.acquireLock(THREAD, 30_000);
    await age(31_000);
    expect(await state.dequeue(THREAD)).toBeNull();
    expect(await state.queueDepth(THREAD)).toBe(1);
  });

  it("give each entry to one reader only, however many pop at once", async () => {
    await state.acquireLock(THREAD, 30_000);
    for (const id of ["a", "b", "c"])
      await state.enqueue(THREAD, entry(id), 10);
    const popped = await Promise.all(
      Array.from({ length: 6 }, () => state.dequeue(THREAD)),
    );
    const ids = popped.filter(Boolean).map((e) => e!.message.id);
    expect(ids.sort()).toEqual(["a", "b", "c"]);
  });
});

describe("tenants", () => {
  it("each keep their own state under the same keys, and never read another's", async () => {
    await state.set("k", "ours");
    await state.subscribe(THREAD);
    const lock = await state.acquireLock(THREAD, 30_000);

    await setTenant(OTHER);
    expect(await state.get("k")).toBeNull();
    expect(await state.isSubscribed(THREAD)).toBe(false);
    await state.set("k", "theirs");
    const theirs = await state.acquireLock(THREAD, 30_000);
    expect(theirs).not.toBeNull();
    expect(await state.extendLock(lock!, 30_000)).toBe(false);
    expect(await state.get("k")).toBe("theirs");

    await setTenant(config.customer);
    expect(await state.get("k")).toBe("ours");
    expect(await query("SELECT tenant FROM chat_state")).toEqual(
      expect.arrayContaining([{ tenant: config.customer }]),
    );
    expect(
      (await query<{ tenant: string }>("SELECT tenant FROM chat_state")).every(
        (row) => row.tenant === config.customer,
      ),
    ).toBe(true);
  });
});

describe("takeTurn", () => {
  it("counts up to the limit in a window, then refuses until the window ends", async () => {
    for (let n = 0; n < 3; n++) {
      expect(await takeTurn("turns:U1", 3, 3_600_000)).toBe(true);
    }
    expect(await takeTurn("turns:U1", 3, 3_600_000)).toBe(false);
    expect(await takeTurn("turns:U2", 3, 3_600_000)).toBe(true);
    await age(3_600_001);
    expect(await takeTurn("turns:U1", 3, 3_600_000)).toBe(true);
  });

  it("gives the last turn to one of many at once", async () => {
    await takeTurn("turns:U1", 2, 3_600_000);
    const taken = await Promise.all(
      Array.from({ length: 5 }, () => takeTurn("turns:U1", 2, 3_600_000)),
    );
    expect(taken.filter(Boolean)).toHaveLength(1);
  });
});
