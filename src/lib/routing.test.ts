import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { ANTHROPIC_MODELS } from "@/lib/providers";
import {
  allRoutes,
  ModelError,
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
  it("has the 8 tasks, and every route in it resolves to a provider's model", () => {
    expect(TASKS).toEqual([
      "chat",
      "generate",
      "research",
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
        "The tasks: chat, generate, research, summarize, extract, triage, read, judge. The routes: anthropic/small, anthropic/large.",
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
      judge: "anthropic/large",
    });
    expect(table.generate).toEqual(["anthropic/small", "anthropic/large"]);
    expect(table.judge).toEqual(["anthropic/large", "anthropic/small"]);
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
