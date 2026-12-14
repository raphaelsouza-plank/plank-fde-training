/**
 * A real investigation, run only by `pnpm test:live` (only this one: `pnpm test:live -t
 * investigation`). Claude Haiku 5.5, the small model, investigates whether a support
 * agent can approve a $250 refund alone, within 10 steps, $0.10 and 150 seconds: fewer
 * steps and dollars than an investigation's defaults, and more time, since a real model
 * is slower than a scripted one. It needs ANTHROPIC_API_KEY in `.env.local` and spends
 * the key owner's credit, about $0.004 and at most about $0.10 (the dollar limit). The
 * Claude CLI has no AI SDK adapter, so it is skipped with LIVE_PROVIDER=claude.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { chatModel } from "./chat";
import { investigate } from "./investigate";

const viaCli = process.env.LIVE_PROVIDER === "claude";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.skipIf(viaCli)("policy investigation", () => {
  it("cites the refunds policy's $200 limit for a $250 refund, on Haiku", async () => {
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    const tools: { name: string; input: unknown; failed: boolean }[] = [];

    const result = await investigate(
      "Can a support agent approve a $250 refund alone?",
      {
        model: chatModel({ model: "claude-haiku-5-5" }),
        braveSearchApiKey: null,
        limits: { steps: 10, dollars: 0.1, time: 150_000 },
        on: {
          thought: (text) => console.info(`· ${text}`),
          tool: (call) => {
            tools.push(call);
            console.info(`↳ ${call.name} ${JSON.stringify(call.input)}`);
          },
        },
      },
    );
    console.info(result.report);
    console.info(
      `investigation on Haiku: ${result.steps} steps, $${result.dollars.toFixed(6)}`,
    );

    const used = tools.map((call) => call.name);
    expect(result.stopped).toBe("answered");
    // find first, then cat on the refunds policy (the whole document or one heading).
    expect(used[0]).toBe("find");
    expect(tools).toContainEqual(
      expect.objectContaining({
        name: "cat",
        input: { path: expect.stringMatching(/^policies\/refunds(#|$)/) },
        failed: false,
      }),
    );
    expect(used.indexOf("find")).toBeLessThan(used.indexOf("cat"));
    expect(used).toContain("save_finding");
    expect(used.at(-1)).toBe("write_report");
    expect(result.findings.some((f) => f.source.includes("refunds"))).toBe(
      true,
    );
    expect(result.report).toContain("$200");
    expect(result.report).toMatch(/source: policies\/refunds/);
    expect(result.dollars).toBeLessThan(0.1);
  });
});
