import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "./db";
import {
  addVersion,
  bucketOf,
  fnv1a,
  pick,
  PromptError,
  promptOf,
  SEED_NOTE,
  setShares,
  versions,
} from "./prompts";

const NAME = "test/system";
const SEED = "You are WorkBot.";

/** Tenants named like visitors: `tenant-0` … `tenant-<n-1>`. */
const tenants = (n: number) =>
  Array.from({ length: n }, (_, i) => `tenant-${i}`);

beforeEach(async () => {
  await query("DELETE FROM prompts");
  await query("DELETE FROM chat_prompts");
});

describe("fnv1a", () => {
  it("matches the FNV-1a 32-bit reference values", () => {
    expect(fnv1a("")).toBe(0x811c9dc5);
    expect(fnv1a("a")).toBe(0xe40c292c);
    expect(fnv1a("foobar")).toBe(0xbf9cf968);
  });

  it("gives every tenant a bucket from 0 to 99", () => {
    for (const tenant of tenants(500)) {
      const bucket = bucketOf(tenant);
      expect(Number.isInteger(bucket)).toBe(true);
      expect(bucket).toBeGreaterThanOrEqual(0);
      expect(bucket).toBeLessThan(100);
    }
  });
});

describe("pick", () => {
  const split = [
    { version: 1, share: 50 },
    { version: 2, share: 0 },
    { version: 3, share: 50 },
  ];

  it("lays the shares end to end in version order, skipping a version with none", () => {
    expect(pick(split, 0).version).toBe(1);
    expect(pick(split, 49).version).toBe(1);
    expect(pick(split, 50).version).toBe(3);
    expect(pick(split, 99).version).toBe(3);
  });

  it("throws when the shares don't cover the bucket", () => {
    expect(() => pick([{ version: 1, share: 40 }], 40)).toThrow(/add up to 40/);
  });
});

describe("promptOf", () => {
  it("seeds version 1 from the code on first use, with all the traffic", async () => {
    const prompt = await promptOf(NAME, "ana", SEED);
    expect(prompt).toEqual({ version: 1, text: SEED, label: `${NAME}@1` });
    expect(await versions(NAME, SEED)).toEqual([
      expect.objectContaining({
        version: 1,
        text: SEED,
        note: SEED_NOTE,
        share: 100,
      }),
    ]);
  });

  it("seeds only once when 2 first requests come at once", async () => {
    const [a, b] = await Promise.all([
      promptOf(NAME, "ana", SEED),
      promptOf(NAME, "ben", "Another seed"),
    ]);
    expect([a.version, b.version]).toEqual([1, 1]);
    expect(a.text).toBe(b.text);
    expect(await versions(NAME, SEED)).toHaveLength(1);
  });

  it("never seeds over existing versions", async () => {
    await promptOf(NAME, "ana", SEED);
    await versions(NAME, "A different text");
    expect((await promptOf(NAME, "ana", "A different text")).text).toBe(SEED);
  });

  it("gives a new version no traffic until a split gives it some", async () => {
    await versions(NAME, SEED);
    expect(await addVersion(NAME, "You are WorkBot, brief.", "Shorter")).toBe(
      2,
    );
    expect((await versions(NAME, SEED))[1]).toMatchObject({
      share: 0,
      note: "Shorter",
    });
    for (const tenant of tenants(200)) {
      expect((await promptOf(NAME, tenant, SEED)).version).toBe(1);
    }
  });

  it("splits 200 tenants 50/50 with more than 60 on each version", async () => {
    await versions(NAME, SEED);
    await addVersion(NAME, "Version two.", "");
    await setShares(NAME, { 1: 50, 2: 50 });
    const counts = { 1: 0, 2: 0 } as Record<number, number>;
    for (const tenant of tenants(200)) {
      const prompt = await promptOf(NAME, tenant, SEED);
      counts[prompt.version]! += 1;
      expect(prompt.label).toBe(`${NAME}@${prompt.version}`);
    }
    expect(counts[1]).toBeGreaterThan(60);
    expect(counts[2]).toBeGreaterThan(60);
    expect(counts[1]! + counts[2]!).toBe(200);
  });

  it("gives the same tenant the same version on every request", async () => {
    await versions(NAME, SEED);
    await addVersion(NAME, "Version two.", "");
    await setShares(NAME, { 1: 50, 2: 50 });
    for (const tenant of tenants(20)) {
      const first = await promptOf(NAME, tenant, SEED);
      for (let i = 0; i < 3; i++) {
        expect(await promptOf(NAME, tenant, SEED)).toEqual(first);
      }
    }
  });

  it("keeps a chat on the version it started with after the split changes", async () => {
    await versions(NAME, SEED);
    await addVersion(NAME, "Version two.", "");
    const started = await promptOf(NAME, "ana", SEED, "chat-1");
    expect(started.version).toBe(1);

    await setShares(NAME, { 1: 0, 2: 100 });
    expect(await promptOf(NAME, "ana", SEED, "chat-1")).toEqual(started);
    // A new chat follows the new split.
    expect((await promptOf(NAME, "ana", SEED, "chat-2")).version).toBe(2);
    // Rolling back reaches new chats; the chat started on version 2 keeps it.
    await setShares(NAME, { 1: 100 });
    expect((await promptOf(NAME, "ana", SEED, "chat-3")).version).toBe(1);
    expect((await promptOf(NAME, "ana", SEED, "chat-2")).version).toBe(2);
  });

  it("keeps a chat in use on its version past 30 days, and prunes only pins left unused", async () => {
    await versions(NAME, SEED);
    await addVersion(NAME, "Version two.", "");
    expect((await promptOf(NAME, "ana", SEED, "long-chat")).version).toBe(1);
    expect((await promptOf(NAME, "ana", SEED, "left-chat")).version).toBe(1);
    // Both began 40 days ago; the long chat was last used 2 days ago, the other 31.
    await query(
      `UPDATE chat_prompts SET created_at = now() - interval '40 days',
         used_at = now() - interval '2 days'`,
    );
    await setShares(NAME, { 2: 100 });
    expect((await promptOf(NAME, "ana", SEED, "long-chat")).version).toBe(1);
    await query(
      `UPDATE chat_prompts SET used_at = now() - interval '31 days'
       WHERE used_at < now() - interval '1 day'`,
    );

    // A new chat that purges: only the pin unused for 30 days goes.
    vi.spyOn(Math, "random").mockReturnValue(0);
    expect((await promptOf(NAME, "ana", SEED, "new-chat")).version).toBe(2);
    vi.restoreAllMocks();
    expect((await promptOf(NAME, "ana", SEED, "long-chat")).version).toBe(1);
    expect((await promptOf(NAME, "ana", SEED, "left-chat")).version).toBe(2);
  });

  it("pins once when 2 first requests of a chat come at once", async () => {
    await versions(NAME, SEED);
    const [a, b] = await Promise.all([
      promptOf(NAME, "ana", SEED, "chat-1"),
      promptOf(NAME, "ana", SEED, "chat-1"),
    ]);
    expect(a).toEqual(b);
    const pins = await query("SELECT * FROM chat_prompts");
    expect(pins).toHaveLength(1);
    // Stored hashed, never as the browser sent it.
    expect(pins[0]!.chat).not.toBe("chat-1");
  });
});

