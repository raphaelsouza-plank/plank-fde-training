import { createHash } from "node:crypto";

import type { UIMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createUser } from "./auth";
import {
  CODE_ALPHABET,
  linkCode,
  LINKED,
  NOT_LINKED,
  OPTED_IN,
  receive,
} from "./channels";
import { query } from "./db";
import { loadConversation, saveConversation } from "./history";
import { forgetAll } from "./memory";

// The real turn; only the model is the SDK's fake, which answers in one piece.
const model = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("./routing.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./routing.ts")>()),
  modelFor: () => model.current,
}));

/** A model that answers `text` and keeps what it was sent. */
const replying = (text: string) =>
  new MockLanguageModelV4({
    modelId: "claude-haiku-5-5",
    doGenerate: async () => ({
      content: [{ type: "text", text }],
      finishReason: { unified: "stop", raw: undefined },
      usage: {
        inputTokens: {
          total: 10,
          noCache: 10,
          cacheRead: undefined,
          cacheWrite: undefined,
        },
        outputTokens: { total: 5, text: 5, reasoning: undefined },
      },
      warnings: [],
    }),
  });

let fake: MockLanguageModelV4;

const VISITOR = "d8d8d8d8-0000-4000-8000-000000000000";
const PHONE = "+15105550142";

const said = (id: string, text: string, channel = "web"): UIMessage => ({
  id,
  role: "user",
  parts: [{ type: "text", text }],
  metadata: { channel },
});

/** The texts the model was sent, in order, its system messages left out. */
const sent = (call = 0) =>
  fake.doGenerateCalls[call]!.prompt.filter((m) => m.role !== "system").map(
    (m) =>
      (m.content as { type: string; text?: string }[])
        .map((part) => part.text ?? "")
        .join(""),
  );
/** The tools the model was offered. */
const offered = (call = 0) =>
  (fake.doGenerateCalls[call]!.tools ?? []).map((tool) => tool.name).sort();

const rows = () =>
  query<Record<string, unknown>>(
    "SELECT channel, address, person, conversation, opted_out FROM channels",
  );

beforeEach(async () => {
  for (const table of [
    "channels",
    "link_codes",
    "conversations",
    "memories",
    "chat_notes",
  ]) {
    await query(`DELETE FROM ${table}`);
  }
  fake = replying("It ships Monday.");
  model.current = fake;
});

describe("linkCode", () => {
  it("makes 8 characters with no look-alikes, and stores only the code's SHA-256", async () => {
    const codes = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const { code, expiresAt } = await linkCode(VISITOR, "chat-1");
      expect(code).toMatch(/^[23456789A-HJ-NP-Z]{8}$/);
      expect(code).not.toMatch(/[0O1I]/);
      expect(expiresAt.getTime() - Date.now()).toBeGreaterThan(9 * 60_000);
      expect(expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(10 * 60_000);
      codes.add(code);
    }
    expect(codes.size).toBe(200);
    expect(CODE_ALPHABET).toHaveLength(32);

    const { code } = await linkCode(VISITOR, "chat-1");
    const stored = await query<Record<string, unknown>>(
      "SELECT * FROM link_codes",
    );
    // One live code per person: each new one replaces the last.
    expect(stored).toHaveLength(1);
    expect(stored[0]!.hash).toBe(
      createHash("sha256").update(code).digest("hex"),
    );
    expect(JSON.stringify(stored)).not.toContain(code);
  });
});

