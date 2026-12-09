/**
 * A real call to Anthropic through `anthropic()`, run only by `pnpm test:live`: it needs
 * ANTHROPIC_API_KEY in `.env.local` and spends the key owner's credit, about $0.000005.
 */
import { describe, expect, it } from "vitest";

import { anthropic, ANTHROPIC_MODELS } from "@/lib/providers";

describe("anthropic (live)", () => {
  it("answers a one-word question on Claude Haiku 5.5, for under $0.01", async () => {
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
      (text) => {
        reply += text;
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
  });
});
