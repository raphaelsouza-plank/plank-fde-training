import Anthropic from "@anthropic-ai/sdk";
import type {
  RawContentBlockDeltaEvent,
  RawMessageStreamEvent,
} from "@anthropic-ai/sdk/resources/messages";
import { describe, expect, it } from "vitest";

import {
  anthropic,
  ANTHROPIC_MODELS,
  MAX_RETRIES,
  ollama,
  openaiCompatible,
  costOf,
  priceOf,
} from "@/lib/providers";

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
    expect(provider.accepts).toEqual(["effort"]);
    expect(provider.models[0]).toEqual({
      id: "claude-haiku-5-5",
      inputPrice: 0.1,
      outputPrice: 0.5,
      cacheReadRate: 0.1,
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
    await anthropic({ apiKey: "test", fetch }).stream(COMPLETION, {
      text: (text) => texts.push(text),
    });
    expect(texts).toEqual(["Hello", ", ", "world!"]);
  });

  it("resolves with the usage from the final message_delta event", async () => {
    const { fetch } = fakeFetch(() => eventStream(REPLY));
    const usage = await anthropic({ apiKey: "test", fetch }).stream(
      COMPLETION,
      { text: () => {} },
    );
    expect(usage).toEqual({ inputTokens: 12, outputTokens: 7 });
  });

  it("sends the default model, the messages, max tokens and stream: true", async () => {
    const { fetch, bodies } = fakeFetch(() => eventStream(REPLY));
    await anthropic({ apiKey: "test", fetch }).stream(COMPLETION, {
      text: () => {},
    });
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
      { text: () => {} },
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
      anthropic({ apiKey: "test", fetch }).stream(COMPLETION, {
        text: () => {},
      }),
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
      { text: () => {} },
    );
    expect(usage).toEqual({ inputTokens: 117, outputTokens: 7 });
  });

  it("rejects a model that is not in the list, without sending a request", async () => {
    const { fetch, bodies } = fakeFetch(() => eventStream(REPLY));
    await expect(
      anthropic({ apiKey: "test", fetch }).stream(
        { ...COMPLETION, model: "claude-haiku-typo" },
        { text: () => {} },
      ),
    ).rejects.toThrow('Unknown Anthropic model "claude-haiku-typo"');
    expect(bodies).toHaveLength(0);
  });

  it("leaves an empty system prompt out of the request body", async () => {
    const { fetch, bodies } = fakeFetch(() => eventStream(REPLY));
    await anthropic({ apiKey: "test", fetch }).stream(
      { ...COMPLETION, system: "" },
      { text: () => {} },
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
      { text: (text) => texts.push(text) },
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
      anthropic({ apiKey: "test", fetch }).stream(COMPLETION, {
        text: (text) => texts.push(text),
      }),
    ).rejects.toBeInstanceOf(Anthropic.APIError);
    expect(texts).toEqual(["Hello"]);
  });

  it("sends an effort as output_config.effort", async () => {
    const { fetch, bodies } = fakeFetch(() => eventStream(REPLY));
    await anthropic({ apiKey: "test", fetch }).stream(
      { ...COMPLETION, effort: "low" },
      { text: () => {} },
    );
    expect(bodies[0]).toMatchObject({ output_config: { effort: "low" } });
  });

  it("rejects a temperature, which Claude models refuse, without sending a request", async () => {
    const { fetch, bodies } = fakeFetch(() => eventStream(REPLY));
    await expect(
      anthropic({ apiKey: "test", fetch }).stream(
        { ...COMPLETION, temperature: 0.5 },
        { text: () => {} },
      ),
    ).rejects.toThrow("Claude models don't accept a temperature");
    expect(bodies).toHaveLength(0);
  });
});

/** A Chat Completions stream: one chunk per text piece, then a usage-only chunk. */
function chatStream(texts: string[], usage = { prompt: 30, completion: 4 }) {
  const chunk = (fields: object) =>
    `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 0, model: "llama3.2:1b", ...fields })}\n\n`;
  const body =
    texts
      .map((text) =>
        chunk({
          choices: [
            { index: 0, delta: { content: text }, finish_reason: null },
          ],
        }),
      )
      .join("") +
    chunk({
      choices: [],
      usage: {
        prompt_tokens: usage.prompt,
        completion_tokens: usage.completion,
        total_tokens: usage.prompt + usage.completion,
      },
    }) +
    "data: [DONE]\n\n";
  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
}

const LOCAL_MODELS = [{ id: "llama3.2:1b" }, { id: "qwen3:0.6b" }] as const;

