import "server-only";

import { createAnthropic } from "@ai-sdk/anthropic";
import {
  Agent,
  handoff,
  Runner,
  tool as agentTool,
  type InputGuardrail,
  type Model,
} from "@openai/agents";
import { aisdk } from "@openai/agents-extensions/ai-sdk";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for the scripts.
import type { Embedder } from "../embeddings.ts";
import { runTool, type CallUsage } from "../providers.ts";
import type { Tool } from "../tool.ts";
import {
  MAX_STEPS,
  RESEARCHER_INSTRUCTIONS,
  researchResult,
  type ResearchResult,
  type ResearchToolCall,
  type Topic,
} from "./researcher.ts";
import { Notebook, researchTools } from "./tools.ts";

/**
 * The researcher on the OpenAI Agents SDK, run on Claude through the AI SDK adapter (no
 * OpenAI key): a Researcher agent with search, read_url and save_finding hands off to
 * a Writer agent with write_report. An input guardrail refuses a topic outside the
 * research desk's remit before any model call. Tracing is off: its exporter needs an
 * OpenAI key.
 */

/** The research desk's remit: a topic must name at least one of these subjects. */
export const REMIT = [
  "order",
  "shipping",
  "delivery",
  "return",
  "refund",
  "invoice",
  "payment",
  "expense",
  "vendor",
  "supplier",
  "customer",
  "purchase",
  "budget",
  "learning",
  "laptop",
  "hardware",
  "security",
  "account",
  "remote",
  "travel",
] as const;

/** True when one of `text`'s words starts with a subject of the remit: refunds, remotely. */
export function inRemit(text: string): boolean {
  return text
    .toLowerCase()
    .split(/[^a-z]+/)
    .some((word) => REMIT.some((subject) => word.startsWith(subject)));
}

/** Refuses a topic outside the remit. It blocks: the agent's first call waits for it. */
export const remitGuardrail: InputGuardrail = {
  name: "research desk remit",
  runInParallel: false,
  execute: async ({ input }) => {
    const text = typeof input === "string" ? input : JSON.stringify(input);
    const inside = inRemit(text);
    return {
      tripwireTriggered: !inside,
      outputInfo: inside
        ? "The topic is in the research desk's remit."
        : `The topic names none of the research desk's subjects: ${REMIT.join(", ")}.`,
    };
  },
};

/** The handoff tool, named after the agent it hands off to; the instructions name it. */
export const HANDOFF = "transfer_to_writer";

/** Claude on Anthropic's API through the AI SDK adapter, billed to `apiKey`. */
export function anthropicAgentModel(model: string, apiKey: string): Model {
  return aisdk(createAnthropic({ apiKey })(model));
}

/** A research tool as an Agents SDK tool, run through `runTool`, recording each call. */
function asAgentTool(registered: Tool, toolCalls: ResearchToolCall[]) {
  return agentTool({
    name: registered.name,
    description: registered.description,
    // Non-strict, so runTool's Zod schema, not the SDK, decides what is valid.
    parameters: {
      ...registered.inputSchema,
      additionalProperties: true,
    } as never,
    strict: false,
    execute: async (input) => {
      const ran = await runTool([registered], registered.name, input);
      toolCalls.push({
        name: registered.name,
        input,
        result: ran.result,
        failed: ran.isError,
      });
      return ran.result;
    },
  });
}

/**
 * The two agents: the Researcher, with search, read_url, save_finding and the handoff
 * to the Writer, which only writes the report and ends the run when it has.
 */
export function researchAgents({
  model,
  tools,
  toolCalls,
}: {
  model: Model;
  tools: Tool[];
  toolCalls: ResearchToolCall[];
}) {
  const named = (name: string) => {
    const found = tools.find((tool) => tool.name === name);
    if (!found) throw new Error(`No research tool named ${name}.`);
    return asAgentTool(found, toolCalls);
  };
  const writer = new Agent({
    name: "Writer",
    instructions: `${RESEARCHER_INSTRUCTIONS}

You are the writer. The researcher has saved the findings. Write the report with write_report from those findings only.`,
    model,
    tools: [named("write_report")],
    modelSettings: { toolChoice: "write_report" },
    toolUseBehavior: { stopAtToolNames: ["write_report"] },
  });
  const researcher = new Agent({
    name: "Researcher",
    instructions: `${RESEARCHER_INSTRUCTIONS}

You are the researcher. Do steps 1 to 3, then transfer to the writer with ${HANDOFF}: never write the report yourself.`,
    model,
    tools: [named("search"), named("read_url"), named("save_finding")],
    handoffs: [handoff(writer, { toolNameOverride: HANDOFF })],
    inputGuardrails: [remitGuardrail],
  });
  return { researcher, writer };
}

/**
 * Researches `topic` with the two agents on `model`. Throws the guardrail's
 * InputGuardrailTripwireTriggered for a topic outside the remit, before any model
 * call, and MaxTurnsExceededError past MAX_STEPS model calls.
 */
export async function runOpenAI({
  topic,
  model,
  modelId,
  embedder,
}: {
  topic: Topic;
  model: Model;
  modelId: string;
  embedder: Embedder | null;
}): Promise<ResearchResult> {
  const started = Date.now();
  const notebook = new Notebook();
  const toolCalls: ResearchToolCall[] = [];
  const { researcher } = researchAgents({
    model,
    tools: researchTools(notebook, embedder),
    toolCalls,
  });
  // Tracing off: its exporter sends traces to OpenAI, which needs an OpenAI key.
  const result = await new Runner({ tracingDisabled: true }).run(
    researcher,
    topic.question,
    { maxTurns: MAX_STEPS },
  );

  const usage: CallUsage = { inputTokens: 0, outputTokens: 0 };
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  for (const response of result.rawResponses) {
    usage.inputTokens! += response.usage.inputTokens;
    usage.outputTokens! += response.usage.outputTokens;
    for (const details of response.usage.inputTokensDetails) {
      cacheReadTokens += Number(details?.cached_tokens ?? 0);
      cacheWriteTokens += Number(details?.cache_write_tokens ?? 0);
    }
  }
  usage.inputTokenDetails = { cacheReadTokens, cacheWriteTokens };

  return researchResult({
    model: modelId,
    notebook,
    toolCalls,
    steps: result.rawResponses.length,
    usage,
    milliseconds: Date.now() - started,
  });
}
