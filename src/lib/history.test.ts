import type { UIMessage } from "ai";
import { beforeEach, describe, expect, it } from "vitest";

import { query } from "./db";
import {
  loadConversation,
  MAX_STORED_MESSAGES,
  merge,
  saveConversation,
} from "./history";
import { forgetAll } from "./memory";

const said = (id: string, text: string, channel?: unknown): UIMessage => ({
  id,
  role: "user",
  parts: [{ type: "text", text }],
  ...(channel === undefined ? {} : { metadata: { channel } }),
});

beforeEach(() => query("DELETE FROM conversations"));

describe("saveConversation and loadConversation", () => {
  it("keeps a conversation for its person, each message with its channel", async () => {
    const messages = [said("m1", "Hi", "web"), said("w1", "Hello", "whatsapp")];

    expect(await saveConversation("ana", "chat-1", messages)).toBe(true);

    expect(await loadConversation("ana", "chat-1")).toEqual(messages);
    expect(await loadConversation("ana", "chat-2")).toBeNull();
  });

  it("lets no one else read it, or overwrite it with the same id", async () => {
    await saveConversation("ana", "chat-1", [said("m1", "Ana's", "web")]);

    expect(await loadConversation("ben", "chat-1")).toBeNull();
    expect(
      await saveConversation("ben", "chat-1", [said("b1", "Ben's", "sms")]),
    ).toBe(false);
    expect(await loadConversation("ana", "chat-1")).toEqual([
      said("m1", "Ana's", "web"),
    ]);
  });

  it("refuses a message with no channel, or one not on the list, and writes nothing", async () => {
    for (const channel of [undefined, "email", "WhatsApp", ""]) {
      await expect(
        saveConversation("ana", "chat-1", [
          said("m1", "Hi", "web"),
          said("m2", "Bye", channel),
        ]),
        String(channel),
      ).rejects.toThrow();
    }
    expect(await loadConversation("ana", "chat-1")).toBeNull();
  });
});

describe("what a conversation keeps", () => {
  it("keeps the newest 200 messages, and reads a row that doesn't fit as none", async () => {
    const many = Array.from({ length: MAX_STORED_MESSAGES + 5 }, (_, i) =>
      said(`m${i}`, `Message ${i}`, "web"),
    );
    await saveConversation("ana", "chat-1", many);

    const stored = (await loadConversation("ana", "chat-1"))!;
    expect(stored).toHaveLength(MAX_STORED_MESSAGES);
    expect(stored[0]!.id).toBe("m5");

    await query(
      `UPDATE conversations SET messages = '[{"id": "m1", "role": "user"}]'::jsonb WHERE id = 'chat-1'`,
    );
    expect(await loadConversation("ana", "chat-1")).toBeNull();
  });
});

describe("a NUL in a message", () => {
  it("is dropped when saved, rather than failing the save", async () => {
    expect(
      await saveConversation("ana", "chat-1", [
        said("m1", "Hi\u0000there", "web"),
      ]),
    ).toBe(true);
    expect((await loadConversation("ana", "chat-1"))![0]!.parts).toEqual([
      { type: "text", text: "Hithere" },
    ]);
  });

  it("is dropped from a key too", async () => {
    const message: UIMessage = {
      ...said("m1", "Hi", "web"),
      metadata: { channel: "web", "no\u0000te": 1 },
    };
    expect(await saveConversation("ana", "chat-2", [message])).toBe(true);
    expect((await loadConversation("ana", "chat-2"))![0]!.metadata).toEqual({
      channel: "web",
      note: 1,
    });
  });
});

describe("forgetAll", () => {
  it("erases the person's conversations with their memories, and no one else's", async () => {
    await saveConversation("ana", "chat-1", [said("m1", "Hi", "web")]);
    await saveConversation("ana", "chat-2", [said("m1", "Hi", "sms")]);
    await saveConversation("ben", "chat-3", [said("m1", "Hi", "web")]);

    await forgetAll("ana");

    expect(await loadConversation("ana", "chat-1")).toBeNull();
    expect(await loadConversation("ana", "chat-2")).toBeNull();
    expect(await loadConversation("ben", "chat-3")).not.toBeNull();
  });
});

describe("merge", () => {
  it("is the server's copy, then each browser message it doesn't have, in order", () => {
    const stored = [said("m1", "Hi", "web"), said("w1", "Phone", "whatsapp")];
    const browser = [
      said("m1", "Hi"),
      said("a1", "Unsaved"),
      said("m2", "New"),
    ];

    expect(merge(stored, browser).map((each) => each.id)).toEqual([
      "m1",
      "w1",
      "a1",
      "m2",
    ]);
    expect(merge([], browser)).toEqual(browser);
  });

  it("cuts the server's copy after the browser's last message on a regenerate", () => {
    const stored = [said("m1", "Hi", "web"), said("a1", "Old reply", "web")];

    expect(merge(stored, [said("m1", "Hi")], true).map((m) => m.id)).toEqual([
      "m1",
    ]);
    // A submit keeps every stored turn.
    expect(merge(stored, [said("m1", "Hi")]).map((m) => m.id)).toEqual([
      "m1",
      "a1",
    ]);
  });
});
