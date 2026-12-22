/**
 * A real call, run only by `pnpm test:live` (only the compaction checks: `pnpm test:live
 * -t compaction`). The provider's small model, Claude Haiku 5.5, summarizes 3 real
 * messages; the summary must keep the facts in them. It needs ANTHROPIC_API_KEY in
 * `.env.local` and spends the key owner's credit, about $0.0001. Skipped with
 * LIVE_PROVIDER=claude.
 */
import type { UIMessage } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";

import { modelFor } from "./routing";
import { summarize, SUMMARY_WORDS } from "./context";

const viaCli = process.env.LIVE_PROVIDER === "claude";

afterEach(() => {
  vi.unstubAllEnvs();
});

const message = (
  id: string,
  role: "user" | "assistant",
  text: string,
): UIMessage => ({ id, role, parts: [{ type: "text", text }] });

describe.skipIf(viaCli)("compaction summary", () => {
  it("summarizes 3 real messages on the small model", async () => {
    vi.stubEnv("LLM_PROVIDER", "anthropic");

    const summary = await summarize(modelFor("summarize"), [
      message(
        "m1",
        "user",
        "I'm organizing the design team's offsite in Lisbon in March.",
      ),
      message(
        "m2",
        "assistant",
        "Sounds great. Do you have a budget and a headcount yet?",
      ),
      message("m3", "user", "Budget is 5,000 euros for 12 people."),
    ]);
    console.info(`compaction summary: ${summary}`);

    expect(summary).toMatch(/Lisbon/);
    expect(summary).toMatch(/5,?000/);
    expect(summary.split(/\s+/).length).toBeLessThan(SUMMARY_WORDS);
  });
});
