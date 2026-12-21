import { describe, expect, it } from "vitest";

import { costOf } from "../providers";
import {
  MAX_STEPS,
  readTopics,
  RESEARCHER_INSTRUCTIONS,
  researchResult,
} from "./researcher";
import { Notebook } from "./tools";

const usage = {
  inputTokens: 12_000,
  outputTokens: 800,
  inputTokenDetails: { cacheReadTokens: 4_000, cacheWriteTokens: 2_000 },
};

const run = (overrides: Partial<Parameters<typeof researchResult>[0]> = {}) => {
  const notebook = new Notebook();
  notebook.findings.push({
    text: "It is $1,000 a year.",
    source: "Learning Budget",
  });
  notebook.report = "The learning budget is $1,000 a year (Learning Budget).";
  return {
    model: "claude-haiku-5-5",
    notebook,
    toolCalls: [
      {
        name: "search",
        input: { query: "learning" },
        result: "1. …",
        failed: false,
      },
    ],
    steps: 4,
    usage,
    milliseconds: 1_234,
    ...overrides,
  };
};

describe("RESEARCHER_INSTRUCTIONS", () => {
  it("names the four tools, the step limit, and citing the title as the source", () => {
    for (const name of ["search", "read_url", "save_finding", "write_report"]) {
      expect(RESEARCHER_INSTRUCTIONS).toContain(name);
    }
    expect(MAX_STEPS).toBe(10);
    expect(RESEARCHER_INSTRUCTIONS).toContain("at most 10 steps");
    expect(RESEARCHER_INSTRUCTIONS).toContain("document's title");
  });
});

describe("researchResult", () => {
  it("holds the report, findings, tool calls, usage, dollars and milliseconds", () => {
    const input = run();
    expect(researchResult(input)).toEqual({
      model: "claude-haiku-5-5",
      report: "The learning budget is $1,000 a year (Learning Budget).",
      findings: [{ text: "It is $1,000 a year.", source: "Learning Budget" }],
      toolCalls: input.toolCalls,
      steps: 4,
      usage: {
        inputTokens: 12_000,
        outputTokens: 800,
        cacheReadTokens: 4_000,
        cacheWriteTokens: 2_000,
      },
      dollars: costOf("claude-haiku-5-5", usage),
      milliseconds: 1_234,
    });
  });

  it("prices every model with costOf, the same tokens costing more on a dearer model", () => {
    const haiku = researchResult(run()).dollars!;
    const opus = researchResult(run({ model: "claude-opus-5-5" })).dollars!;
    expect(haiku).toBeGreaterThan(0);
    expect(opus).toBe(costOf("claude-opus-5-5", usage));
    expect(opus).toBeGreaterThan(haiku);
  });

  it("marks a model with no price as null dollars, never 0", () => {
    expect(researchResult(run({ model: "llama3.2" })).dollars).toBeNull();
  });

  it("keeps a run that ended without a report, as null", () => {
    const notebook = new Notebook();
    expect(researchResult(run({ notebook })).report).toBeNull();
  });

  it("takes up to the step limit, and throws past it", () => {
    expect(researchResult(run({ steps: MAX_STEPS })).steps).toBe(10);
    for (const steps of [MAX_STEPS + 1, -1, 2.5]) {
      expect(() => researchResult(run({ steps }))).toThrow(
        `A run makes 0 to 10 model calls; this one reports ${steps}.`,
      );
    }
  });
});

describe("readTopics", () => {
  it("has 5 questions, each answered by documents that exist and say its facts", () => {
    const topics = readTopics();
    expect(topics).toHaveLength(5);
    expect(new Set(topics.map((topic) => topic.id)).size).toBe(5);
  });

  const topic = (sources: string[], facts: string[]) =>
    JSON.stringify([{ id: "t", question: "Q?", sources, facts }]);

  it("rejects a source that isn't a document", () => {
    expect(() =>
      readTopics(topic(["knowledge://policies/nope"], ["anything"])),
    ).toThrow('there is no document at "knowledge://policies/nope"');
  });

  it("rejects a fact no source says", () => {
    expect(() =>
      readTopics(
        topic(["knowledge://policies/refunds"], ["refunds up to $9,999"]),
      ),
    ).toThrow('no source says "refunds up to $9,999"');
  });
});
