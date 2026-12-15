/**
 * A real investigation, run only by `pnpm test:live` (only this one: `pnpm test:live -t
 * investigation`). The analyst and its knowledge base specialist both run on Claude
 * Haiku 5.5, the small model, with no web, and investigate whether a support agent can
 * approve a $250 refund alone, the analyst within 10 steps, $0.10 and 150 seconds: fewer
 * steps and dollars than its defaults, since a real model is slower than a scripted one.
 * It needs ANTHROPIC_API_KEY in `.env.local` and spends the key owner's credit, about
 * $0.005 and at most about $0.30 (the analyst's $0.10 plus a specialist's $0.20 limit).
 * The Claude CLI has no AI SDK adapter, so it is skipped with LIVE_PROVIDER=claude.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { chatModel } from "./chat";
import { investigate, type LogEntry } from "./investigate";

const viaCli = process.env.LIVE_PROVIDER === "claude";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.skipIf(viaCli)("policy investigation", () => {
  it("cites the refunds policy's $200 limit for a $250 refund, on Haiku", async () => {
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    const haiku = chatModel({ model: "claude-haiku-5-5" });

    const result = await investigate(
      "Can a support agent approve a $250 refund alone?",
      { analyst: haiku, specialist: haiku },
      {
        web: false,
        limits: { analyst: { steps: 10, dollars: 0.1, time: 150_000 } },
        on: {
          log: (entry) =>
            console.info(
              `[${entry.agent}] ${entry.kind === "tool" ? `↳ ${entry.name} ${JSON.stringify(entry.input)}` : entry.kind === "finish" ? `finished (${entry.stopped})` : entry.text}`,
            ),
        },
      },
    );
    console.info(result.report);
    console.info(
      `investigation on Haiku: analyst $${result.cost.analyst.toFixed(6)}, knowledge $${result.cost.knowledge.toFixed(6)}, total $${result.total.toFixed(6)}`,
    );

    const tools = result.log.filter(
      (entry): entry is Extract<LogEntry, { kind: "tool" }> =>
        entry.kind === "tool",
    );
    const by = (agent: string) =>
      tools.filter((call) => call.agent === agent).map((call) => call.name);
    expect(result.stopped).toBe("answered");
    // The analyst asks the knowledge base first and ends with the report.
    expect(by("analyst")[0]).toBe("ask_knowledge_base");
    expect(by("analyst").at(-1)).toBe("write_report");
    // The specialist: find first, then cat on the refunds policy, and saves.
    const knowledge = by("knowledge");
    expect(knowledge[0]).toBe("find");
    expect(tools).toContainEqual(
      expect.objectContaining({
        agent: "knowledge",
        name: "cat",
        input: { path: expect.stringMatching(/^policies\/refunds(#|$)/) },
        failed: false,
      }),
    );
    expect(knowledge).toContain("save_finding");
    expect(result.findings.some((f) => f.source.includes("refunds"))).toBe(
      true,
    );
    expect(result.report).toContain("$200");
    expect(result.report).toMatch(/source: policies\/refunds/);
    expect(result.total).toBeLessThan(0.3);
  });
});