describe("openaiCompatible", () => {
  it("streams the text deltas in order and resolves with the usage chunk", async () => {
    const { fetch } = fakeFetch(() => chatStream(["Hel", "lo!"]));
    const provider = openaiCompatible({
      name: "ollama",
      baseURL: "http://localhost:11434/v1",
      models: LOCAL_MODELS,
      fetch,
    });
    const texts: string[] = [];
    const usage = await provider.stream(COMPLETION, {
      text: (text) => texts.push(text),
    });
    expect(provider.name).toBe("ollama");
    expect(texts).toEqual(["Hel", "lo!"]);
    expect(usage).toEqual({ inputTokens: 30, outputTokens: 4 });
  });

  it("sends the system prompt first, the model, the options and stream_options", async () => {
    const { fetch, bodies } = fakeFetch(() => chatStream(["ok"]));
    await openaiCompatible({
      name: "ollama",
      baseURL: "http://localhost:11434/v1",
      models: LOCAL_MODELS,
      fetch,
    }).stream(
      {
        ...COMPLETION,
        model: "qwen3:0.6b",
        effort: "low",
        temperature: 0.2,
        maxTokens: 300,
      },
      { text: () => {} },
    );
    expect(bodies[0]).toEqual({
      model: "qwen3:0.6b",
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 300,
      reasoning_effort: "low",
      temperature: 0.2,
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "Say hello." },
      ],
    });
  });

  it("marks the usage as unreported when the server sends no usage chunk", async () => {
    const { fetch } = fakeFetch(
      () =>
        new Response(
          `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 0, model: "llama3.2:1b", choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
    const usage = await openaiCompatible({
      name: "ollama",
      baseURL: "http://localhost:11434/v1",
      models: LOCAL_MODELS,
      fetch,
    }).stream(COMPLETION, { text: () => {} });
    expect(usage).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      unreported: true,
    });
  });

  it("rejects a model that is not in the list, without sending a request", async () => {
    const { fetch, bodies } = fakeFetch(() => chatStream(["ok"]));
    await expect(
      openaiCompatible({
        name: "ollama",
        baseURL: "http://localhost:11434/v1",
        models: LOCAL_MODELS,
        fetch,
      }).stream({ ...COMPLETION, model: "gpt-5" }, { text: () => {} }),
    ).rejects.toThrow('Unknown ollama model "gpt-5"');
    expect(bodies).toHaveLength(0);
  });
});

describe("ollama", () => {
  /** A fake Ollama server: GET /models lists `ids`; anything else streams "ok". */
  function fakeOllama(ids: string[]) {
    const urls: string[] = [];
    const fetch = (async (url: RequestInfo | URL) => {
      urls.push(String(url));
      if (String(url).endsWith("/models")) {
        return Response.json({
          object: "list",
          data: ids.map((id) => ({
            id,
            object: "model",
            created: 0,
            owned_by: "library",
          })),
        });
      }
      return chatStream(["ok"]);
    }) as typeof globalThis.fetch;
    return { fetch, urls };
  }

  it("offers the pulled models, sorted, without prices", async () => {
    const { fetch, urls } = fakeOllama(["qwen3:0.6b", "llama3.2:1b"]);
    const provider = await ollama({ fetch });
    expect(urls[0]).toBe("http://localhost:11434/v1/models");
    expect(provider.name).toBe("ollama");
    expect(provider.models).toEqual([
      { id: "llama3.2:1b" },
      { id: "qwen3:0.6b" },
    ]);
    // Ollama rejects reasoning_effort on models that don't think, so it never gets one.
    expect(provider.accepts).toEqual(["temperature"]);
  });

  it("says to pull a model when none is pulled", async () => {
    await expect(ollama({ fetch: fakeOllama([]).fetch })).rejects.toThrow(
      "Ollama has no models. Pull one with `ollama pull <model>`.",
    );
  });

  it("says to start Ollama when nothing answers", async () => {
    const fetch = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof globalThis.fetch;
    await expect(ollama({ fetch })).rejects.toThrow(
      "Ollama is not running at http://localhost:11434/v1",
    );
  });
});

describe("costOf", () => {
  it("prices a call from the table, cached input at its own rate", () => {
    // Haiku: $0.10 in and $0.50 out per million tokens.
    expect(
      costOf("claude-haiku-5-5", { inputTokens: 1_000, outputTokens: 100 }),
    ).toBeCloseTo((1_000 * 0.1 + 100 * 0.5) / 1_000_000, 12);
    // 800 of the 1,000 read from the cache, at a tenth.
    expect(
      costOf("claude-haiku-5-5", {
        inputTokens: 1_000,
        outputTokens: 0,
        inputTokenDetails: { cacheReadTokens: 800 },
      }),
    ).toBeCloseTo(((200 + 800 * 0.1) * 0.1) / 1_000_000, 12);
  });

  it("reads the cache at a twentieth of input on Sonnet and Opus, and writes at 1.25 times", () => {
    // Sonnet: $2 in. 600 read at a twentieth, 200 written at 1.25 times, 200 fresh.
    expect(
      costOf("claude-sonnet-5-5", {
        inputTokens: 1_000,
        outputTokens: 0,
        inputTokenDetails: { cacheReadTokens: 600, cacheWriteTokens: 200 },
      }),
    ).toBeCloseTo(((200 + 600 * 0.05 + 200 * 1.25) * 2) / 1_000_000, 12);
    // Opus: $4 in, 1,000 read at a twentieth.
    expect(
      costOf("claude-opus-5-5", {
        inputTokens: 1_000,
        outputTokens: 0,
        inputTokenDetails: { cacheReadTokens: 1_000 },
      }),
    ).toBeCloseTo((1_000 * 0.05 * 4) / 1_000_000, 12);
  });

  it("costs 0 for a model with no published price, as /cost shows it", () => {
    expect(costOf("llama3.2", { inputTokens: 1_000, outputTokens: 100 })).toBe(
      0,
    );
  });
});

describe("priceOf", () => {
  it("gives a listed model's prices per million tokens and its cache-read rate", () => {
    expect(priceOf("claude-haiku-5-5")).toEqual({
      inputPrice: 0.1,
      outputPrice: 0.5,
      cacheReadRate: 0.1,
    });
    expect(priceOf("claude-sonnet-5-5")).toEqual({
      inputPrice: 2,
      outputPrice: 10,
      cacheReadRate: 0.05,
    });
    expect(priceOf("claude-opus-5-5")).toEqual({
      inputPrice: 4,
      outputPrice: 20,
      cacheReadRate: 0.05,
    });
  });

  it("gives undefined for a model the list doesn't have", () => {
    expect(priceOf("gpt-4o")).toBeUndefined();
  });
});
