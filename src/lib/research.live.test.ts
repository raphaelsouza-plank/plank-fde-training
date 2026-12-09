/**
 * The research chain for real, run only by `pnpm test:live` (`-t research` for this one):
 * Claude Haiku 5.5 plans, extracts and writes, so the whole chain costs about $0.0005. It
 * needs ANTHROPIC_API_KEY in `.env.local`.
 */
import { describe, expect, it } from "vitest";

import { anthropic, ANTHROPIC_MODELS } from "@/lib/providers";
import { research } from "@/lib/research";

describe("research (live)", () => {
  it("answers the refund question from the refunds policy, citing it, on Haiku alone", async () => {
    const steps: string[] = [];
    let spent = 0;
    const haiku = ANTHROPIC_MODELS[0];
    const result = await research(
      "How much can a support agent refund without approval?",
      anthropic(),
      {
        step: (message) => {
          steps.push(message);
          console.info(`· ${message}`);
        },
        text: () => {},
        spend: (model, usage) => {
          spent +=
            (usage.inputTokens * haiku.inputPrice +
              usage.outputTokens * haiku.outputPrice) /
            1_000_000;
          console.info(
            `${model.id}: ${usage.inputTokens} input, ${usage.outputTokens} output tokens`,
          );
        },
      },
      { small: haiku.id, large: haiku.id },
    );
    console.info(result.answer);
    console.info(`research chain on Haiku: $${spent.toFixed(6)}`);

    expect(result.plan.policies).toContain("refunds");
    expect(result.answer).toContain("$200");
    expect(result.answer).toMatch(/\[\d+\]/);
    expect(result.answer).toMatch(/Refunds policy|refunds\.md/);
    expect(spent).toBeLessThan(0.01);
  });
});
