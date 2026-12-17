import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  anthropic,
  MAX_TOOL_ROUNDS,
  openaiCompatible,
  runTool,
  type ToolCall,
} from "@/lib/providers";
import { calculator, tool } from "@/lib/tools";

/**
 * The tool loop, tested on recorded streams: each fake server answers with the exact
 * events the real API sends, and records every request body, so the tests can check what
 * goes back to the model. Nothing touches the network.
 */

/** A server-sent event stream: one `event:`/`data:` pair per event (Anthropic). */
function anthropicStream(events: object[]): Response {
  return new Response(
    events
      .map(
        (event) =>
          `event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`,
      )
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** A Chat Completions stream: one `data:` line per chunk, then `[DONE]` (OpenAI format). */
function chatStream(chunks: object[]): Response {
  return new Response(
    chunks
      .map(
        (chunk) =>
          `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "llama3.2:1b", ...chunk })}\n\n`,
      )
      .join("") + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** A fetch that answers request n with `responses[n]` (the last one repeats). */
function recordedFetch(responses: (() => Response)[]) {
  const bodies: Record<string, unknown>[] = [];
  const fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    const respond = responses[Math.min(bodies.length, responses.length) - 1]!;
    return respond();
  }) as typeof globalThis.fetch;
  return { fetch, bodies };
}

const QUESTION = {
  messages: [{ role: "user" as const, content: "What is 1234 * 5678?" }],
};

/** Collects the text and tool calls a stream reports. */
function collector() {
  const texts: string[] = [];
  const calls: ToolCall[] = [];
  return {
    texts,
    calls,
    events: {
      text: (delta: string) => texts.push(delta),
      tool: (call: ToolCall) => calls.push(call),
    },
  };
}

// --- Anthropic recordings -------------------------------------------------------------

const start = (input: number) => ({
  type: "message_start",
  message: {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-haiku-5-5",
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: input, output_tokens: 1 },
  },
});

const end = (stopReason: string, output: number) => [
  {
    type: "message_delta",
    delta: { stop_reason: stopReason, stop_sequence: null },
    usage: { output_tokens: output },
  },
  { type: "message_stop" },
];

/** Claude asks for the calculator; its input arrives as JSON in two pieces. */
const ANTHROPIC_TOOL_USE = [
  start(400),
  {
    type: "content_block_start",
    index: 0,
    content_block: {
      type: "tool_use",
      id: "toolu_01",
      name: "calculator",
      input: {},
    },
  },
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "input_json_delta", partial_json: '{"expression": ' },
  },
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "input_json_delta", partial_json: '"1234 * 5678"}' },
  },
  { type: "content_block_stop", index: 0 },
  ...end("tool_use", 30),
];

/** Claude's answer after the tool result. */
const ANTHROPIC_ANSWER = [
  start(450),
  {
    type: "content_block_start",
    index: 0,
    content_block: { type: "text", text: "" },
  },
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "text_delta", text: "1234 × 5678 = " },
  },
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "text_delta", text: "7,006,652." },
  },
  { type: "content_block_stop", index: 0 },
  ...end("end_turn", 12),
];

/** Cut off at max_tokens in the middle of the tool call's input. */
const ANTHROPIC_CUT_OFF = [
  start(400),
  {
    type: "content_block_start",
    index: 0,
    content_block: {
      type: "tool_use",
      id: "toolu_01",
      name: "calculator",
      input: {},
    },
  },
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "input_json_delta", partial_json: '{"expression": "1234 *' },
  },
  { type: "content_block_stop", index: 0 },
  ...end("max_tokens", 5),
];

describe("runTool", () => {
  const failing = tool({
    name: "failing",
    description: "Always fails. Call it to test.",
    input: z.object({}),
    run: () => {
      throw new Error("the service is down");
    },
  });
  const tools = [calculator, failing];

  it("runs the tool with its parsed input", async () => {
    expect(
      await runTool(tools, "calculator", { expression: "1234 * 5678" }),
    ).toEqual({
      name: "calculator",
      input: { expression: "1234 * 5678" },
      result: "7006652",
      isError: false,
    });
  });

  it("returns an unknown tool as an error result, naming the real ones", async () => {
    expect(await runTool(tools, "weather", {})).toMatchObject({
      isError: true,
      result: 'Unknown tool "weather". The tools are: calculator, failing.',
    });
  });

  it("returns invalid input as an error result, naming the field", async () => {
    const call = await runTool(tools, "calculator", { expression: 42 });
    expect(call.isError).toBe(true);
    expect(call.result).toMatch(/^Invalid input for calculator: expression: /);
  });

  it("returns what a tool throws as an error result, never an exception", async () => {
    await expect(runTool(tools, "failing", {})).resolves.toMatchObject({
      isError: true,
      result: "failing failed: the service is down",
    });
    await expect(
      runTool(tools, "calculator", { expression: "1 / 0" }),
    ).resolves.toMatchObject({
      isError: true,
      result: "calculator failed: Division by zero.",
    });
  });
});

