import {
  InputGuardrailTripwireTriggered,
  MaxTurnsExceededError,
  Usage,
  type Model,
  type ModelRequest,
  type ModelResponse,
} from "@openai/agents";
import { describe, expect, it } from "vitest";
import { asAdmin } from "@/lib/fixtures/operator";

import { costOf } from "../providers";
import { HANDOFF, inRemit, REMIT, runOpenAI } from "./openai";
import {
  MAX_OUTPUT_TOKENS,
  MAX_STEPS,
  readTopics,
  type Topic,
} from "./researcher";

const HAIKU = "claude-haiku-5-5";
const refunds = readTopics().find((topic) => topic.id === "refunds")!;
const france: Topic = {
  id: "france",
  question: "What is the capital of France?",
  sources: [],
  facts: [],
};
const FINDING = {
  text: "Support can refund up to $200 without approval.",
  source: "Refunds",
};

/** One model reply: tool calls, each by name with its arguments, or else text. */
function reply(calls: Record<string, unknown> = {}, text = ""): ModelResponse {
  const entries = Object.entries(calls);
  return {
    usage: new Usage({
      requests: 1,
      inputTokens: 100,
      outputTokens: 10,
      totalTokens: 110,
    }),
    output: entries.length
      ? entries.map(([name, args], i) => ({
          type: "function_call" as const,
          callId: `call-${name}-${i}`,
          name,
          arguments: JSON.stringify(args),
          status: "completed" as const,
        }))
      : [
          {
            type: "message" as const,
            role: "assistant" as const,
            status: "completed" as const,
            content: [{ type: "output_text" as const, text }],
          },
        ],
  };
}

/** A model that answers from `answer` and keeps every request it was sent. */
function scripted(
  answer: (request: ModelRequest, call: number) => ModelResponse,
) {
  const requests: ModelRequest[] = [];
  const model: Model = {
    getResponse: async (request) => {
      requests.push(request);
      return answer(request, requests.length - 1);
    },
    async *getStreamedResponse() {
      throw new Error("The research run doesn't stream.");
    },
  };
  return { model, requests };
}

const run = (topic: Topic, model: Model) =>
  runOpenAI({ topic, model, modelId: HAIKU, embedder: null });

describe("the remit guardrail", () => {
  it("refuses a question about the capital of France with no model call", async () => {
    const { model, requests } = scripted(() => reply({}, "Paris."));

    const refused = await run(france, model).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(InputGuardrailTripwireTriggered);
    expect(
      (refused as InputGuardrailTripwireTriggered).result.output
        .tripwireTriggered,
    ).toBe(true);
    expect(requests).toHaveLength(0);
  });

  it("holds 20 subjects and lets every practice topic through, by the start of a word", () => {
    expect(new Set(REMIT).size).toBe(20);
    for (const topic of readTopics())
      expect(inRemit(topic.question)).toBe(true);
    expect(inRemit("Can I work remotely?")).toBe(true);
    expect(inRemit("What is the capital of France?")).toBe(false);
    // A subject inside a word doesn't count: "preorder" doesn't start with "order".
    expect(inRemit("A preorder")).toBe(false);
  });
});

describe("runOpenAI", () => {
  it(
    "researches with the Researcher, hands off to the Writer, and ends on write_report",
    asAdmin(async () => {
      const script = [
        reply({ search: { query: "refund limit" } }),
        reply({ save_finding: FINDING }),
        reply({ [HANDOFF]: {} }),
        reply({ write_report: { report: "Up to $200 alone (Refunds)." } }),
      ];
      const { model, requests } = scripted((_, call) => script[call]!);

      const result = await run(refunds, model);

      expect(result).toMatchObject({
        model: HAIKU,
        report: "Up to $200 alone (Refunds).",
        findings: [FINDING],
        steps: 4,
        usage: { inputTokens: 400, outputTokens: 40 },
      });
      expect(result.toolCalls.map((call) => call.name)).toEqual([
        "search",
        "save_finding",
        "write_report",
      ]);
      expect(result.dollars).toBe(
        costOf(HAIKU, { inputTokens: 400, outputTokens: 40 }),
      );
      // The Researcher has the 3 research tools and the handoff; the Writer only
      // write_report, which it must call.
      expect(requests[0]!.tools.map((tool) => tool.name).sort()).toEqual([
        "read_url",
        "save_finding",
        "search",
      ]);
      expect(requests[0]!.handoffs.map((h) => h.toolName)).toEqual([HANDOFF]);
      expect(requests[0]!.systemInstructions).toContain(HANDOFF);
      expect(requests[0]!.systemInstructions).toContain(
        "never write the report yourself",
      );
      expect(requests[3]!.tools.map((tool) => tool.name)).toEqual([
        "write_report",
      ]);
      expect(requests[3]!.modelSettings.toolChoice).toBe("write_report");
      // Every call is capped at the shared output limit.
      for (const request of requests) {
        expect(request.modelSettings.maxTokens).toBe(MAX_OUTPUT_TOKENS);
      }
    }),
  );

  it(
    "hands the Writer no thinking block, which the API refuses in another agent's call",
    asAdmin(async () => {
      const thinking = {
        type: "reasoning" as const,
        content: [{ type: "input_text" as const, text: "Search first." }],
        providerData: { signature: "bound-to-the-researcher" },
      };
      const withThinking = (response: ModelResponse): ModelResponse => ({
        ...response,
        output: [thinking, ...response.output],
      });
      const script = [
        withThinking(reply({ search: { query: "refund limit" } })),
        withThinking(reply({ save_finding: FINDING })),
        withThinking(reply({ [HANDOFF]: {} })),
        reply({ write_report: { report: "Up to $200 alone (Refunds)." } }),
      ];
      const { model, requests } = scripted((_, call) => script[call]!);

      const result = await run(refunds, model);

      expect(result.report).toBe("Up to $200 alone (Refunds).");
      const sent = (index: number) => JSON.stringify(requests[index]!.input);
      // The Researcher keeps its own thinking; the Writer gets none of it.
      expect(sent(1)).toContain("bound-to-the-researcher");
      expect(sent(3)).not.toContain("bound-to-the-researcher");
      expect(sent(3)).not.toContain('"type":"reasoning"');
      // The rest of the research still reaches the Writer.
      expect(sent(3)).toContain("refund limit");
    }),
  );

  it("refuses a tool call with a key the tool doesn't have, never dropping it", async () => {
    const script = [
      reply({ search: { query: "refund limit", limit: 50 } }),
      reply({ [HANDOFF]: {} }),
      reply({ write_report: { report: "Nothing found." } }),
    ];
    const { model } = scripted((_, call) => script[call]!);

    const result = await run(refunds, model);

    expect(result.toolCalls[0]).toMatchObject({ name: "search", failed: true });
    expect(result.toolCalls[0]!.result).toContain("limit");
  });

  it("stops at MAX_STEPS model calls, however long research goes on", async () => {
    const { model, requests } = scripted(() =>
      reply({ search: { query: "refund" } }),
    );

    await expect(run(refunds, model)).rejects.toBeInstanceOf(
      MaxTurnsExceededError,
    );
    expect(requests).toHaveLength(MAX_STEPS);
  });
});
