import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SYSTEM_PROMPT } from "@/lib/system-prompt";

import { POST } from "./route";
import { ErrorResponseSchema } from "./types";

// The real chatTools and streamChat; only the model is replaced by the SDK's fake.
const model = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/chat", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/chat")>();
  return {
    ...actual,
    chatModel: () => {
      if (model.current instanceof Error) throw model.current;
      return model.current;
    },
  };
});

const usage = {
  inputTokens: {
    total: 3,
    noCache: 3,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

/** One model step: either text, or a calculator call. */
function step(kind: "text" | "tool") {
  const chunks: unknown[] =
    kind === "text"
      ? [
          { type: "text-start", id: "t1" },
          { type: "text-delta", id: "t1", delta: "Hello" },
          { type: "text-delta", id: "t1", delta: ", world!" },
          { type: "text-end", id: "t1" },
          {
            type: "finish",
            finishReason: { unified: "stop", raw: undefined },
            usage,
          },
        ]
      : [
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "calculator",
            input: '{"expression":"1234 * 5678"}',
          },
          {
            type: "finish",
            finishReason: { unified: "tool-calls", raw: undefined },
            usage,
          },
        ];
  return { stream: simulateReadableStream({ chunks }) } as never;
}

/** A fake model that answers each step with the next of `steps`, repeating the last. */
function fakeModel(...steps: ("text" | "tool")[]) {
  let calls = 0;
  return new MockLanguageModelV4({
    doStream: async () => step(steps[Math.min(calls++, steps.length - 1)]!),
  });
}

const userMessage = {
  id: "m1",
  role: "user",
  parts: [{ type: "text", text: "Hi" }],
};

function post(body: unknown) {
  return POST(
    new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

/** The JSON events of a UI message stream (SSE `data:` lines), without `[DONE]`. */
async function events(response: Response) {
  const text = await response.text();
  expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true);
  return text
    .split("\n")
    .filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
    .map((line) => JSON.parse(line.slice("data: ".length)));
}

beforeEach(() => {
  model.current = fakeModel("text");
});

describe("POST /api/chat", () => {
  it("answers a UI message stream: start, the text deltas, finish", async () => {
    const response = await post({ id: "chat-1", messages: [userMessage] });

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/event-stream");
    expect(response.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");
    expect(response.headers.get("Cache-Control")).toBe("no-store");

    const types = (await events(response)).map((event) => event.type);
    expect(types).toEqual([
      "start",
      "start-step",
      "text-start",
      "text-delta",
      "text-delta",
      "text-end",
      "finish-step",
      "finish",
    ]);
  });

  it("sends the model the system prompt, the conversation and every tool", async () => {
    const fake = fakeModel("text");
    model.current = fake;
    await (await post({ id: "chat-1", messages: [userMessage] })).text();

    const [call] = fake.doStreamCalls;
    expect(call!.prompt[0]).toEqual({ role: "system", content: SYSTEM_PROMPT });
    expect(call!.prompt[1]).toMatchObject({
      role: "user",
      content: [{ type: "text", text: "Hi" }],
    });
    expect(call!.tools?.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["calculator", "read_url", "save_note"]),
    );
  });

  it("runs a tool call and streams its input and output, then the answer", async () => {
    model.current = fakeModel("tool", "text");
    const all = await events(
      await post({ id: "chat-1", messages: [userMessage] }),
    );

    expect(all).toContainEqual(
      expect.objectContaining({
        type: "tool-input-available",
        toolName: "calculator",
        input: { expression: "1234 * 5678" },
      }),
    );
    expect(all).toContainEqual(
      expect.objectContaining({
        type: "tool-output-available",
        output: "7006652",
      }),
    );
    expect(all.filter((event) => event.type === "start-step")).toHaveLength(2);
  });

  it("stops after 8 steps, like the terminal's 8 tool rounds", async () => {
    const fake = fakeModel("tool");
    model.current = fake;
    await (await post({ id: "chat-1", messages: [userMessage] })).text();
    expect(fake.doStreamCalls).toHaveLength(8);
  });

  it("answers 400 naming the id when the body has none", async () => {
    const response = await post({ messages: [userMessage] });

    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = ErrorResponseSchema.parse(await response.json());
    expect(body.issues.map((issue) => issue.path)).toContainEqual(["id"]);
  });

  it("answers 400 naming the parts when a message has none", async () => {
    const response = await post({
      id: "chat-1",
      messages: [{ id: "m1", role: "user" }],
    });

    expect(response.status).toBe(400);
    const body = ErrorResponseSchema.parse(await response.json());
    expect(body.issues[0]).toMatchObject({
      code: "invalid_messages",
      path: ["messages"],
    });
    expect(body.issues[0]!.message).toContain("parts");
  });

  it("answers 400 for a tool part whose input does not match the tool", async () => {
    const response = await post({
      id: "chat-1",
      messages: [
        userMessage,
        {
          id: "m2",
          role: "assistant",
          parts: [
            {
              type: "tool-calculator",
              toolCallId: "call-1",
              state: "output-available",
              input: { expression: 42 },
              output: "42",
            },
          ],
        },
      ],
    });
    expect(response.status).toBe(400);
  });

  it("skips a tool call the client stopped before it finished, instead of failing", async () => {
    const fake = fakeModel("text");
    model.current = fake;
    const response = await post({
      id: "chat-1",
      messages: [
        userMessage,
        {
          id: "m2",
          role: "assistant",
          parts: [
            {
              type: "tool-calculator",
              toolCallId: "call-1",
              state: "input-available",
              input: { expression: "1 + 1" },
            },
          ],
        },
        {
          id: "m3",
          role: "user",
          parts: [{ type: "text", text: "Never mind" }],
        },
      ],
    });

    expect(response.status).toBe(200);
    await response.text();
    expect(JSON.stringify(fake.doStreamCalls[0]!.prompt)).not.toContain(
      "call-1",
    );
  });

  it("answers 400 when the body is not JSON or has no messages", async () => {
    expect((await post("{not json")).status).toBe(400);
    expect((await post({ id: "chat-1", messages: [] })).status).toBe(400);
  });

  it("answers 503 when the configured provider can't serve the web chat", async () => {
    const { ChatModelError } = await import("@/lib/chat");
    model.current = new ChatModelError("no AI SDK adapter");
    const response = await post({ id: "chat-1", messages: [userMessage] });

    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(ErrorResponseSchema.parse(await response.json()).error).toBe(
      "no AI SDK adapter",
    );
  });
});
