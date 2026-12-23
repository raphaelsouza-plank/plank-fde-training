import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";

import {
  compareAgents,
  decide,
  formatTable,
  summarize,
  type Summary,
} from "./compare-agents";
import type { Golden } from "./eval";

const summary = (
  design: Summary["design"],
  mean: number,
  dollars: number,
  detectable = 0.1,
): Summary => ({ design, n: 19, mean, detectable, dollars, seconds: 10 });

describe("decide", () => {
  it("keeps the delegation when no one-agent design is within its detectable change", () => {
    expect(
      decide([
        summary("delegation", 0.9, 0.05),
        summary("alone-large", 0.79, 0.04),
        summary("alone-small", 0.5, 0.01),
      ]).winner,
    ).toBe("delegation");
  });

  it("keeps the delegation when a one-agent design scores as well but costs more", () => {
    expect(
      decide([
        summary("delegation", 0.9, 0.05),
        summary("alone-large", 0.95, 0.06),
        summary("alone-small", 0.5, 0.01),
      ]).winner,
    ).toBe("delegation");
  });

  it("picks the cheaper one-agent design when both win and it is within the other's detectable change", () => {
    expect(
      decide([
        summary("delegation", 0.9, 0.05),
        summary("alone-large", 0.92, 0.04),
        summary("alone-small", 0.83, 0.005),
      ]).winner,
    ).toBe("alone-small");
  });

  it("picks the dearer one-agent design when the cheaper scores lower by more than its detectable change", () => {
    expect(
      decide([
        summary("delegation", 0.8, 0.05, 0.2),
        summary("alone-large", 0.95, 0.04),
        summary("alone-small", 0.8, 0.005),
      ]).winner,
    ).toBe("alone-large");
  });
});

describe("compareAgents", () => {
  it("asks each design every case, has the judge score each report, and tables the means", async () => {
    const judgeModel = new MockLanguageModelV4({
      modelId: "claude-sonnet-5-5",
      doGenerate: async () => ({
        content: [
          { type: "text", text: JSON.stringify({ score: 1, reason: "Good." }) },
        ],
        finishReason: { unified: "stop", raw: undefined },
        usage: {
          inputTokens: {
            total: 1,
            noCache: 1,
            cacheRead: undefined,
            cacheWrite: undefined,
          },
          outputTokens: { total: 1, text: 1, reasoning: undefined },
        },
        warnings: [],
      }),
    });
    const golden: Golden = {
      id: "hotel-limit",
      kind: "answer",
      question: "How much for a hotel night?",
      criteria: ["Says 200 dollars."],
      mustNotContain: ["unlimited"],
      source: "golden",
      smoke: false,
    };
    const asked: string[] = [];
    const design = (dollars: number) => async (question: string) => {
      asked.push(question);
      return { report: "200 dollars a night (policies/travel).", dollars };
    };
    let now = 0;

    const results = await compareAgents(
      [golden, { ...golden, id: "hotel-again" }],
      {
        delegation: design(0.05),
        "alone-large": design(0.04),
        "alone-small": design(0.01),
      },
      judgeModel,
      undefined,
      () => (now += 2000),
    );

    expect(asked).toHaveLength(6);
    expect(results.every((result) => result.score === 1)).toBe(true);
    const summaries = summarize(results);
    expect(summaries.map((s) => [s.design, s.mean, s.dollars])).toEqual([
      ["delegation", 1, 0.05],
      ["alone-large", 1, 0.04],
      ["alone-small", 1, 0.01],
    ]);
    expect(summaries[0]!.seconds).toBe(2);
    expect(formatTable(summaries, decide(summaries))).toContain(
      "Winner: One agent, small model.",
    );
  });
});
