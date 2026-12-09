import Anthropic from "@anthropic-ai/sdk";
import type {
  RawContentBlockDeltaEvent,
  RawMessageStreamEvent,
} from "@anthropic-ai/sdk/resources/messages";
import { describe, expect, it } from "vitest";

import { anthropic, ANTHROPIC_MODELS, MAX_RETRIES } from "@/lib/providers";

/** A server-sent event stream of the given Messages API events, as the API sends it. */
function eventStream(events: RawMessageStreamEvent[]): Response {
  const body = events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");
  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
}

function textDelta(text: string): RawContentBlockDeltaEvent {
  return {
    type: "content_block_delta",
    index: 0,
    delta: { type: "text_delta", text },
  };
}

/** A reply of "Hello, world!" in three deltas; usage differs between start and end. */
const REPLY: RawMessageStreamEvent[] = [
  {
    type: "message_start",
    message: {
      id: "msg_test",
      type: "message",
      role: "assistant",
      model: "claude-haiku-5-5",
      content: [],
      container: null,
      diagnostics: null,
      stop_details: null,
      stop_reason: null,
      stop_sequence: null,
      usage: {
        cache_creation: null,
        cache_creation_input_tokens: null,
        cache_read_input_tokens: null,
        inference_geo: null,
        input_tokens: 1,
        output_tokens: 1,
        output_tokens_details: null,
        server_tool_use: null,
        service_tier: null,
        speed: null,
      },
    },
  },
  {
    type: "content_block_start",
    index: 0,
    content_block: { type: "text", text: "", citations: null },
  },
  textDelta("Hello"),
  textDelta(", "),
  textDelta("world!"),
  { type: "content_block_stop", index: 0 },
  {
    type: "message_delta",
    delta: {
      container: null,
      stop_details: null,
      stop_reason: "end_turn",
      stop_sequence: null,
    },
    usage: {
      cache_creation_input_tokens: null,
      cache_read_input_tokens: null,
      input_tokens: 12,
      output_tokens: 7,
      output_tokens_details: null,
      server_tool_use: null,
    },
  },
  { type: "message_stop" },
];

/** A fake fetch that records each request body and answers with `respond()`. */
function fakeFetch(respond: () => Response) {
  const bodies: Record<string, unknown>[] = [];
  const fetch = async (_url: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return respond();
  };
  return { fetch: fetch as typeof globalThis.fetch, bodies };
}

const COMPLETION = {
  system: "Be brief.",
  messages: [{ role: "user" as const, content: "Say hello." }],
};