describe("anthropic: the tool loop", () => {
  it("runs a tool round trip and sends back the exact tool_result block", async () => {
    const { fetch, bodies } = recordedFetch([
      () => anthropicStream(ANTHROPIC_TOOL_USE),
      () => anthropicStream(ANTHROPIC_ANSWER),
    ]);
    const { texts, calls, events } = collector();
    const usage = await anthropic({ apiKey: "test", fetch }).stream(
      { ...QUESTION, tools: [calculator] },
      events,
    );

    expect(bodies).toHaveLength(2);
    // The first request offers the tool, with its JSON Schema but no $schema key.
    expect(bodies[0]!.tools).toEqual([
      {
        name: "calculator",
        description: calculator.description,
        input_schema: {
          type: "object",
          properties: {
            expression: {
              type: "string",
              description: expect.any(String),
            },
          },
          required: ["expression"],
          additionalProperties: false,
        },
      },
    ]);
    // The second sends the question, Claude's tool_use turn unchanged, then the result.
    expect(bodies[1]!.messages).toEqual([
      { role: "user", content: "What is 1234 * 5678?" },
      {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "toolu_01",
            name: "calculator",
            input: { expression: "1234 * 5678" },
          },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "toolu_01", content: "7006652" },
        ],
      },
    ]);
    expect(calls).toEqual([
      {
        name: "calculator",
        input: { expression: "1234 * 5678" },
        result: "7006652",
        isError: false,
      },
    ]);
    expect(texts.join("")).toBe("1234 × 5678 = 7,006,652.");
    expect(usage).toEqual({ inputTokens: 850, outputTokens: 42 });
  });

  it("sends an error result back with is_error, and the model goes on", async () => {
    const unknown = ANTHROPIC_TOOL_USE.map((event) =>
      event.type === "content_block_start"
        ? {
            ...event,
            content_block: {
              type: "tool_use",
              id: "toolu_01",
              name: "weather",
              input: {},
            },
          }
        : event,
    );
    const { fetch, bodies } = recordedFetch([
      () => anthropicStream(unknown),
      () => anthropicStream(ANTHROPIC_ANSWER),
    ]);
    const { calls, events } = collector();
    await anthropic({ apiKey: "test", fetch }).stream(
      { ...QUESTION, tools: [calculator] },
      events,
    );
    expect(calls[0]).toMatchObject({ name: "weather", isError: true });
    expect((bodies[1]!.messages as object[]).at(-1)).toEqual({
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_01",
          content: 'Unknown tool "weather". The tools are: calculator.',
          is_error: true,
        },
      ],
    });
  });

  it("runs nothing when the reply is cut off at max_tokens inside a tool call", async () => {
    let ran = 0;
    const counted = tool({
      name: "calculator",
      description: "Counts runs. Call it to test.",
      input: z.object({ expression: z.string() }),
      run: () => {
        ran += 1;
        return "0";
      },
    });
    const { fetch, bodies } = recordedFetch([
      () => anthropicStream(ANTHROPIC_CUT_OFF),
    ]);
    const { calls, events } = collector();
    const usage = await anthropic({ apiKey: "test", fetch }).stream(
      { ...QUESTION, tools: [counted] },
      events,
    );
    expect(bodies).toHaveLength(1);
    expect(ran).toBe(0);
    expect(calls).toEqual([]);
    expect(usage).toEqual({ inputTokens: 400, outputTokens: 5 });
  });

  it(`answers with tool_choice none after ${MAX_TOOL_ROUNDS} rounds of tools`, async () => {
    const { fetch, bodies } = recordedFetch([
      ...Array.from(
        { length: MAX_TOOL_ROUNDS },
        () => () => anthropicStream(ANTHROPIC_TOOL_USE),
      ),
      () => anthropicStream(ANTHROPIC_ANSWER),
    ]);
    const { texts, calls, events } = collector();
    const usage = await anthropic({ apiKey: "test", fetch }).stream(
      { ...QUESTION, tools: [calculator] },
      events,
    );

    expect(bodies).toHaveLength(MAX_TOOL_ROUNDS + 1);
    expect(calls).toHaveLength(MAX_TOOL_ROUNDS);
    const final = bodies[MAX_TOOL_ROUNDS]!;
    expect(final.tool_choice).toEqual({ type: "none" });
    expect(final.tools).toEqual(bodies[0]!.tools);
    // Every earlier request lets the model choose.
    expect(bodies.slice(0, -1).map((body) => body.tool_choice)).toEqual(
      Array(MAX_TOOL_ROUNDS).fill(undefined),
    );
    // The final request carries the 8th round's results, and its answer is the reply.
    const messages = final.messages as { role: string; content: unknown }[];
    expect(messages.at(-1)).toEqual({
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "toolu_01", content: "7006652" },
      ],
    });
    expect(texts.join("")).toBe("1234 × 5678 = 7,006,652.");
    expect(usage).toEqual({
      inputTokens: MAX_TOOL_ROUNDS * 400 + 450,
      outputTokens: MAX_TOOL_ROUNDS * 30 + 12,
    });
  });

  it("runs no tool on the final request, even if the model asks for one", async () => {
    const { fetch, bodies } = recordedFetch([
      () => anthropicStream(ANTHROPIC_TOOL_USE),
    ]);
    const { calls, events } = collector();
    await anthropic({ apiKey: "test", fetch }).stream(
      { ...QUESTION, tools: [calculator] },
      events,
    );
    expect(bodies).toHaveLength(MAX_TOOL_ROUNDS + 1);
    expect(calls).toHaveLength(MAX_TOOL_ROUNDS);
  });

  it("makes no extra request when the turn ends before the limit", async () => {
    for (const reply of [ANTHROPIC_ANSWER, ANTHROPIC_CUT_OFF]) {
      const { fetch, bodies } = recordedFetch([
        () => anthropicStream(ANTHROPIC_TOOL_USE),
        () => anthropicStream(reply),
      ]);
      await anthropic({ apiKey: "test", fetch }).stream(
        { ...QUESTION, tools: [calculator] },
        collector().events,
      );
      expect(bodies).toHaveLength(2);
      expect(bodies.every((body) => body.tool_choice === undefined)).toBe(true);
    }
  });

  it("ends the turn on any other stop reason, and sends no tools when there are none", async () => {
    const { fetch, bodies } = recordedFetch([
      () => anthropicStream(ANTHROPIC_ANSWER),
    ]);
    const { texts, events } = collector();
    await anthropic({ apiKey: "test", fetch }).stream(QUESTION, events);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toHaveProperty("tools");
    expect(texts.join("")).toBe("1234 × 5678 = 7,006,652.");
  });
});