describe("addVersion", () => {
  it("numbers versions in order", async () => {
    await versions(NAME, SEED);
    expect(await addVersion(NAME, "Two.", "")).toBe(2);
    expect(await addVersion(NAME, "Three.", "")).toBe(3);
    expect((await versions(NAME, SEED)).map((v) => v.version)).toEqual([
      1, 2, 3,
    ]);
  });

  it.each(["", "   \n "])(
    "refuses empty text (%j) and stores nothing",
    async (text) => {
      await versions(NAME, SEED);
      await expect(addVersion(NAME, text, "")).rejects.toThrow(PromptError);
      expect(await versions(NAME, SEED)).toHaveLength(1);
    },
  );

  it("refuses a note over 500 characters and stores nothing", async () => {
    await versions(NAME, SEED);
    await expect(addVersion(NAME, "Two.", "x".repeat(501))).rejects.toThrow(
      /500 characters or fewer/,
    );
    await expect(addVersion(NAME, "Two.", "x".repeat(501))).rejects.toThrow(
      PromptError,
    );
    expect(await versions(NAME, SEED)).toHaveLength(1);
  });

  it("stores a note of exactly 500 characters", async () => {
    await versions(NAME, SEED);
    expect(await addVersion(NAME, "Two.", "x".repeat(500))).toBe(2);
    expect((await versions(NAME, SEED))[1]!.note).toBe("x".repeat(500));
  });

  it("stores a note trimmed, its spaces not counted", async () => {
    await versions(NAME, SEED);
    const note = "y".repeat(500);
    expect(await addVersion(NAME, "Two.", `  ${note} \n`)).toBe(2);
    expect((await versions(NAME, SEED))[1]!.note).toBe(note);
  });

  it("refuses a prompt with no version 1 yet", async () => {
    await expect(addVersion(NAME, "Two.", "")).rejects.toThrow(/no version 1/);
    expect(await query("SELECT * FROM prompts")).toEqual([]);
  });
});

describe("setShares", () => {
  beforeEach(async () => {
    await versions(NAME, SEED);
    await addVersion(NAME, "Two.", "");
  });

  const shares = async () =>
    Object.fromEntries(
      (await versions(NAME, SEED)).map((v) => [v.version, v.share]),
    );

  it("saves a split that adds up to 100, a version left out getting 0", async () => {
    await setShares(NAME, { 1: 30, 2: 70 });
    expect(await shares()).toEqual({ 1: 30, 2: 70 });
    await setShares(NAME, { 2: 100 });
    expect(await shares()).toEqual({ 1: 0, 2: 100 });
  });

  it.each([
    [{ 1: 50, 2: 49 }, /add up to 100/],
    [{ 1: 50, 2: 51 }, /add up to 100/],
    [{ 1: 101, 2: -1 }, /over 100/],
    [{ 1: 50.5, 2: 49.5 }, /whole percent/],
    [{}, /add up to 100/],
    [{ 1: 50, 3: 50 }, /no version 3/],
    [{ 0: 100 }, /no version 0/],
  ] as [Record<number, number>, RegExp][])(
    "refuses %j and keeps the old split",
    async (split, message) => {
      await expect(setShares(NAME, split)).rejects.toThrow(message);
      expect(await shares()).toEqual({ 1: 100, 2: 0 });
    },
  );
});
