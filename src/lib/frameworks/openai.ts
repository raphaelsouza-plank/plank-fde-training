import "server-only";

import { createAnthropic } from "@ai-sdk/anthropic";
import {
  Agent,
  handoff,
  Runner,
  tool as agentTool,
  type HandoffInputData,
  type InputGuardrail,
  type Model,
} from "@openai/agents";
import { aisdk } from "@openai/agents-extensions/ai-sdk";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for the scripts.
import type { Embedder } from "../embeddings.ts";
import type { CallUsage } from "../providers.ts";
import type { Tool } from "../tool.ts";
import {
  addUsage,
  MAX_OUTPUT_TOKENS,
  MAX_STEPS,
  RESEARCHER_INSTRUCTIONS,
  researchResult,
  runResearchTool,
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
const remitGuardrail: InputGuardrail = {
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

/** The JSON Schema shape the Agents SDK takes for a non-strict tool's parameters. */
type NonStrictParameters = {
  type: "object";
  properties: Record<string, never>;
  required: never[];
  additionalProperties: true;
};

/**
 * A research tool as an Agents SDK tool, run through `runTool`, recording each call.
 * Non-strict, so the tool's Zod schema decides what is valid: the SDK passes JSON Schema
 * arguments on unchecked, and wants `additionalProperties: true` there. The schema runs
 * strict, so a key the tool doesn't have comes back as an error, never dropped.
 */
function asAgentTool(registered: Tool, toolCalls: ResearchToolCall[]) {
  const strict: Tool = { ...registered, input: registered.input.strict() };
  return agentTool({
    name: registered.name,
    description: registered.description,
    parameters: {
      ...registered.inputSchema,
      additionalProperties: true,
    } as NonStrictParameters,
    strict: false,
    execute: async (input) =>
      (
        await runResearchTool(
          [strict],
          registered.name,
          input as Record<string, unknown>,
          toolCalls,
        )
      ).result,
  });
}
/**
 * The handoff's history without the Researcher's thinking: Anthropic binds each thinking
 * block to the system prompt and tools it was made under, and refuses it in the Writer's
 * call, which has its own. The findings reach the Writer through the shared notebook.
 */
const withoutThinking = (input: HandoffInputData): HandoffInputData => ({
  ...input,
  inputHistory: Array.isArray(input.inputHistory)
    ? input.inputHistory.filter((item) => item.type !== "reasoning")
    : input.inputHistory,
  preHandoffItems: input.preHandoffItems.filter(
    (item) => item.type !== "reasoning_item",
  ),
  newItems: input.newItems.filter((item) => item.type !== "reasoning_item"),
});

/**
 * The Researcher, with search, read_url, save_finding and the handoff to the Writer,
 * which only writes the report and ends the run when it has.
 */
function researcherAgent({
  model,
  tools,
  toolCalls,
}: {
  model: Model;
  tools: Tool[];
  toolCalls: ResearchToolCall[];
}) {
  const agentTools = tools.map((tool) => asAgentTool(tool, toolCalls));
  const writes = (tool: { name: string }) => tool.name === "write_report";
  const writer = new Agent({
    name: "Writer",
    instructions: `${RESEARCHER_INSTRUCTIONS}

You are the writer. The researcher has saved the findings. Write the report with write_report from those findings only.`,
    model,
    tools: agentTools.filter(writes),
    modelSettings: { toolChoice: "write_report", maxTokens: MAX_OUTPUT_TOKENS },
    toolUseBehavior: { stopAtToolNames: ["write_report"] },
  });
  const researcher = new Agent({
    name: "Researcher",
    instructions: `${RESEARCHER_INSTRUCTIONS}

You are the researcher. Do steps 1 to 3, then transfer to the writer with ${HANDOFF}: never write the report yourself.`,
    model,
    tools: agentTools.filter((tool) => !writes(tool)),
    modelSettings: { maxTokens: MAX_OUTPUT_TOKENS },
    handoffs: [
      handoff(writer, {
        toolNameOverride: HANDOFF,
        inputFilter: withoutThinking,
      }),
    ],
    inputGuardrails: [remitGuardrail],
  });
  return researcher;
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
  const researcher = researcherAgent({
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

  const usage = result.rawResponses
    .map(({ usage: used }): CallUsage => ({
      inputTokens: used.inputTokens,
      outputTokens: used.outputTokens,
      inputTokenDetails: {
        cacheReadTokens: sum(used.inputTokensDetails, "cached_tokens"),
        cacheWriteTokens: sum(used.inputTokensDetails, "cache_write_tokens"),
      },
    }))
    .reduce(addUsage, {});

  return researchResult({
    model: modelId,
    notebook,
    toolCalls,
    steps: result.rawResponses.length,
    usage,
    milliseconds: Date.now() - started,
  });
}

/** One count summed over a response's token details, the AI SDK adapter's cache counts. */
function sum(details: readonly Record<string, unknown>[], key: string): number {
  return details.reduce((total, entry) => total + Number(entry?.[key] ?? 0), 0);
}