// --- OpenAI-format (Chat Completions) recordings --------------------------------------

const toolCallChunks = (finish: string, argumentPieces: string[]) => [
  {
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call_1",
              type: "function",
              function: { name: "calculator", arguments: "" },
            },
          ],
        },
        finish_reason: null,
      },
    ],
  },
  ...argumentPieces.map((piece) => ({
    choices: [
      {
        index: 0,
        delta: { tool_calls: [{ index: 0, function: { arguments: piece } }] },
        finish_reason: null,
      },
    ],
  })),
  { choices: [{ index: 0, delta: {}, finish_reason: finish }] },
  {
    choices: [],
    usage: { prompt_tokens: 300, completion_tokens: 20, total_tokens: 320 },
  },
];

const OPENAI_TOOL_CALL = toolCallChunks("tool_calls", [
  '{"expression":',
  '"1234 * 5678"}',
]);
const OPENAI_CUT_OFF = toolCallChunks("length", ['{"expression":"1234']);
const OPENAI_ANSWER = [
  {
    choices: [
      { index: 0, delta: { content: "It is 7006652." }, finish_reason: null },
    ],
  },
  { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  {
    choices: [],
    usage: { prompt_tokens: 340, completion_tokens: 8, total_tokens: 348 },
  },
];

const local = (fetch: typeof globalThis.fetch) =>
  openaiCompatible({
    name: "ollama",
    baseURL: "http://localhost:11434/v1",
    models: [{ id: "llama3.2:1b" }],
    fetch,
  });

describe("openaiCompatible: the tool loop", () => {
  it('runs a tool round trip and sends back the exact role: "tool" message', async () => {
    const { fetch, bodies } = recordedFetch([
      () => chatStream(OPENAI_TOOL_CALL),
      () => chatStream(OPENAI_ANSWER),
    ]);
    const { texts, calls, events } = collector();
    const usage = await local(fetch).stream(
      { ...QUESTION, system: "Be brief.", tools: [calculator] },
      events,
    );

    expect(bodies).toHaveLength(2);
    expect(bodies[0]!.tools).toEqual([
      {
        type: "function",
        function: {
          name: "calculator",
          description: calculator.description,
          parameters: expect.objectContaining({
            type: "object",
            required: ["expression"],
          }),
        },
      },
    ]);
    expect(bodies[1]!.messages).toEqual([
      { role: "system", content: "Be brief." },
      { role: "user", content: "What is 1234 * 5678?" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: {
              name: "calculator",
              arguments: '{"expression":"1234 * 5678"}',
            },
          },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: "7006652" },
    ]);
    expect(calls).toEqual([
      {
        name: "calculator",
        input: { expression: "1234 * 5678" },
        result: "7006652",
        isError: false,
      },
    ]);
    expect(texts.join("")).toBe("It is 7006652.");
    expect(usage).toEqual({ inputTokens: 640, outputTokens: 28 });
  });

  it("runs nothing when the reply is cut off by length inside a tool call", async () => {
    const { fetch, bodies } = recordedFetch([() => chatStream(OPENAI_CUT_OFF)]);
    const { calls, events } = collector();
    await local(fetch).stream({ ...QUESTION, tools: [calculator] }, events);
    expect(bodies).toHaveLength(1);
    expect(calls).toEqual([]);
  });

  it("sends arguments that are not JSON back as an error result", async () => {
    const { fetch, bodies } = recordedFetch([
      () => chatStream(toolCallChunks("tool_calls", ['{"expression": 1234 *'])),
      () => chatStream(OPENAI_ANSWER),
    ]);
    const { calls, events } = collector();
    await local(fetch).stream({ ...QUESTION, tools: [calculator] }, events);
    expect(calls[0]).toMatchObject({ isError: true });
    expect((bodies[1]!.messages as object[]).at(-1)).toEqual({
      role: "tool",
      tool_call_id: "call_1",
      content:
        "Invalid input for calculator: the arguments are not valid JSON.",
    });
  });

  it(`answers with tool_choice none after ${MAX_TOOL_ROUNDS} rounds of tools`, async () => {
    const { fetch, bodies } = recordedFetch([
      ...Array.from(
        { length: MAX_TOOL_ROUNDS },
        () => () => chatStream(OPENAI_TOOL_CALL),
      ),
      () => chatStream(OPENAI_ANSWER),
    ]);
    const { texts, calls, events } = collector();
    const usage = await local(fetch).stream(
      { ...QUESTION, tools: [calculator] },
      events,
    );

    expect(bodies).toHaveLength(MAX_TOOL_ROUNDS + 1);
    expect(calls).toHaveLength(MAX_TOOL_ROUNDS);
    const final = bodies[MAX_TOOL_ROUNDS]!;
    expect(final.tool_choice).toBe("none");
    expect(final.tools).toEqual(bodies[0]!.tools);
    expect(bodies.slice(0, -1).map((body) => body.tool_choice)).toEqual(
      Array(MAX_TOOL_ROUNDS).fill(undefined),
    );
    const messages = final.messages as { role: string }[];
    expect(messages.at(-1)).toEqual({
      role: "tool",
      tool_call_id: "call_1",
      content: "7006652",
    });
    expect(texts.join("")).toBe("It is 7006652.");
    expect(usage).toEqual({
      inputTokens: MAX_TOOL_ROUNDS * 300 + 340,
      outputTokens: MAX_TOOL_ROUNDS * 20 + 8,
    });
  });

  it("runs no tool on the final request, even if the server ignores tool_choice", async () => {
    const { fetch, bodies } = recordedFetch([
      () => chatStream(OPENAI_TOOL_CALL),
    ]);
    const { calls, events } = collector();
    await local(fetch).stream({ ...QUESTION, tools: [calculator] }, events);
    expect(bodies).toHaveLength(MAX_TOOL_ROUNDS + 1);
    expect(calls).toHaveLength(MAX_TOOL_ROUNDS);
  });

  it("makes no extra request when the turn ends before the limit", async () => {
    for (const reply of [OPENAI_ANSWER, OPENAI_CUT_OFF]) {
      const { fetch, bodies } = recordedFetch([
        () => chatStream(OPENAI_TOOL_CALL),
        () => chatStream(reply),
      ]);
      await local(fetch).stream(
        { ...QUESTION, tools: [calculator] },
        collector().events,
      );
      expect(bodies).toHaveLength(2);
      expect(bodies.every((body) => body.tool_choice === undefined)).toBe(true);
    }
  });
});

