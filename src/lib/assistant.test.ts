import type { UIMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it } from "vitest";

import { answer, prepare } from "./assistant";
import { query } from "./db";
import { remember } from "./memory";
import { SYSTEM_PROMPT } from "./system-prompt";

const VISITOR = "c7c7c7c7-0000-4000-8000-000000000000";

/** A model that answers `text` in one piece and keeps what it was sent. */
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

const question: UIMessage = {
  id: "m1",
  role: "user",
  parts: [{ type: "text", text: "When does my order ship?" }],
};

beforeEach(async () => {
  await query("DELETE FROM memories");
  await query("DELETE FROM chat_notes");
});

describe("prepare and answer", () => {
  it("gives a channel that waits the same turn as the web: the cached prompt first, then the person, then the conversation", async () => {
    await remember(VISITOR, [
      { kind: "work", text: "The person orders for the Portland store." },
    ]);
    const model = replying("It ships Monday.");
    const turn = await prepare({
      model,
      tools: {},
      messages: Promise.resolve([question]),
      chatId: "chat-1",
      caller: "api",
      owner: VISITOR,
    });

    expect(await answer(turn)).toEqual({ text: "It ships Monday.", tools: [] });

    const [prompt, person, ...conversation] = model.doGenerateCalls[0]!.prompt;
    expect(prompt).toEqual({
      role: "system",
      content: SYSTEM_PROMPT,
      providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } },
    });
    expect(person!.role).toBe("system");
    expect(String(person!.content)).toContain(
      "The person orders for the Portland store.",
    );
    expect(conversation).toEqual([
      {
        role: "user",
        content: [{ type: "text", text: "When does my order ship?" }],
      },
    ]);
    expect(turn.label).toMatch(/^workbot\/system@/);
  });

  it("reads and keeps nothing about a caller with no person", async () => {
    const model = replying("Hello.");
    const turn = await prepare({
      model,
      tools: {},
      messages: Promise.resolve([question]),
      chatId: "chat-2",
      caller: "api",
      owner: undefined,
    });

    expect(turn.memoryNote).toBe("");
    await answer(turn);
    expect(
      model.doGenerateCalls[0]!.prompt.filter((m) => m.role === "system"),
    ).toHaveLength(1);
  });
});
