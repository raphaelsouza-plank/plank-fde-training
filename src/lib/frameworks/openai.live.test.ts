/**
 * The OpenAI researcher for real, run only by `pnpm test:live` (`-t "openai researcher"`
 * for this one): the OpenAI Agents SDK on Claude Haiku 5.5 through the AI SDK adapter,
 * billed to ANTHROPIC_API_KEY in `.env.local`, on the refunds topic. At most 10 calls:
 * about $0.01, $0.05 at most.
 */
import { describe, expect, it } from "vitest";

import { config } from "@/lib/config";
import { getEmbedder } from "@/lib/embeddings";
import { anthropicAgentModel, runOpenAI } from "@/lib/frameworks/openai";
import { readTopics } from "@/lib/frameworks/researcher";
import { ANTHROPIC_MODELS } from "@/lib/providers";

describe("openai researcher (live)", () => {
  it("writes a report on refunds that names a document it read", async () => {
    const apiKey = config.anthropicApiKey;
    expect(apiKey).not.toBeNull();
    const topic = readTopics().find((entry) => entry.id === "refunds")!;
    const model = ANTHROPIC_MODELS[0].id;

    const result = await runOpenAI({
      topic,
      model: anthropicAgentModel(model, apiKey!),
      modelId: model,
      embedder: getEmbedder(),
    });
    console.info(result.report);
    console.info(`openai researcher: $${result.dollars?.toFixed(4)}`);

    expect(result.report).toContain("Refunds");
    expect(result.findings.length).toBeGreaterThan(0);
    expect(result.toolCalls.at(-1)?.name).toBe("write_report");
  }, 300_000);
});
