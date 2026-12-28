/**
 * A real rule proposal, run only by `pnpm test:live` (only this one: `pnpm test:live -t
 * "rule proposal"`). Under CUSTOMER=harbor-dental, the `generate` route's model, Claude
 * Sonnet 5.5, writes "route dental claims to billing" as one rule, which must parse and
 * pass the rules schema against Harbor Dental's rules. It needs ANTHROPIC_API_KEY in
 * `.env.local` and spends the key owner's credit: one call of about 2,000 input tokens,
 * about $0.005, and at most 2 calls at 1,000 output tokens each, about $0.03. It
 * proposes only: no rules file is written. The Claude CLI has no AI SDK adapter, so it is
 * skipped with LIVE_PROVIDER=claude.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const viaCli = process.env.LIVE_PROVIDER === "claude";

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("CUSTOMER", "harbor-dental");
  vi.stubEnv("LLM_PROVIDER", "anthropic");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe.skipIf(viaCli)("rule proposal", () => {
  it("writes route dental claims to billing as a ticket rule that sets the team to billing", async () => {
    const { proposeRule } = await import("./rule-proposal");
    const { modelFor } = await import("./routing");
    const { rule, text } = await proposeRule(
      "route dental claims to billing",
      modelFor("generate"),
    );
    console.log(text);
    expect(rule.on).toBe("ticket");
    expect(rule.then).toContainEqual({
      type: "set",
      field: "team",
      value: "billing",
    });
  }, 60_000);
});