describe("parallel tool calls", () => {
  /**
   * Two tools that each wait, tracking how many run at the same moment. `slow` finishes
   * after `fast`, so a sequential loop would never have both running at once.
   */
  function slowTools() {
    let running = 0;
    let most = 0;
    const finished: string[] = [];
    const make = (name: string, ms: number) =>
      tool({
        name,
        description: `Waits ${ms} ms. Call it to test.`,
        input: z.object({}),
        run: async () => {
          running += 1;
          most = Math.max(most, running);
          await new Promise((resolve) => setTimeout(resolve, ms));
          running -= 1;
          finished.push(name);
          return `${name} done`;
        },
      });
    return {
      tools: [make("slow", 60), make("fast", 10)],
      most: () => most,
      finished,
    };
  }

  const toolUse = (index: number, id: string, name: string) => [
    {
      type: "content_block_start",
      index,
      content_block: { type: "tool_use", id, name, input: {} },
    },
    {
      type: "content_block_delta",
      index,
      delta: { type: "input_json_delta", partial_json: "{}" },
    },
    { type: "content_block_stop", index },
  ];

  it("anthropic runs a round's tools at once and sends results in the model's order", async () => {
    const { tools, most, finished } = slowTools();
    const { fetch, bodies } = recordedFetch([
      () =>
        anthropicStream([
          start(100),
          ...toolUse(0, "toolu_slow", "slow"),
          ...toolUse(1, "toolu_fast", "fast"),
          ...end("tool_use", 20),
        ]),
      () => anthropicStream(ANTHROPIC_ANSWER),
    ]);
    const { calls, events } = collector();
    await anthropic({ apiKey: "test", fetch }).stream(
      { ...QUESTION, tools },
      events,
    );

    expect(most()).toBe(2);
    expect(finished).toEqual(["fast", "slow"]);
    // Reported as each finishes; sent back in the order the model asked.
    expect(calls.map((call) => call.name)).toEqual(["fast", "slow"]);
    expect((bodies[1]!.messages as { content: unknown }[]).at(-1)).toEqual({
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_slow",
          content: "slow done",
        },
        {
          type: "tool_result",
          tool_use_id: "toolu_fast",
          content: "fast done",
        },
      ],
    });
  });

  it("openaiCompatible runs a round's tools at once and sends results in the model's order", async () => {
    const { tools, most } = slowTools();
    const call = (index: number, id: string, name: string) => ({
      index,
      id,
      type: "function",
      function: { name, arguments: "{}" },
    });
    const { fetch, bodies } = recordedFetch([
      () =>
        chatStream([
          {
            choices: [
              {
                index: 0,
                delta: {
                  role: "assistant",
                  tool_calls: [
                    call(0, "call_slow", "slow"),
                    call(1, "call_fast", "fast"),
                  ],
                },
                finish_reason: null,
              },
            ],
          },
          { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
        ]),
      () => chatStream(OPENAI_ANSWER),
    ]);
    const { events } = collector();
    await local(fetch).stream({ ...QUESTION, tools }, events);

    expect(most()).toBe(2);
    expect((bodies[1]!.messages as object[]).slice(-2)).toEqual([
      { role: "tool", tool_call_id: "call_slow", content: "slow done" },
      { role: "tool", tool_call_id: "call_fast", content: "fast done" },
    ]);
  });
});
