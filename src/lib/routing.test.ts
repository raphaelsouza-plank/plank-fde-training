import { readFileSync } from "node:fs";

import { APICallError, simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { ANTHROPIC_MODELS } from "@/lib/providers";
import {
  allRoutes,
  chain,
  ModelError,
  type AiModel,
  modelFor,
  modelOf,
  parseRoutes,
  ROUTE_TABLE,
  routes,
  TASKS,
  withOverrides,
} from "@/lib/routing";
import { withTrace } from "@/lib/tracing";

beforeEach(() => {
  vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** The id and provider of a model the routing module made. */
function describeModel(model: ReturnType<typeof modelOf>) {
  if (typeof model === "string") return { modelId: model, provider: "" };
  return { modelId: model.modelId, provider: model.provider };
}

const ANTHROPIC_IDS = ANTHROPIC_MODELS.map((model) => model.id) as string[];

describe("the route table", () => {
  it("has the 9 tasks, and every route in it resolves to a provider's model", () => {
    expect(TASKS).toEqual([
      "chat",
      "generate",
      "research",
      "investigate",
      "summarize",
      "extract",
      "triage",
      "read",
      "judge",
    ]);
    expect(allRoutes).toEqual(["anthropic/small", "anthropic/large"]);
    for (const task of TASKS) {
      for (const route of ROUTE_TABLE[task]) {
        const model = describeModel(modelOf(route));
        expect(ANTHROPIC_IDS, route).toContain(model.modelId);
        expect(model.provider, route).toContain("anthropic");
      }
    }
    expect(describeModel(modelOf("anthropic/small")).modelId).toBe(
      "claude-haiku-5-5",
    );
    expect(describeModel(modelOf("anthropic/large")).modelId).toBe(
      "claude-sonnet-5-5",
    );
  });

  it("runs the chat on the small model and the generation on the large one", () => {
    expect(describeModel(modelFor("chat")).modelId).toBe("claude-haiku-5-5");
    expect(describeModel(modelFor("generate")).modelId).toBe(
      "claude-sonnet-5-5",
    );
    expect(describeModel(modelFor("research")).modelId).toBe(
      "claude-sonnet-5-5",
    );
  });

  it("throws a ModelError when ANTHROPIC_API_KEY is missing, so the routes answer 503", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", undefined);
    expect(() => modelFor("chat")).toThrow(ModelError);
    expect(() => modelFor("chat")).toThrow("ANTHROPIC_API_KEY");
  });
});

describe("the judge's route", () => {
  it("runs first on the model the chat does not run on, with the chat's behind it", () => {
    expect(ROUTE_TABLE.judge[0]).not.toBe(ROUTE_TABLE.chat[0]);
    expect(ROUTE_TABLE.judge).toEqual(["anthropic/large", "anthropic/small"]);
  });
});

describe("docs/routing.md", () => {
  const doc = readFileSync("docs/routing.md", "utf8");

  it("has a row per task, with its routes in the table's order", () => {
    for (const task of TASKS) {
      const row = doc
        .split("\n")
        .find((line) => line.startsWith(`| \`${task}\``));
      expect(row, `no row for ${task}`).toBeDefined();
      const cells = row!.split("|").map((cell) => cell.trim());
      expect(cells.slice(2, 4)).toEqual(
        ROUTE_TABLE[task].map((route) => `\`${route}\``),
      );
    }
  });
});

describe("parseRoutes", () => {
  it("reads task=provider/size pairs, and an empty ROUTES is no override", () => {
    expect(parseRoutes(null)).toEqual({});
    expect(parseRoutes("")).toEqual({});
    expect(parseRoutes("  ")).toEqual({});
    expect(
      parseRoutes("generate=anthropic/small, judge=anthropic/large"),
    ).toEqual({ generate: "anthropic/small", judge: "anthropic/large" });
  });

  it("throws for a pair that names no task or no route, with the list of both", () => {
    for (const bad of [
      "chat=anthropic/medium",
      "nothing=anthropic/small",
      "chat",
      "chat=",
      "=anthropic/small",
      "chat=anthropic/small=more",
      "chat=openai/small",
      "Chat=anthropic/small",
    ]) {
      expect(() => parseRoutes(bad), bad).toThrow(
        "The tasks: chat, generate, research, investigate, summarize, extract, triage, read, judge. The routes: anthropic/small, anthropic/large.",
      );
    }
    expect(() => parseRoutes("chat=anthropic/medium")).toThrow(
      'ROUTES has "chat=anthropic/medium", which names no task or no route.',
    );
  });

  it("throws for a task named twice, rather than keeping either", () => {
    expect(() =>
      parseRoutes("chat=anthropic/large chat=anthropic/small"),
    ).toThrow('ROUTES has "chat=anthropic/small", a task named twice.');
  });
});

describe("withOverrides", () => {
  it("puts an override first and keeps the task's other routes behind it", () => {
    const table = withOverrides({ chat: "anthropic/large" });
    expect(table.chat).toEqual(["anthropic/large", "anthropic/small"]);
    // The other tasks keep their routes.
    expect(table.generate).toEqual(ROUTE_TABLE.generate);
    expect(table.judge).toEqual(ROUTE_TABLE.judge);
  });

  it("keeps the rest of every task's chain behind its override", () => {
    const table = withOverrides({
      generate: "anthropic/small",
      judge: "anthropic/small",
    });
    expect(table.generate).toEqual(["anthropic/small", "anthropic/large"]);
    expect(table.judge).toEqual(["anthropic/small", "anthropic/large"]);
    for (const task of TASKS) {
      // Every route of the task is still there, once.
      expect([...table[task]].sort()).toEqual([...ROUTE_TABLE[task]].sort());
    }
  });

  it("changes nothing for an override that is already first", () => {
    expect(withOverrides({ generate: "anthropic/large" })).toEqual(
      withOverrides({}),
    );
    expect(withOverrides({})).toEqual(ROUTE_TABLE);
  });
});

describe("ROUTES on the first model asked for", () => {
  it("refuses a bad pair with a ModelError naming the tasks and routes, before any model", () => {
    vi.stubEnv("ROUTES", "chat=anthropic/medium");
    expect(() => modelFor("chat")).toThrow(ModelError);
    expect(() => modelFor("chat")).toThrow(
      "The routes: anthropic/small, anthropic/large.",
    );
    expect(() => routes()).toThrow("The tasks: chat, generate, research");
  });

  it("routes a task to its override, the rest of the table unchanged", () => {
    vi.stubEnv("ROUTES", "generate=anthropic/small");
    expect(routes().generate).toEqual(["anthropic/small", "anthropic/large"]);
    expect(describeModel(modelFor("generate")).modelId).toBe(
      "claude-haiku-5-5",
    );
    expect(routes().chat).toEqual(ROUTE_TABLE.chat);
    // Back to the table once ROUTES is gone.
    vi.stubEnv("ROUTES", undefined);
    expect(describeModel(modelFor("generate")).modelId).toBe(
      "claude-sonnet-5-5",
    );
  });
});

describe("LLM_PROVIDER on the routed models", () => {
  it("refuses anything but anthropic with a ModelError, so the routes answer 503", () => {
    vi.stubEnv("LLM_PROVIDER", "claude-cli");
    vi.stubEnv("NODE_ENV", "development");
    expect(() => modelFor("chat")).toThrow(ModelError);
    expect(() => modelFor("chat")).toThrow(
      "no AI SDK adapter for LLM_PROVIDER=claude-cli",
    );
    vi.stubEnv("LLM_PROVIDER", "openai");
    expect(() => modelFor("chat")).toThrow(ModelError);
    expect(() => modelFor("chat")).toThrow('Invalid LLM_PROVIDER "openai"');
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    expect(describeModel(modelFor("chat")).modelId).toBe("claude-haiku-5-5");
  });
});

describe("aiModel tracing", () => {
  it("records each call it makes in the traces table, once, under the caller's context", async () => {
    await query("DELETE FROM traces");
    // Anthropic's API, faked: one message with its usage.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "claude-haiku-5-5",
          content: [{ type: "text", text: "Hi." }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: {
            input_tokens: 20,
            output_tokens: 5,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
        }),
      ),
    );
    try {
      const model = modelFor("chat");
      if (typeof model === "string") throw new Error("Expected a model object");
      await withTrace(
        { tenant: "visitor-1", name: "chat", prompt: "chat-v1" },
        () =>
          model.doGenerate({
            prompt: [
              { role: "user", content: [{ type: "text", text: "Hello" }] },
            ],
          }),
      );
    } finally {
      vi.unstubAllGlobals();
    }

    const rows = await query(
      "SELECT tenant, model, input, output, ok FROM traces",
    );
    expect(rows).toEqual([
      {
        tenant: "visitor-1",
        model: "claude-haiku-5-5",
        input: 20,
        output: 5,
        ok: true,
      },
    ]);
  });
});

