/**
 * A real call, run only by `pnpm test:live`. By default it goes to Anthropic through
 * `anthropic()`: it needs ANTHROPIC_API_KEY in `.env.local` and spends the key owner's
 * credit, about $0.000005. With LIVE_PROVIDER=claude it goes through the Claude CLI on
 * your own subscription instead.
 *
 * The calculator tests check the tool loop for real: Claude Haiku (about $0.0002) and the
 * first model of a local Ollama server (free; skipped when Ollama is not running) must each
 * answer "What is 1234 * 5678?" by calling the calculator. Run only those with
 * `pnpm test:live -t calculator`.
 */
import { describe, expect, it } from "vitest";

import {
  anthropic,
  ANTHROPIC_MODELS,
  claudeCli,
  ollama,
  type Provider,
  type ToolCall,
} from "@/lib/providers";
import { calculator } from "@/lib/tools";

// Tests may read the environment; app code goes through src/lib/config.ts.
const viaCli = process.env.LIVE_PROVIDER === "claude";

async function viaClaudeCli() {
  let reply = "";
  const usage = await claudeCli().stream(
    {
      model: "haiku",
      system: "Answer in one word.",
      messages: [
        { role: "user", content: "What color is a clear daytime sky?" },
      ],
    },
    {
      text: (text) => {
        reply += text;
      },
    },
  );
  console.info(
    `claude/haiku: "${reply}", ${usage.inputTokens} input, ${usage.outputTokens} output tokens, subscription usage`,
  );

  expect(reply.toLowerCase()).toContain("blue");
  expect(usage.inputTokens).toBeGreaterThan(0);
  expect(usage.outputTokens).toBeGreaterThan(0);
}

async function viaAnthropicApi() {
  const model = ANTHROPIC_MODELS.find(
    (known) => known.id === "claude-haiku-5-5",
  );
  if (!model) throw new Error("claude-haiku-5-5 is not in ANTHROPIC_MODELS");

  let reply = "";
  const usage = await anthropic().stream(
    {
      model: model.id,
      system: "Answer in one word.",
      messages: [
        { role: "user", content: "What color is a clear daytime sky?" },
      ],
      // Caps the worst case at 1,000 × $0.50 / 1M = $0.0005 of output.
      maxTokens: 1_000,
    },
    {
      text: (text) => {
        reply += text;
      },
    },
  );
  const dollars =
    (usage.inputTokens * model.inputPrice +
      usage.outputTokens * model.outputPrice) /
    1_000_000;
  console.info(
    `${model.id}: "${reply}", ${usage.inputTokens} input, ${usage.outputTokens} output tokens, $${dollars.toFixed(6)}`,
  );

  expect(reply.toLowerCase()).toContain("blue");
  expect(usage.inputTokens).toBeGreaterThan(0);
  expect(usage.outputTokens).toBeGreaterThan(0);
  expect(dollars).toBeLessThan(0.01);
}

describe("providers (live)", () => {
  it(
    viaCli
      ? "answers a one-word question on Haiku through the Claude CLI"
      : "answers a one-word question on Claude Haiku 5.5, for under $0.01",
    viaCli ? viaClaudeCli : viaAnthropicApi,
  );
});

/**
 * Asks `provider` to multiply through the calculator and checks the call and the answer.
 * The call is printed, so `pnpm test:live` shows it.
 */
async function multiplyThroughCalculator(provider: Provider, model: string) {
  let reply = "";
  const calls: ToolCall[] = [];
  const usage = await provider.stream(
    {
      model,
      system: "Use the calculator tool for any arithmetic.",
      messages: [{ role: "user", content: "What is 1234 * 5678?" }],
      tools: [calculator],
      // Caps each round's output; at most 8 rounds and a final answer.
      maxTokens: 1_000,
    },
    {
      text: (text) => {
        reply += text;
      },
      tool: (call) => {
        calls.push(call);
        console.info(
          `${provider.name}/${model} called ${call.name} ${JSON.stringify(call.input)} → ${call.result}`,
        );
      },
    },
  );
  console.info(
    `${provider.name}/${model}: "${reply.trim()}", ${usage.inputTokens} input, ${usage.outputTokens} output tokens`,
  );

  expect(
    calls.some((call) => call.name === "calculator" && !call.isError),
  ).toBe(true);
  expect(calls.find((call) => call.name === "calculator")?.result).toBe(
    "7006652",
  );
  expect(reply.replace(/[,\s]/g, "")).toContain("7006652");
  return usage;
}

describe("the tool loop (live)", () => {
  it("Claude Haiku answers 1234 * 5678 by calling the calculator, for under $0.01", async () => {
    const usage = await multiplyThroughCalculator(
      anthropic(),
      "claude-haiku-5-5",
    );
    const haiku = ANTHROPIC_MODELS[0];
    const dollars =
      (usage.inputTokens * haiku.inputPrice +
        usage.outputTokens * haiku.outputPrice) /
      1_000_000;
    console.info(`claude-haiku-5-5 tool loop: $${dollars.toFixed(6)}`);
    expect(dollars).toBeLessThan(0.01);
  });

  it("a local Ollama model answers 1234 * 5678 by calling the calculator", async (context) => {
    let provider: Provider;
    try {
      provider = await ollama();
    } catch (error) {
      context.skip(`Ollama is not available: ${(error as Error).message}`);
      return;
    }
    await multiplyThroughCalculator(provider, provider.models[0].id);
  });
});
