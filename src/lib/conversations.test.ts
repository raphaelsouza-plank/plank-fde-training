// @vitest-environment jsdom
import type { UIMessage } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CONVERSATIONS_STORAGE,
  MAX_CONVERSATIONS,
  TOOL_OUTPUT_LENGTH,
  getConversations,
  getServerConversations,
  saveConversations,
  subscribe,
  titleFrom,
  upsertConversation,
  type Conversation,
} from "./conversations";

const ask = (id: string, text: string): UIMessage => ({
  id,
  role: "user",
  parts: [{ type: "text", text }],
});
const answer = (id: string, text: string): UIMessage => ({
  id,
  role: "assistant",
  parts: [{ type: "text", text }],
});

const ONE: Conversation = {
  id: "c1",
  title: "Refund limit",
  messages: [ask("m1", "Refund limit"), answer("m2", "$200 [1]")],
  updatedAt: 1,
};

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("the conversation store", () => {
  it("saves to localStorage and reads the same list back", () => {
    saveConversations([ONE]);
    expect(JSON.parse(localStorage.getItem(CONVERSATIONS_STORAGE)!)).toEqual([
      ONE,
    ]);
    expect(getConversations()).toEqual([ONE]);
  });

  it("returns the same array while the stored string is unchanged, a new one when it changes", () => {
    saveConversations([ONE]);
    const first = getConversations();
    expect(getConversations()).toBe(first);

    saveConversations([{ ...ONE, title: "Changed" }]);
    const second = getConversations();
    expect(second).not.toBe(first);
    expect(getConversations()).toBe(second);
  });

  it("reads nothing, broken JSON or bad entries as an empty or filtered list", () => {
    expect(getConversations()).toEqual([]);
    localStorage.setItem(CONVERSATIONS_STORAGE, "{not json");
    expect(getConversations()).toEqual([]);
    localStorage.setItem(
      CONVERSATIONS_STORAGE,
      JSON.stringify([ONE, { id: 3 }, "x"]),
    );
    expect(getConversations()).toEqual([ONE]);
  });

  it("gives the server one constant empty list", () => {
    saveConversations([ONE]);
    expect(getServerConversations()).toEqual([]);
    expect(getServerConversations()).toBe(getServerConversations());
  });

  it("tells subscribers about saves in this tab and storage events from others, until they leave", () => {
    const listener = vi.fn();
    const unsubscribe = subscribe(listener);

    saveConversations([ONE]);
    expect(listener).toHaveBeenCalledTimes(1);
    window.dispatchEvent(
      new StorageEvent("storage", { key: CONVERSATIONS_STORAGE }),
    );
    expect(listener).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new StorageEvent("storage", { key: "other" }));
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    saveConversations([]);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("keeps the old list when storage refuses the write", () => {
    saveConversations([ONE]);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(() => saveConversations([])).not.toThrow();
    expect(getConversations()).toEqual([ONE]);
  });
});

describe("upsertConversation", () => {
  it("adds a new conversation at the front, titled by its first question", () => {
    const list = upsertConversation(
      [ONE],
      {
        id: "c2",
        messages: [
          ask("m3", "  What is\n1234 * 5678? "),
          answer("m4", "7006652"),
        ],
      },
      5,
    );
    expect(list.map((c) => c.id)).toEqual(["c2", "c1"]);
    expect(list[0]).toMatchObject({
      title: "What is 1234 * 5678?",
      updatedAt: 5,
    });
  });

  it("moves an existing conversation to the front and keeps its title", () => {
    const two = { ...ONE, id: "c2", title: "Other" };
    const messages = [...ONE.messages, ask("m5", "And above $200?")];
    const list = upsertConversation([two, ONE], { id: "c1", messages }, 9);
    expect(list.map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(list[0]).toEqual({
      id: "c1",
      title: "Refund limit",
      messages,
      updatedAt: 9,
    });
  });
});

describe("titleFrom", () => {
  it("cuts a long first question to 60 characters", () => {
    const title = titleFrom([ask("m", "x".repeat(100))]);
    expect(title).toHaveLength(60);
    expect(title.endsWith("…")).toBe(true);
  });

  it("is New chat without a question", () => {
    expect(titleFrom([])).toBe("New chat");
  });
});

describe("review fixes", () => {
  it("skips stored conversations whose messages lack an id, a role or parts", () => {
    localStorage.setItem(
      CONVERSATIONS_STORAGE,
      JSON.stringify([
        ONE,
        { ...ONE, id: "c2", messages: [1] },
        { ...ONE, id: "c3", messages: [{}] },
        { ...ONE, id: "c4", messages: [{ id: "m", role: "tool", parts: [] }] },
        {
          ...ONE,
          id: "c5",
          messages: [{ id: "m", role: "user", parts: [{}] }],
        },
      ]),
    );
    expect(getConversations().map((c) => c.id)).toEqual(["c1"]);
  });

  it(`keeps only the ${MAX_CONVERSATIONS} newest conversations`, () => {
    const many = Array.from({ length: MAX_CONVERSATIONS }, (_, i) => ({
      ...ONE,
      id: `old-${i}`,
    }));
    const list = upsertConversation(many, {
      id: "new",
      messages: ONE.messages,
    });
    expect(list).toHaveLength(MAX_CONVERSATIONS);
    expect(list[0]!.id).toBe("new");
    expect(list.at(-1)!.id).toBe(`old-${MAX_CONVERSATIONS - 2}`);
  });

  it("stores tool outputs cut short, and leaves other parts alone", () => {
    const long = "x".repeat(5_000);
    const [saved] = upsertConversation([], {
      id: "c",
      messages: [
        ask("m1", "Read this page"),
        {
          id: "m2",
          role: "assistant",
          parts: [
            {
              type: "tool-read_url",
              toolCallId: "t1",
              state: "output-available",
              input: { url: "https://example.com" },
              output: long,
            },
            {
              type: "tool-calculator",
              toolCallId: "t2",
              state: "output-available",
              input: { expression: "1+1" },
              output: { value: 2 },
            },
            { type: "text", text: long },
          ],
        },
      ],
    });
    const parts = saved!.messages[1]!.parts as {
      output?: unknown;
      text?: string;
    }[];
    expect(String(parts[0]!.output)).toHaveLength(TOOL_OUTPUT_LENGTH);
    expect(String(parts[0]!.output).endsWith("…")).toBe(true);
    expect(parts[1]!.output).toBe('{"value":2}');
    // The reply's own text is kept whole.
    expect(parts[2]!.text).toHaveLength(5_000);
  });

  it("says when a save failed", () => {
    expect(saveConversations([ONE])).toBe(true);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(saveConversations([])).toBe(false);
  });

  it("gives an untitled conversation a title once it has a question", () => {
    const untitled = { ...ONE, title: "New chat", messages: [] };
    const [saved] = upsertConversation([untitled], {
      id: "c1",
      messages: [ask("m9", "Now a real question")],
    });
    expect(saved!.title).toBe("Now a real question");
  });
});