describe("receive: link <code>", () => {
  it("links the address to the person and conversation once, then the code is spent", async () => {
    const { code } = await linkCode(VISITOR, "chat-1");

    expect(
      (await receive("whatsapp", PHONE, `link ${code.toLowerCase()}`))?.reply,
    ).toBe(LINKED);
    expect(await rows()).toEqual([
      {
        channel: "whatsapp",
        address: PHONE,
        person: VISITOR,
        conversation: "chat-1",
        opted_out: false,
      },
    ]);

    // The same code from another phone links nothing.
    expect((await receive("sms", "+15105550199", `link ${code}`))?.reply).toBe(
      NOT_LINKED,
    );
    expect(await rows()).toHaveLength(1);
  });

  it("links nothing with a wrong or an expired code", async () => {
    await linkCode(VISITOR, "chat-1");
    expect((await receive("whatsapp", PHONE, "link ABCDEFGH"))?.reply).toBe(
      NOT_LINKED,
    );

    const { code } = await linkCode(VISITOR, "chat-1");
    await query(
      "UPDATE link_codes SET expires_at = now() - interval '1 second'",
    );
    expect((await receive("whatsapp", PHONE, `link ${code}`))?.reply).toBe(
      NOT_LINKED,
    );

    expect(await rows()).toEqual([]);
    expect(fake.doGenerateCalls).toHaveLength(0);
  });

  it("links nothing for an address that opted out, and answers it nothing", async () => {
    await receive("sms", PHONE, "Hello");
    await query("UPDATE channels SET opted_out = true");
    const { code } = await linkCode(VISITOR, "chat-1");

    expect(await receive("sms", PHONE, `link ${code}`)).toBeNull();
    expect(await receive("sms", PHONE, "Are you there?")).toBeNull();

    expect((await rows())[0]!.person).toBe(`sms:${PHONE}`);
    // The code wasn't spent.
    expect(
      await query("SELECT 1 FROM link_codes WHERE person = $1", [VISITOR]),
    ).toHaveLength(1);
    expect(fake.doGenerateCalls).toHaveLength(1);
  });
});

describe("receive: STOP and START", () => {
  it("silences the address on STOP and its kin, and only that one, until START", async () => {
    const { code } = await linkCode(VISITOR, "chat-1");
    await receive("sms", PHONE, `link ${code}`);
    const again = await linkCode(VISITOR, "chat-1");
    await receive("whatsapp", PHONE, `link ${again.code}`);

    for (const word of [
      "STOP",
      " stop ",
      "Unsubscribe",
      "CANCEL",
      "end",
      "Quit",
    ]) {
      expect(await receive("sms", PHONE, word), word).toBeNull();
    }
    expect(await receive("sms", PHONE, "When does it ship?")).toBeNull();
    expect(fake.doGenerateCalls).toHaveLength(0);
    expect(
      (await rows()).map((row) => [row.channel, row.opted_out]).sort(),
    ).toEqual([
      ["sms", true],
      ["whatsapp", false],
    ]);
    expect((await receive("whatsapp", PHONE, "Hi"))?.reply).toBe(
      "It ships Monday.",
    );

    expect(await receive("sms", PHONE, "start")).toEqual({
      reply: OPTED_IN,
      person: VISITOR,
      turn: false,
      tools: [],
    });
    expect((await receive("sms", PHONE, "When does it ship?"))?.person).toBe(
      VISITOR,
    );
  });

  it("silences a number it has never seen, which stays a person of its own", async () => {
    expect(await receive("sms", PHONE, "STOP")).toBeNull();
    expect(await rows()).toEqual([
      expect.objectContaining({ person: `sms:${PHONE}`, opted_out: true }),
    ]);
  });

  it("answers a sentence that only contains STOP as a question", async () => {
    expect((await receive("sms", PHONE, "Please stop the order"))?.reply).toBe(
      "It ships Monday.",
    );
  });
});

