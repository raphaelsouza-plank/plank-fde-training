import { describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";

import type {
  Completion,
  CompletionOption,
  Model,
  Provider,
  Usage,
} from "@/lib/providers";
import { formatCost, Session } from "@/lib/session";

type Reply = { text: string[]; usage?: Usage; error?: Error };

/**
 * A provider that never touches the network: it records every completion it is sent and
 * answers with the next reply, streaming its text pieces before any error.
 */
function fakeProvider(
  name: string,
  models: readonly [Model, ...Model[]],
  replies: Reply[],
  accepts: readonly CompletionOption[] = ["effort", "temperature"],
) {
  const completions: Completion[] = [];
  const provider: Provider = {
    name,
    models,
    accepts,
    async stream(completion, events) {
      completions.push(structuredClone(completion));
      const reply = replies.shift();
      if (!reply) throw new Error("No reply left");
      for (const text of reply.text) events.text(text);
      if (reply.error) throw reply.error;
      return reply.usage ?? { inputTokens: 0, outputTokens: 0 };
    },
  };
  return { provider, completions };
}

const HAIKU = {
  id: "haiku",
  inputPrice: 0.1,
  outputPrice: 0.5,
  cacheReadRate: 0.1,
};
const OPUS = { id: "opus", inputPrice: 4, outputPrice: 20, cacheReadRate: 0.1 };
const LOCAL = { id: "llama" };
const CLI_HAIKU = { id: "haiku", billing: "subscription" as const };

describe("Session", () => {
  it("keeps both messages of each turn, so the next turn sends the whole conversation", async () => {
    const { provider, completions } = fakeProvider(
      "anthropic",
      [HAIKU],
      [{ text: ["Hi ", "Ana!"] }, { text: ["Your name is Ana."] }],
    );
    const session = new Session({ provider, system: "Be brief." });
    const streamed: string[] = [];

    await session.send("I am Ana.", (text) => streamed.push(text));
    await session.send("What is my name?", (text) => streamed.push(text));

    expect(streamed).toEqual(["Hi ", "Ana!", "Your name is Ana."]);
    expect(completions[1]).toMatchObject({
      model: "haiku",
      system: "Be brief.",
      messages: [
        { role: "user", content: "I am Ana." },
        { role: "assistant", content: "Hi Ana!" },
        { role: "user", content: "What is my name?" },
      ],
    });
    expect(session.messages).toHaveLength(4);
    expect(session.messages[3]).toEqual({
      role: "assistant",
      content: "Your name is Ana.",
    });
  });

  it("sends the session's options with every turn", async () => {
    const { provider, completions } = fakeProvider(
      "ollama",
      [LOCAL],
      [{ text: ["ok"] }],
    );
    const session = new Session({
      provider,
      options: { effort: "low", temperature: 0.2, maxTokens: 300 },
    });
    await session.send("hi", () => {});
    expect(completions[0]).toMatchObject({
      effort: "low",
      temperature: 0.2,
      maxTokens: 300,
    });
  });

  it("leaves the history and turns unchanged when a turn fails, even mid-stream", async () => {
    const { provider, completions } = fakeProvider(
      "anthropic",
      [HAIKU],
      [
        { text: ["Hello"], usage: { inputTokens: 10, outputTokens: 2 } },
        { text: ["Part of a rep"], error: new Error("Overloaded") },
        { text: ["Back."], usage: { inputTokens: 20, outputTokens: 1 } },
      ],
    );
    const session = new Session({ provider });
    await session.send("hi", () => {});

    await expect(session.send("tell me more", () => {})).rejects.toThrow(
      "Overloaded",
    );
    expect(session.messages).toEqual([
      { role: "user", content: "hi" },
      { role: "assistant", content: "Hello" },
    ]);
    expect(session.turns).toHaveLength(1);

    await session.send("again", () => {});
    expect(completions[2]?.messages.map((message) => message.content)).toEqual([
      "hi",
      "Hello",
      "again",
    ]);
  });

  it("switches provider and model mid-conversation, and the new model sees the history", async () => {
    const anthropic = fakeProvider(
      "anthropic",
      [HAIKU, OPUS],
      [{ text: ["Noted: blue."] }],
    );
    const local = fakeProvider("ollama", [LOCAL], [{ text: ["Blue."] }]);
    const session = new Session({ provider: anthropic.provider });
    await session.send("My favourite colour is blue.", () => {});

    session.use(local.provider);
    expect(session.provider.name).toBe("ollama");
    expect(session.model).toEqual(LOCAL);
    await session.send("What is my favourite colour?", () => {});

    expect(local.completions[0]).toMatchObject({
      model: "llama",
      messages: [
        { role: "user", content: "My favourite colour is blue." },
        { role: "assistant", content: "Noted: blue." },
        { role: "user", content: "What is my favourite colour?" },
      ],
    });
  });

  it("rejects a model the provider does not offer, and stays on the current one", () => {
    const { provider } = fakeProvider("anthropic", [HAIKU], []);
    const session = new Session({ provider });
    const other = fakeProvider("ollama", [LOCAL], []).provider;
    expect(() => session.use(other, "gpt-5")).toThrow(
      'Unknown ollama model "gpt-5"',
    );
    expect(session.provider.name).toBe("anthropic");
    expect(session.model).toEqual(HAIKU);
  });
});

describe("Session options and empty replies", () => {
  it("refuses to start with an option the provider doesn't accept", () => {
    const { provider } = fakeProvider("anthropic", [HAIKU], [], ["effort"]);
    expect(
      () => new Session({ provider, options: { temperature: 0.5 } }),
    ).toThrow("anthropic doesn't accept temperature.");
  });

  it("drops the options the new provider doesn't accept when switching, and says which", async () => {
    const local = fakeProvider("ollama", [LOCAL], [], ["temperature"]);
    const anthropic = fakeProvider(
      "anthropic",
      [HAIKU],
      [{ text: ["ok"] }],
      ["effort"],
    );
    const session = new Session({
      provider: local.provider,
      options: { temperature: 0.5, maxTokens: 300 },
    });

    expect(session.use(anthropic.provider)).toEqual(["temperature"]);
    await session.send("hi", () => {});
    expect(anthropic.completions[0]).not.toHaveProperty("temperature");
    expect(anthropic.completions[0]).toMatchObject({ maxTokens: 300 });
    expect(session.use(local.provider)).toEqual([]);
  });

  it("keeps an empty reply out of the history, but counts its tokens", async () => {
    const { provider, completions } = fakeProvider(
      "anthropic",
      [HAIKU],
      [
        { text: [], usage: { inputTokens: 40, outputTokens: 300 } },
        { text: ["Hello"], usage: { inputTokens: 10, outputTokens: 1 } },
      ],
    );
    const session = new Session({ provider });

    await expect(session.send("hi", () => {})).rejects.toThrow(
      "The model sent an empty reply",
    );
    expect(session.messages).toEqual([]);
    expect(session.cost().outputTokens).toBe(300);

    await session.send("hi again", () => {});
    expect(completions[1]?.messages).toEqual([
      { role: "user", content: "hi again" },
    ]);
  });
});

describe("cost", () => {
  it("prices each turn by the model that answered it, and names unpriced models", async () => {
    const anthropic = fakeProvider(
      "anthropic",
      [HAIKU, OPUS],
      [
        { text: ["a"], usage: { inputTokens: 1_000, outputTokens: 200 } },
        { text: ["b"], usage: { inputTokens: 2_000, outputTokens: 100 } },
        { text: ["c"], usage: { inputTokens: 500, outputTokens: 50 } },
      ],
    );
    const local = fakeProvider(
      "ollama",
      [LOCAL],
      [{ text: ["d"], usage: { inputTokens: 3_000, outputTokens: 400 } }],
    );
    const session = new Session({ provider: anthropic.provider });
    await session.send("1", () => {});
    session.use(anthropic.provider, "opus");
    await session.send("2", () => {});
    session.use(anthropic.provider, "haiku");
    await session.send("3", () => {});
    session.use(local.provider);
    await session.send("4", () => {});

    const cost = session.cost();
    // Haiku: (1,500 × $0.10 + 250 × $0.50) / 1M; Opus: (2,000 × $4 + 100 × $20) / 1M.
    const haiku = (1_500 * 0.1 + 250 * 0.5) / 1_000_000;
    const opus = (2_000 * 4 + 100 * 20) / 1_000_000;
    expect(cost.models).toEqual([
      {
        provider: "anthropic",
        model: "haiku",
        inputTokens: 1_500,
        outputTokens: 250,
        dollars: expect.closeTo(haiku, 12),
        unreportedTurns: 0,
      },
      {
        provider: "anthropic",
        model: "opus",
        inputTokens: 2_000,
        outputTokens: 100,
        dollars: expect.closeTo(opus, 12),
        unreportedTurns: 0,
      },
      {
        provider: "ollama",
        model: "llama",
        inputTokens: 3_000,
        outputTokens: 400,
        dollars: null,
        unreportedTurns: 0,
      },
    ]);
    expect(cost.inputTokens).toBe(6_500);
    expect(cost.outputTokens).toBe(750);
    expect(cost.dollars).toBeCloseTo(haiku + opus, 12);
    expect(cost.unpriced).toEqual(["ollama/llama"]);
  });

  it("formats tokens and dollars per model, and names the unpriced ones", async () => {
    const anthropic = fakeProvider(
      "anthropic",
      [HAIKU],
      [{ text: ["a"], usage: { inputTokens: 300, outputTokens: 100 } }],
    );
    const local = fakeProvider(
      "ollama",
      [LOCAL],
      [{ text: ["b"], usage: { inputTokens: 50, outputTokens: 10 } }],
    );
    const session = new Session({ provider: anthropic.provider });
    expect(formatCost(session.cost())).toBe("No turns yet.");

    await session.send("1", () => {});
    session.use(local.provider);
    await session.send("2", () => {});

    // Haiku: 300 × $0.10 / 1M + 100 × $0.50 / 1M = $0.00008.
    expect(formatCost(session.cost())).toBe(
      [
        "anthropic/haiku: 300 input, 100 output tokens, $0.000080",
        "ollama/llama: 50 input, 10 output tokens, no published price",
        "Total: 350 input, 110 output tokens, $0.000080",
        "Unpriced, so not in the total: ollama/llama",
      ].join("\n"),
    );
  });

  it("says when a model reported no usage, so its tokens are under-counted", async () => {
    const { provider } = fakeProvider(
      "ollama",
      [LOCAL],
      [
        {
          text: ["ok"],
          usage: { inputTokens: 0, outputTokens: 0, unreported: true },
        },
      ],
    );
    const session = new Session({ provider });
    await session.send("hi", () => {});
    expect(session.cost().models[0]?.unreportedTurns).toBe(1);
    expect(formatCost(session.cost())).toContain(
      "ollama/llama reported no usage for 1 turn(s), so its tokens are under-counted.",
    );
  });
});

describe("cost on a subscription", () => {
  it("shows subscription turns as subscription usage, apart from priced and unpriced models", async () => {
    const api = fakeProvider(
      "anthropic",
      [HAIKU],
      [{ text: ["a"], usage: { inputTokens: 300, outputTokens: 100 } }],
    );
    const cli = fakeProvider(
      "claude",
      [CLI_HAIKU],
      [{ text: ["b"], usage: { inputTokens: 900, outputTokens: 40 } }],
    );
    const session = new Session({ provider: api.provider });
    await session.send("1", () => {});
    session.use(cli.provider);
    await session.send("2", () => {});

    const cost = session.cost();
    expect(cost.subscription).toEqual(["claude/haiku"]);
    expect(cost.unpriced).toEqual([]);
    expect(formatCost(cost)).toBe(
      [
        "anthropic/haiku: 300 input, 100 output tokens, $0.000080",
        "claude/haiku: 900 input, 40 output tokens, subscription usage",
        "Total: 1200 input, 140 output tokens, $0.000080",
        "On your subscription, so not in the total: claude/haiku",
      ].join("\n"),
    );
  });
});

describe("record", () => {
  it("counts calls made outside send in the cost, priced by their own model, and leaves the history alone", () => {
    const { provider } = fakeProvider("anthropic", [HAIKU, OPUS], []);
    const session = new Session({ provider });
    session.record(HAIKU, { inputTokens: 1_000, outputTokens: 100 });
    session.record(OPUS, { inputTokens: 2_000, outputTokens: 200 });

    expect(session.messages).toEqual([]);
    expect(session.cost().models).toEqual([
      expect.objectContaining({
        model: "haiku",
        inputTokens: 1_000,
        outputTokens: 100,
        dollars: expect.closeTo((1_000 * 0.1 + 100 * 0.5) / 1_000_000, 12),
      }),
      expect.objectContaining({
        model: "opus",
        inputTokens: 2_000,
        outputTokens: 200,
        dollars: expect.closeTo((2_000 * 4 + 200 * 20) / 1_000_000, 12),
      }),
    ]);
  });

  it("prices cached input at its own rates: reads at a tenth, writes at a quarter more", () => {
    const { provider } = fakeProvider("anthropic", [HAIKU], []);
    const session = new Session({ provider });
    // 1,000 input tokens: 600 read from the cache, 300 written to it, 100 fresh.
    session.record(HAIKU, {
      inputTokens: 1_000,
      outputTokens: 100,
      cacheReadTokens: 600,
      cacheWriteTokens: 300,
    });

    const [entry] = session.cost().models;
    // The token count stays the total; only the price changes.
    expect(entry).toMatchObject({ inputTokens: 1_000, outputTokens: 100 });
    expect(entry!.dollars).toBeCloseTo(
      ((100 + 600 * 0.1 + 300 * 1.25) * 0.1 + 100 * 0.5) / 1_000_000,
      12,
    );
  });
});

describe("traces", () => {
  it("stores each turn in the traces table under the tenant terminal, with its tokens, dollars and time", async () => {
    await query("DELETE FROM traces");
    const { provider } = fakeProvider(
      "anthropic",
      [HAIKU],
      [
        {
          text: ["Hi."],
          usage: {
            inputTokens: 1_000,
            outputTokens: 100,
            cacheReadTokens: 800,
          },
        },
      ],
    );
    const session = new Session({ provider });
    await session.send("Hello", () => {});
    // An untimed call recorded from outside send, such as a research step.
    session.record(HAIKU, { inputTokens: 10, outputTokens: 5 });

    const rows = await vi.waitFor(async () => {
      const found = await query(
        `SELECT tenant, model, input, output, cached, dollars, ms, ok
         FROM traces ORDER BY seq`,
      );
      expect(found).toHaveLength(2);
      return found;
    });
    expect(rows[0]).toMatchObject({
      tenant: "terminal",
      model: "haiku",
      input: 1_000,
      output: 100,
      cached: 800,
      ok: true,
    });
    expect(rows[0]!.dollars).toBeCloseTo(
      ((200 + 800 * 0.1) * 0.1 + 100 * 0.5) / 1_000_000,
      12,
    );
    expect(rows[0]!.ms).toBeGreaterThanOrEqual(0);
    expect(rows[1]).toMatchObject({ tenant: "terminal", input: 10, ms: null });
  });
});

describe("the terminal's tenant", () => {
  it("runs each turn, and the tools it calls, under the tenant terminal", async () => {
    const { currentTenant } = await import("@/lib/tracing");
    const seen: (string | null)[] = [];
    const provider: Provider = {
      name: "anthropic",
      models: [HAIKU],
      accepts: [],
      // A provider runs the turn's tools inside stream, as the real ones do.
      async stream(_completion, events) {
        await Promise.resolve();
        seen.push(currentTenant());
        events.text("Done.");
        return { inputTokens: 0, outputTokens: 0 };
      },
    };
    const session = new Session({ provider });
    await session.send("Read the page", () => {});
    expect(seen).toEqual(["terminal"]);
    expect(currentTenant()).toBeNull();
  });
});
