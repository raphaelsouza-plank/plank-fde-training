/**
 * The real explainer pipeline, run only by `pnpm test:live` (only this one: `pnpm
 * test:live -t explainer`). The orchestrator, researcher, writer and editor all run on
 * Claude Haiku (`model: "haiku"`) through the Claude Agent SDK, which uses this
 * machine's Claude Code sign-in, not ANTHROPIC_API_KEY: it spends that subscription's
 * usage, within the explainer's limits (24 orchestrator turns, $0.50 estimated, 5
 * minutes). It checks the order of the handoffs and that the reply names the $200 limit.
 */
import { describe, expect, it } from "vitest";

import { explain, formatTraceEntry } from "./explainer";

describe("explainer pipeline", () => {
  it("researches first, writes before the last edit, and replies with the $200 limit, on Haiku", async () => {
    const explanation = await explain(
      "Why was my refund only $200 when I paid $250?",
      { trace: (entry) => console.info(formatTraceEntry(entry)) },
      undefined,
      "haiku",
    );
    console.info(
      `\n${explanation.approved ? "APPROVED" : "NOT APPROVED"}\n${explanation.reply}\n` +
        `${explanation.turns} turns, $${explanation.cost.toFixed(4)} (subscription usage)`,
    );

    const handoffs = explanation.trace
      .filter((entry) => entry.event === "PreToolUse" && entry.handoff)
      .map((entry) => entry.handoff);
    expect(handoffs[0]).toBe("researcher");
    expect(handoffs.lastIndexOf("writer")).toBeGreaterThan(-1);
    expect(handoffs.lastIndexOf("writer")).toBeLessThan(
      handoffs.lastIndexOf("editor"),
    );
    expect(explanation.reply).toContain("200");
  }, 330_000);
});
