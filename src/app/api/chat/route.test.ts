import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SYSTEM_PROMPT } from "@/lib/system-prompt";

import { POST } from "./route";
import { ErrorResponseSchema, MAX_BODY_BYTES, MAX_MESSAGES } from "./types";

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

function post(body: unknown, init: RequestInit = {}) {
  return POST(
    new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
      ...init,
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
  // The route logs the details it keeps from callers.
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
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
    // The SDK's detail goes to the server log, not to the caller.
    expect(body.issues[0]!.message).toBe(
      "The messages are not valid UI messages.",
    );
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("parts"));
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

  it(`answers 400 for more than ${MAX_MESSAGES} messages`, async () => {
    const messages = Array.from({ length: MAX_MESSAGES + 1 }, (_, index) => ({
      ...userMessage,
      id: `m${index}`,
    }));
    const response = await post({ id: "chat-1", messages });
    expect(response.status).toBe(400);
    const body = ErrorResponseSchema.parse(await response.json());
    expect(body.issues[0]!.path).toEqual(["messages"]);
  });

  it("answers 400 for a body over 200 KB, by its length or its declared length", async () => {
    const big = {
      id: "chat-1",
      messages: [
        {
          ...userMessage,
          parts: [{ type: "text", text: "x".repeat(MAX_BODY_BYTES) }],
        },
      ],
    };
    const response = await post(big);
    expect(response.status).toBe(400);
    expect(
      ErrorResponseSchema.parse(await response.json()).issues[0]!.code,
    ).toBe("too_big");

    const declared = await post(
      { id: "chat-1", messages: [userMessage] },
      {
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(MAX_BODY_BYTES + 1),
        },
      },
    );
    expect(declared.status).toBe(400);
  });

  it("caps each step at 4,000 output tokens", async () => {
    const fake = fakeModel("text");
    model.current = fake;
    await (await post({ id: "chat-1", messages: [userMessage] })).text();
    expect(fake.doStreamCalls[0]!.maxOutputTokens).toBe(4_000);
  });

  it("stops the model when the client disconnects", async () => {
    const fake = fakeModel("text");
    model.current = fake;
    const controller = new AbortController();
    const response = await post(
      { id: "chat-1", messages: [userMessage] },
      { signal: controller.signal },
    );
    await response.text();
    const signal = fake.doStreamCalls[0]!.abortSignal!;
    expect(signal.aborted).toBe(false);
    controller.abort();
    expect(signal.aborted).toBe(true);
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
    // The configuration stays in the server log.
    expect(ErrorResponseSchema.parse(await response.json()).error).toBe(
      "The chat is not available right now.",
    );
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("no AI SDK adapter"),
    );
  });
});