describe("receive: a turn", () => {
  it("answers a message that only starts with link as a question", async () => {
    for (const text of ["link dashboard", "Link it", "link ABCDEFG0"]) {
      expect((await receive("sms", PHONE, text))?.reply, text).toBe(
        "It ships Monday.",
      );
    }
    expect(await query("SELECT 1 FROM link_codes")).toEqual([]);
  });

  it("continues the linked conversation, and saves the question and the reply with the channel", async () => {
    await saveConversation(VISITOR, "chat-1", [
      said("m1", "My order is 4417."),
    ]);
    const { code } = await linkCode(VISITOR, "chat-1");
    await receive("whatsapp", PHONE, `link ${code}`);

    expect(
      (await receive("whatsapp", PHONE, "When does it ship?"))?.reply,
    ).toBe("It ships Monday.");

    expect(sent()).toEqual(["My order is 4417.", "When does it ship?"]);
    const saved = await loadConversation(VISITOR, "chat-1");
    expect(
      saved!.map((m) => [m.role, (m.metadata as { channel: string }).channel]),
    ).toEqual([
      ["user", "web"],
      ["user", "whatsapp"],
      ["assistant", "whatsapp"],
    ]);
  });

  it("gives a linked WorkBot user the tools of their role, and anyone else the tools for customers", async () => {
    const user = await createUser({
      name: "An employee",
      kind: "person",
      role: "employee",
    });
    const { code } = await linkCode(`user:${user.id}`, "chat-2");
    await receive("slack", "U0123ABCDE", `link ${code}`);
    await receive("slack", "U0123ABCDE", "Who is our printer vendor?");

    const visitorCode = await linkCode(VISITOR, "chat-3");
    await receive("sms", PHONE, `link ${visitorCode.code}`);
    await receive("sms", PHONE, "Who is our printer vendor?");

    expect(offered(0)).toEqual(
      expect.arrayContaining(["find_contact", "save_note"]),
    );
    expect(offered(1)).not.toContain("find_contact");
    expect(offered(1)).not.toContain("save_note");
  });

  it("keeps a number that never sent a code a person of its own, with its own conversation", async () => {
    // Someone else's conversation, stored under the id the number would be named by.
    await saveConversation(VISITOR, `whatsapp:${PHONE}`, [
      said("m1", "Visitor's secret"),
    ]);
    await saveConversation(VISITOR, "chat-1", [said("m2", "Another secret")]);

    await receive("whatsapp", PHONE, "Hi");
    await receive("whatsapp", PHONE, "And again");

    const [row] = await rows();
    expect(row!.person).toBe(`whatsapp:${PHONE}`);
    expect(row!.conversation).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent(0)).toEqual(["Hi"]);
    expect(sent(1)).toEqual(["Hi", "It ships Monday.", "And again"]);
    expect(offered(0)).not.toContain("find_contact");
    // The visitor's conversations are as they were.
    expect(await loadConversation(VISITOR, `whatsapp:${PHONE}`)).toHaveLength(
      1,
    );
    expect(await loadConversation(VISITOR, "chat-1")).toHaveLength(1);
  });

  it("saves nothing when the turn fails", async () => {
    model.current = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("overloaded");
      },
    });

    await expect(receive("sms", PHONE, "Hi")).rejects.toThrow();

    const [row] = await rows();
    expect(
      await loadConversation(
        row!.person as string,
        row!.conversation as string,
      ),
    ).toBeNull();
  });
});

describe("what a sender may be", () => {
  it("refuses any channel off the list, or an address not in its channel's form, and stores nothing", async () => {
    for (const [channel, address] of [
      ["web", PHONE],
      ["email", "ana@example.com"],
      ["WhatsApp", PHONE],
      ["sms", "15105550142"],
      ["sms", "+0105550142"],
      ["whatsapp", "+1 510 555 0142"],
      ["imessage", "ana@example.com"],
      ["slack", "u0123abcde"],
      ["slack", PHONE],
    ]) {
      await expect(
        receive(channel!, address!, "Hi"),
        `${channel} ${address}`,
      ).rejects.toThrow();
    }
    await expect(receive("sms", PHONE, "   ")).rejects.toThrow();
    await expect(receive("sms", PHONE, "Hi\u0000")).rejects.toThrow();
    expect(await rows()).toEqual([]);
  });
});

describe("Forget all", () => {
  it("also forgets the person's channels and codes", async () => {
    const { code } = await linkCode(VISITOR, "chat-1");
    await receive("sms", PHONE, `link ${code}`);
    await linkCode(VISITOR, "chat-1");

    await forgetAll(VISITOR);

    expect(await rows()).toEqual([]);
    expect(await query("SELECT 1 FROM link_codes")).toEqual([]);
  });

  it("keeps an address that sent STOP silent, detached from the person and their conversation", async () => {
    const { code } = await linkCode(VISITOR, "chat-1");
    await receive("sms", PHONE, `link ${code}`);
    await receive("sms", PHONE, "STOP");

    await forgetAll(VISITOR);

    const [row] = await rows();
    expect(row).toMatchObject({ person: `sms:${PHONE}`, opted_out: true });
    expect(row!.conversation).not.toBe("chat-1");
    expect(await receive("sms", PHONE, "Hello again")).toBeNull();
    expect(fake.doGenerateCalls).toHaveLength(0);
  });
});
