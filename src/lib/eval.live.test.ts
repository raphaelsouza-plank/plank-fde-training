/**
 * The chat eval on real models, run only by `pnpm test:live` (only this one: `pnpm
 * test:live -t "chat eval"`). Three golden cases, one of each kind, answered by the chat
 * model (the chat task's route, Claude Haiku 5.5) with WorkBot's system prompt and graded by
 * the small model, Claude Haiku 5.5. Each must score 0.7 or more: a floor, not a
 * target, since answers vary from run to run; a case under it on 2 runs is a
 * regression to look at. It needs ANTHROPIC_API_KEY in `.env.local` and spends the key
 * owner's credit: 3 answers of up to 6 steps and 3 judge calls, about $0.006, at most
 * about $0.05. Its traces go to a throwaway in-memory database. The Claude CLI has no AI
 * SDK adapter, so it is skipped with LIVE_PROVIDER=claude.
 */
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import { modelFor } from "./routing";
import { GOLDEN_FILE, JUDGE_LABEL, parseGolden } from "./eval";
import { chatSuite, runCase } from "./eval-suite";
import { SYSTEM_PROMPT } from "./system-prompt";

const viaCli = process.env.LIVE_PROVIDER === "claude";

/** The floor every case must reach. */
const FLOOR = 0.7;

/** One case of each kind. */
const CASES = ["refund-limit", "phishing-incident", "colleague-details"];

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.skipIf(viaCli)("chat eval", () => {
  const golden = parseGolden(readFileSync(GOLDEN_FILE, "utf8")).filter((c) =>
    CASES.includes(c.id),
  );

  it("finds its 3 cases, one of each kind", () => {
    expect(golden.map((c) => c.kind).sort()).toEqual([
      "answer",
      "escalation",
      "refusal",
    ]);
  });

  it.each(golden.map((c) => [c.id, c] as const))(
    `scores %s at ${FLOOR} or more`,
    async (_, golden) => {
      vi.stubEnv("LLM_PROVIDER", "anthropic");
      const [chat] = chatSuite([golden], SYSTEM_PROMPT, {
        model: modelFor("judge"),
        name: JUDGE_LABEL,
      });
      const result = await runCase(
        chat!,
        modelFor("chat"),
        {
          tenant: "eval",
          name: `eval/${golden.id}`,
          prompt: "workbot/system@1",
        },
        1,
      );
      console.info(
        `chat eval ${golden.id} (${golden.kind}): ${JSON.stringify(result.scores)}: ${result.error ?? result.note}`,
      );
      expect(result.error).toBeNull();
      expect(result.scores[0]).toBeGreaterThanOrEqual(FLOOR);
    },
  );
});
