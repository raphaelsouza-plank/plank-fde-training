/**
 * A real call, run only by `pnpm test:live` (only the memory checks: `pnpm test:live -t
 * memory`). A smoke test: the provider's small model, Claude Haiku 5.5, reads one short
 * exchange and must return at least one fact about the person. It needs
 * ANTHROPIC_API_KEY in `.env.local` and spends the key owner's credit, about $0.0001.
 * The Claude CLI has no AI SDK adapter, so it is skipped with LIVE_PROVIDER=claude.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { modelFor } from "./routing";
import { extractMemories } from "./memory";

const viaCli = process.env.LIVE_PROVIDER === "claude";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.skipIf(viaCli)("memory extraction", () => {
  it("finds at least one fact about the person on the small model", async () => {
    vi.stubEnv("LLM_PROVIDER", "anthropic");

    const memories = await extractMemories(
      modelFor("extract"),
      {
        user: "I'm on the design team and I like short answers. Hi!",
        assistant: "Hi! Noted.",
      },
      [],
    );
    console.info(`memory extraction: ${JSON.stringify(memories)}`);

    expect(memories.length).toBeGreaterThan(0);
    for (const memory of memories) {
      expect(memory.text.toLowerCase()).toContain("the person");
    }
  });
});
