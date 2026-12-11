import "server-only";

import {
  generateText,
  type LanguageModel,
  type ModelMessage,
  type ToolResultPart,
  type ToolSet,
} from "ai";

import { ANTHROPIC_MODELS } from "@/lib/providers";

/**
 * An agent loop over the AI SDK: the model works on `task` with `tools`, one model call
 * per step, until it answers in text or calls the `done` tool, or a limit is reached.
 *
 * Each step sends the conversation so far, appends the model's response, runs every tool
 * call it made through `tools`, and appends one tool message with all the results. A tool
 * that throws, and an invalid call (a tool the loop wasn't given, or input its schema
 * rejects), come back as an error result the model reads on its next step: the loop
 * never throws for them, so the model can recover.
 */

/** Why a run ended. */
export type Stopped = "answered" | "steps" | "dollars" | "time";

export type AgentLimits = {
  /** Model calls at most. */
  steps: number;
  /** Spend at most, in US dollars, from each call's tokens at the model's prices. */
  dollars: number;
  /** Wall-clock time at most, in milliseconds, model calls and tools included. */
  time: number;
};

export const DEFAULT_LIMITS: AgentLimits = {
  steps: 15,
  dollars: 0.1,
  time: 60_000,
};

/** One tool call as it ran: its input, its result (or error text) and whether it failed. */
export type AgentToolCall = {
  id: string;
  name: string;
  input: unknown;
  result: string;
  failed: boolean;
};

export type AgentEvents = {
  /** The model's words between tool calls. */
  thought?: (text: string) => void;
  /** Each tool call once it has run. */
  tool?: (call: AgentToolCall) => void;
};

/**
 * How a run ended. Both endings of a finished task give the same shape: `stopped` is
 * "answered", with `answer` the model's text, or the done tool's input as JSON when it
 * ended that way (`done` holds the input itself).
 */
export type AgentResult = {
  stopped: Stopped;
  answer: string | null;
  done: unknown;
  steps: number;
  dollars: number;
  messages: ModelMessage[];
};

/** Output tokens one model call may spend at most. */
const MAX_OUTPUT_TOKENS = 4_000;

/**
 * Dollars per million tokens for `model`. A model WorkBot doesn't list is priced as the
 * most expensive one it does, so the dollar limit still holds.
 */
function pricesOf(model: LanguageModel): {
  inputPrice: number;
  outputPrice: number;
} {
  const id = typeof model === "string" ? model : model.modelId;
  return (
    ANTHROPIC_MODELS.find((entry) => entry.id === id) ??
    ANTHROPIC_MODELS.reduce((most, entry) =>
      entry.outputPrice > most.outputPrice ? entry : most,
    )
  );
}

/** A tool's result as text for the model and the events. */
function asText(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** An error's message, for an error result the model reads. */
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function runAgent({
  model,
  system,
  task,
  tools,
  done,
  limits: limitsIn = {},
  on = {},
}: {
  model: LanguageModel;
  system: string;
  task: string;
  tools: ToolSet;
  /** The name of the tool that ends the task; it must be one of `tools`. */
  done: string;
  limits?: Partial<AgentLimits>;
  on?: AgentEvents;
}): Promise<AgentResult> {
  const limits = { ...DEFAULT_LIMITS, ...limitsIn };
  const prices = pricesOf(model);
  const started = Date.now();
  const messages: ModelMessage[] = [{ role: "user", content: task }];
  // The model sees each tool's description and schema; the loop runs them itself.
  const definitions = Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => [
      name,
      { ...tool, execute: undefined },
    ]),
  ) as ToolSet;

  let steps = 0;
  let dollars = 0;
  const end = (
    stopped: Stopped,
    answer: string | null = null,
    doneInput: unknown = null,
  ): AgentResult => ({
    stopped,
    answer,
    done: doneInput,
    steps,
    dollars,
    messages,
  });

  while (steps < limits.steps) {
    const left = limits.time - (Date.now() - started);
    if (left <= 0) return end("time");
    if (dollars >= limits.dollars) return end("dollars");

    let response;
    try {
      response = await generateText({
        model,
        instructions: system,
        messages,
        tools: definitions,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        abortSignal: AbortSignal.timeout(left),
      });
    } catch (error) {
      if (Date.now() - started >= limits.time) return end("time");
      throw error;
    }
    steps += 1;
    dollars +=
      ((response.usage.inputTokens ?? 0) * prices.inputPrice +
        (response.usage.outputTokens ?? 0) * prices.outputPrice) /
      1_000_000;

    // The model's own messages; the tool results are this loop's, below.
    messages.push(
      ...response.responseMessages.filter((message) => message.role !== "tool"),
    );

    const calls = response.content.filter((part) => part.type === "tool-call");
    const text = response.text.trim();
    if (calls.length === 0) return end("answered", text);
    if (text) on.thought?.(text);

    const results: ToolResultPart[] = [];
    let finished: { input: unknown } | null = null;
    for (const call of calls) {
      const ran = await runCall(call, tools, messages);
      on.tool?.({
        id: call.toolCallId,
        name: call.toolName,
        input: call.input,
        ...ran,
      });
      results.push({
        type: "tool-result",
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        output: ran.failed
          ? { type: "error-text", value: ran.result }
          : { type: "text", value: ran.result },
      });
      if (call.toolName === done && !ran.failed)
        finished = { input: call.input };
    }
    messages.push({ role: "tool", content: results });

    if (finished) {
      return end("answered", asText(finished.input), finished.input);
    }
  }
  return end("steps");
}

/** Runs one tool call: its result as text, or the error text and `failed`. */
async function runCall(
  call: {
    toolCallId: string;
    toolName: string;
    input: unknown;
    invalid?: boolean;
    error?: unknown;
  },
  tools: ToolSet,
  messages: ModelMessage[],
): Promise<{ result: string; failed: boolean }> {
  // A tool the loop wasn't given, or input its schema rejects: the SDK marks the call.
  if (call.invalid) {
    return { result: errorText(call.error), failed: true };
  }
  const tool = tools[call.toolName];
  if (!tool) {
    return {
      result: `There is no tool named ${call.toolName}.`,
      failed: true,
    };
  }
  if (!tool.execute) return { result: "", failed: false };
  try {
    const execute = tool.execute as (
      input: unknown,
      options: {
        toolCallId: string;
        messages: ModelMessage[];
        context: unknown;
      },
    ) => unknown;
    let output = await execute(call.input, {
      toolCallId: call.toolCallId,
      messages,
      context: undefined,
    });
    // A tool that streams its output: the last value is the result.
    if (
      output &&
      typeof output === "object" &&
      Symbol.asyncIterator in output
    ) {
      let last: unknown;
      for await (const value of output as AsyncIterable<unknown>) last = value;
      output = last;
    }
    return { result: asText(output), failed: false };
  } catch (error) {
    return { result: errorText(error), failed: true };
  }
}