describe("chain", () => {
  const usage = {
    inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 2, text: 2, reasoning: 0 },
  };
  const failure = (statusCode: number) =>
    new APICallError({
      message: `The provider answered ${statusCode}.`,
      url: "https://api.anthropic.com/v1/messages",
      requestBodyValues: {},
      statusCode,
    });
  /** A model that fails with `error`, or answers `text`, recording what it was asked. */
  const fake = (answer: string | Error) =>
    new MockLanguageModelV4({
      doGenerate: async () => {
        if (answer instanceof Error) throw answer;
        return {
          content: [{ type: "text", text: answer }],
          finishReason: { unified: "stop", raw: undefined },
          usage,
          warnings: [],
        };
      },
      doStream: async () => {
        if (answer instanceof Error) throw answer;
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "text-start", id: "t" },
              { type: "text-delta", id: "t", delta: answer },
              { type: "text-end", id: "t" },
              {
                type: "finish",
                finishReason: { unified: "stop", raw: undefined },
                usage,
              },
            ],
          }),
        };
      },
    });
  const prompt = [
    { role: "user" as const, content: [{ type: "text" as const, text: "Hi" }] },
  ];
  const textOf = (result: { content: { type: string; text?: string }[] }) =>
    result.content.map((part) => part.text).join("");

  it("falls back on a 503 and on a 429, with the same params", async () => {
    for (const status of [503, 429]) {
      const first = fake(failure(status));
      const second = fake("from the second");
      const model = chain([first, second] as unknown as [AiModel, AiModel]);
      expect(textOf(await model.doGenerate({ prompt }))).toBe(
        "from the second",
      );
      expect(second.doGenerateCalls[0]!.prompt).toEqual(prompt);
    }
  });

  it("doesn't fall back on a 400: the call fails as before", async () => {
    const second = fake("never");
    const model = chain([fake(failure(400)), second] as unknown as [
      AiModel,
      AiModel,
    ]);
    await expect(model.doGenerate({ prompt })).rejects.toThrow(
      "The provider answered 400.",
    );
    expect(second.doGenerateCalls).toHaveLength(0);
    // Nor on an error that isn't the provider's answer at all.
    const plain = fake("never");
    await expect(
      chain([fake(new Error("boom")), plain] as unknown as [
        AiModel,
        AiModel,
      ]).doGenerate({ prompt }),
    ).rejects.toThrow("boom");
    expect(plain.doGenerateCalls).toHaveLength(0);
  });

  it("falls back a stream that fails before it starts, and keeps the first model's id", async () => {
    const third = fake("from the third");
    const model = chain([
      fake(failure(503)),
      fake(failure(500)),
      third,
    ] as unknown as [AiModel, AiModel, AiModel]);
    const { stream } = await model.doStream({ prompt });
    const parts: { type: string; delta?: string }[] = [];
    for await (const part of stream as unknown as AsyncIterable<{
      type: string;
      delta?: string;
    }>) {
      parts.push(part);
    }
    expect(parts.map((part) => part.delta ?? "").join("")).toBe(
      "from the third",
    );
    expect(third.doStreamCalls).toHaveLength(1);
    expect(model.modelId).toBe("mock-model-id");
  });

  it("fails with the last model's error when every model is down", async () => {
    const model = chain([fake(failure(503)), fake(failure(529))] as unknown as [
      AiModel,
      AiModel,
    ]);
    await expect(model.doGenerate({ prompt })).rejects.toThrow(
      "The provider answered 529.",
    );
  });
});

