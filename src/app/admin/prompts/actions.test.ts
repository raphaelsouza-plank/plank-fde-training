import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CHAT_REQUESTS_PER_HOUR } from "@/lib/chat-access";
import { query } from "@/lib/db";
import { SYSTEM_PROMPT_NAME, versions } from "@/lib/prompts";
import { SYSTEM_PROMPT } from "@/lib/system-prompt";

import { addPromptVersion, saveSplit } from "./actions";
import { SHARE_FIELD } from "./fields";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-real-ip": "203.0.113.9" }),
}));

const SECRET = "prompts-secret-for-tests";

beforeEach(async () => {
  vi.stubEnv("CHAT_API_SECRET", SECRET);
  await query("DELETE FROM prompts");
  await query("DELETE FROM chat_requests");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function add(text: string, note = "", key = SECRET) {
  const form = new FormData();
  form.set("text", text);
  form.set("note", note);
  form.set("key", key);
  return addPromptVersion({ error: null }, form);
}

function split(shares: Record<number, string>, key = SECRET) {
  const form = new FormData();
  for (const [version, share] of Object.entries(shares)) {
    form.set(`${SHARE_FIELD}${version}`, share);
  }
  form.set("key", key);
  return saveSplit({ error: null }, form);
}

/** Each version's share, by version. */
async function shares() {
  return Object.fromEntries(
    (await versions(SYSTEM_PROMPT_NAME, SYSTEM_PROMPT)).map((v) => [
      v.version,
      v.share,
    ]),
  );
}

describe("addPromptVersion", () => {
  it("adds the new version with no traffic", async () => {
    await versions(SYSTEM_PROMPT_NAME, SYSTEM_PROMPT);
    const state = await add("You are WorkBot, brief.", "Shorter answers");
    expect(state).toEqual({
      error: null,
      saved: "Added version 2, with no traffic yet.",
    });
    expect(await versions(SYSTEM_PROMPT_NAME, SYSTEM_PROMPT)).toEqual([
      expect.objectContaining({ version: 1, text: SYSTEM_PROMPT, share: 100 }),
      expect.objectContaining({
        version: 2,
        text: "You are WorkBot, brief.",
        note: "Shorter answers",
        share: 0,
      }),
    ]);
  });

  it("sends a refused add's note and text back, never the key", async () => {
    const state = await add("You are WorkBot v2.", "Shorter", "not-the-key");
    expect(state).toMatchObject({ needsKey: true });
    expect(state.values).toEqual({
      text: "You are WorkBot v2.",
      note: "Shorter",
    });
  });

  it("refuses empty text and stores nothing", async () => {
    await versions(SYSTEM_PROMPT_NAME, SYSTEM_PROMPT);
    const state = await add("   ");
    expect(state.error).toMatch(/can't be empty/);
    expect(await shares()).toEqual({ 1: 100 });
  });

  it.each([
    ["a wrong key", "not-the-key"],
    ["no key", ""],
  ])(
    "with %s, asks for the key, counts a turn and changes nothing",
    async (_, key) => {
      const state = await add("You are WorkBot, brief.", "", key);
      expect(state).toMatchObject({ needsKey: true });
      expect(await query("SELECT * FROM prompts")).toEqual([]);
      const [row] = await query(
        "SELECT count(*)::int AS count FROM chat_requests",
      );
      expect(row?.count).toBe(1);
    },
  );
});

describe("saveSplit", () => {
  beforeEach(async () => {
    await versions(SYSTEM_PROMPT_NAME, SYSTEM_PROMPT);
    await add("Version two.");
  });

  it("saves a split that adds up to 100, and 100 on version 1 rolls back", async () => {
    expect(await split({ 1: "50", 2: "50" })).toEqual({
      error: null,
      saved: "Saved the split. New chats follow it.",
    });
    expect(await shares()).toEqual({ 1: 50, 2: 50 });

    await split({ 1: "100", 2: "0" });
    expect(await shares()).toEqual({ 1: 100, 2: 0 });
  });

  it.each([
    [{ 1: "50", 2: "49" }, /add up to 100/],
    [{ 1: "", 2: "100" }, /whole percent/],
    [{ 1: "50.5", 2: "49.5" }, /whole percent/],
    [{ 1: "-10", 2: "110" }, /whole percent/],
    [{ 1: "0", 2: "0", 3: "100" }, /no version 3/],
  ])(
    "refuses %j with a message and keeps the old split",
    async (form, message) => {
      const state = await split(form);
      expect(state.error).toMatch(message);
      expect(await shares()).toEqual({ 1: 100, 2: 0 });
    },
  );

  it("refuses a version's share given twice and keeps the old split", async () => {
    const form = new FormData();
    form.append(`${SHARE_FIELD}1`, "0");
    form.append(`${SHARE_FIELD}2`, "100");
    form.append(`${SHARE_FIELD}1`, "0");
    form.set("key", SECRET);
    const state = await saveSplit({ error: null }, form);
    expect(state.error).toMatch(/given once/);
    expect(await shares()).toEqual({ 1: 100, 2: 0 });
  });

  it("takes no more key guesses once the hour's turns are spent", async () => {
    for (let i = 0; i < CHAT_REQUESTS_PER_HOUR; i++) {
      await query("INSERT INTO chat_requests (ip) VALUES ($1)", [
        "203.0.113.9",
      ]);
    }
    const state = await split({ 1: "0", 2: "100" }, "guess");
    expect(state).toMatchObject({
      error: "Too many tries this hour; try again later.",
    });
    expect(await shares()).toEqual({ 1: 100, 2: 0 });
  });

  it("sends a refused split's fields back, never the key", async () => {
    for (const key of ["not-the-key", SECRET]) {
      const state = await split({ 1: "60", 2: "30" }, key);
      expect(state.values).toEqual({ "share-1": "60", "share-2": "30" });
    }
  });

  it("refuses a split without the key and keeps the old one", async () => {
    const state = await split({ 1: "0", 2: "100" }, "not-the-key");
    expect(state).toMatchObject({ needsKey: true });
    expect(await shares()).toEqual({ 1: 100, 2: 0 });
  });
});
