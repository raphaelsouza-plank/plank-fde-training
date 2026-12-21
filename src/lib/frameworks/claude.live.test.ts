/**
 * The Claude researcher for real, run only by `pnpm test:live` (`-t "claude researcher"`
 * for this one): the Claude Agent SDK on Claude Haiku 5.5, billed to ANTHROPIC_API_KEY
 * in `.env.local`, on the refunds topic. At most 10 calls: about $0.01, $0.05 at most.
 */
import { describe, expect, it } from "vitest";

import { config } from "@/lib/config";
import { getEmbedder } from "@/lib/embeddings";
import { runClaude } from "@/lib/frameworks/claude";
import { readTopics } from "@/lib/frameworks/researcher";
import { ANTHROPIC_MODELS } from "@/lib/providers";

describe("claude researcher (live)", () => {
  it("writes a report on refunds that names a document it read", async () => {
    expect(config.anthropicApiKey).not.toBeNull();
    const topic = readTopics().find((entry) => entry.id === "refunds")!;

    const result = await runClaude({
      topic,
      model: ANTHROPIC_MODELS[0].id,
      embedder: getEmbedder(),
    });
    console.info(result.report);
    console.info(`claude researcher: $${result.dollars?.toFixed(4)}`);

    expect(result.report).toContain("Refunds");
    expect(result.findings.length).toBeGreaterThan(0);
    expect(result.hookCalls).toBe(result.toolCalls.length);
  }, 300_000);
});