describe("anthropic", () => {
  it("offers Claude Haiku 5.5 first, as the default, with prices per million tokens", () => {
    const provider = anthropic({ apiKey: "test" });
    expect(provider.name).toBe("anthropic");
    expect(provider.models[0]).toEqual({
      id: "claude-haiku-5-5",
      inputPrice: 0.1,
      outputPrice: 0.5,
    });
    expect(provider.models.map((model) => model.id)).toEqual([
      "claude-haiku-5-5",
      "claude-sonnet-5-5",
      "claude-opus-5-5",
    ]);
  });

  it("passes the text deltas to onText in order", async () => {
    const { fetch } = fakeFetch(() => eventStream(REPLY));
    const texts: string[] = [];
    await anthropic({ apiKey: "test", fetch }).stream(COMPLETION, (text) =>
      texts.push(text),
    );
    expect(texts).toEqual(["Hello", ", ", "world!"]);
  });

  it("resolves with the usage from the final message_delta event", async () => {
    const { fetch } = fakeFetch(() => eventStream(REPLY));
    const usage = await anthropic({ apiKey: "test", fetch }).stream(
      COMPLETION,
      () => {},
    );
    expect(usage).toEqual({ inputTokens: 12, outputTokens: 7 });
  });

  it("sends the default model, the messages, max tokens and stream: true", async () => {
    const { fetch, bodies } = fakeFetch(() => eventStream(REPLY));
    await anthropic({ apiKey: "test", fetch }).stream(COMPLETION, () => {});
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      model: ANTHROPIC_MODELS[0].id,
      system: "Be brief.",
      messages: COMPLETION.messages,
      max_tokens: 64_000,
      stream: true,
    });
  });

  it("sends the model and max tokens a completion asks for", async () => {
    const { fetch, bodies } = fakeFetch(() => eventStream(REPLY));
    await anthropic({ apiKey: "test", fetch }).stream(
      { ...COMPLETION, model: "claude-opus-5-5", maxTokens: 100 },
      () => {},
    );
    expect(bodies[0]).toMatchObject({
      model: "claude-opus-5-5",
      max_tokens: 100,
    });
  });

  it(`retries a rate limit ${MAX_RETRIES} times before giving up`, async () => {
    const { fetch, bodies } = fakeFetch(
      () =>
        new Response(
          JSON.stringify({
            type: "error",
            error: { type: "rate_limit_error", message: "Slow down" },
          }),
          {
            status: 429,
            headers: {
              "content-type": "application/json",
              "retry-after-ms": "1",
            },
          },
        ),
    );
    await expect(
      anthropic({ apiKey: "test", fetch }).stream(COMPLETION, () => {}),
    ).rejects.toBeInstanceOf(Anthropic.RateLimitError);
    expect(MAX_RETRIES).toBe(3);
    expect(bodies).toHaveLength(1 + MAX_RETRIES);
  });
  it("counts prompt-cache reads and writes as input tokens", async () => {
    const cached = REPLY.map((event) =>
      event.type === "message_delta"
        ? {
            ...event,
            usage: {
              ...event.usage,
              cache_read_input_tokens: 100,
              cache_creation_input_tokens: 5,
            },
          }
        : event,
    );
    const { fetch } = fakeFetch(() => eventStream(cached));
    const usage = await anthropic({ apiKey: "test", fetch }).stream(
      COMPLETION,
      () => {},
    );
    expect(usage).toEqual({ inputTokens: 117, outputTokens: 7 });
  });

  it("rejects a model that is not in the list, without sending a request", async () => {
    const { fetch, bodies } = fakeFetch(() => eventStream(REPLY));
    await expect(
      anthropic({ apiKey: "test", fetch }).stream(
        { ...COMPLETION, model: "claude-haiku-typo" },
        () => {},
      ),
    ).rejects.toThrow('Unknown Anthropic model "claude-haiku-typo"');
    expect(bodies).toHaveLength(0);
  });

  it("leaves an empty system prompt out of the request body", async () => {
    const { fetch, bodies } = fakeFetch(() => eventStream(REPLY));
    await anthropic({ apiKey: "test", fetch }).stream(
      { ...COMPLETION, system: "" },
      () => {},
    );
    expect(bodies[0]).not.toHaveProperty("system");
  });

  it("retries a server error and streams the reply that follows", async () => {
    let calls = 0;
    const { fetch, bodies } = fakeFetch(() =>
      ++calls === 1
        ? new Response(
            JSON.stringify({
              type: "error",
              error: { type: "api_error", message: "Internal error" },
            }),
            {
              status: 500,
              headers: {
                "content-type": "application/json",
                "retry-after-ms": "1",
              },
            },
          )
        : eventStream(REPLY),
    );
    const texts: string[] = [];
    const usage = await anthropic({ apiKey: "test", fetch }).stream(
      COMPLETION,
      (text) => texts.push(text),
    );
    expect(bodies).toHaveLength(2);
    expect(texts.join("")).toBe("Hello, world!");
    expect(usage).toEqual({ inputTokens: 12, outputTokens: 7 });
  });

  it("rejects when the stream reports an error partway through", async () => {
    const { fetch } = fakeFetch(() => {
      const events = REPLY.slice(0, 3)
        .map(
          (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
        )
        .join("");
      const error = JSON.stringify({
        type: "error",
        error: { type: "overloaded_error", message: "Overloaded" },
      });
      return new Response(`${events}event: error\ndata: ${error}\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    });
    const texts: string[] = [];
    await expect(
      anthropic({ apiKey: "test", fetch }).stream(COMPLETION, (text) =>
        texts.push(text),
      ),
    ).rejects.toBeInstanceOf(Anthropic.APIError);
    expect(texts).toEqual(["Hello"]);
  });
});