describe("OUTAGE", () => {
  /** Anthropic's API, faked: one message from `model`, recording the models asked. */
  function fakeAnthropic() {
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const { model } = JSON.parse(String(init.body)) as { model: string };
        asked.push(model);
        return Response.json({
          id: "msg_1",
          type: "message",
          role: "assistant",
          model,
          content: [{ type: "text", text: `Hi from ${model}.` }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: {
            input_tokens: 20,
            output_tokens: 5,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
        });
      }),
    );
    return asked;
  }
  const prompt = [
    { role: "user" as const, content: [{ type: "text" as const, text: "Hi" }] },
  ];

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fails the named model before the network, traces it with its reason, and the chain recovers", async () => {
    await query("DELETE FROM traces");
    vi.stubEnv("OUTAGE", "claude-haiku-5-5");
    const asked = fakeAnthropic();

    const result = await withTrace(
      { tenant: "visitor-1", name: "chat", prompt: "chat-v1" },
      () => modelFor("chat").doGenerate({ prompt }),
    );

    // Only the large model reached the network, and it answered.
    expect(asked).toEqual(["claude-sonnet-5-5"]);
    expect(result.response?.modelId).toBe("claude-sonnet-5-5");
    const rows = await query(
      "SELECT model, ok, error FROM traces ORDER BY seq",
    );
    expect(rows).toEqual([
      {
        model: "claude-haiku-5-5",
        ok: false,
        error: "Simulated outage of claude-haiku-5-5",
      },
      { model: "claude-sonnet-5-5", ok: true, error: null },
    ]);
  });

  it("fails every model of a provider, with no request at all", async () => {
    vi.stubEnv("OUTAGE", "anthropic");
    const asked = fakeAnthropic();
    await expect(modelFor("chat").doGenerate({ prompt })).rejects.toThrow(
      "Simulated outage of claude-sonnet-5-5",
    );
    expect(asked).toEqual([]);
  });

  it("refuses a value that names no provider or model, and any environment but development and test", () => {
    vi.stubEnv("OUTAGE", "claude-haiku");
    expect(() => modelFor("chat")).toThrow(ModelError);
    expect(() => modelFor("chat")).toThrow(
      'OUTAGE is "claude-haiku". Expected a provider or a model: anthropic, claude-haiku-5-5',
    );
    vi.stubEnv("OUTAGE", "anthropic");
    vi.stubEnv("NODE_ENV", "production");
    expect(() => modelFor("chat")).toThrow(
      "allowed only in development and test, not in production",
    );
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(() => modelFor("chat")).toThrow("not in preview");
    // A server started without NODE_ENV is neither development nor test.
    vi.stubEnv("VERCEL_ENV", undefined);
    vi.stubEnv("NODE_ENV", undefined);
    expect(() => modelFor("chat")).toThrow(
      "not in an environment without NODE_ENV=development",
    );
  });
});
