import "server-only";

import {
  generateText,
  type LanguageModel,
  type LanguageModelUsage,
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

/** Anthropic prompt caching: cache reads cost a tenth of input, writes a quarter more. */
const CACHE = { anthropic: { cacheControl: { type: "ephemeral" } } } as const;
const CACHE_READ_RATE = 0.1;
const CACHE_WRITE_RATE = 1.25;

/** A model call's cost in dollars, cached input at its own price. */
function costOf(
  usage: LanguageModelUsage,
  prices: { inputPrice: number; outputPrice: number },
): number {
  const read = usage.inputTokenDetails?.cacheReadTokens ?? 0;
  const written = usage.inputTokenDetails?.cacheWriteTokens ?? 0;
  const fresh = Math.max(0, (usage.inputTokens ?? 0) - read - written);
  const input = fresh + read * CACHE_READ_RATE + written * CACHE_WRITE_RATE;
  return (
    (input * prices.inputPrice +
      (usage.outputTokens ?? 0) * prices.outputPrice) /
    1_000_000
  );
}

/** The messages to send, the last one marked for caching, so each step reuses the last. */
function withCacheMark(messages: ModelMessage[]): ModelMessage[] {
  const last = messages.at(-1);
  if (!last) return messages;
  return [
    ...messages.slice(0, -1),
    { ...last, providerOptions: { ...last.providerOptions, ...CACHE } },
  ];
}

/** Sent in place of a reply that was cut off or empty, so the model answers properly. */
export const RETRY_ANSWER =
  "Your last reply was cut off or empty. Answer again, briefly, or call a tool.";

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
  if (!Object.hasOwn(tools, done)) {
    throw new Error(
      `runAgent: the done tool "${done}" is not one of its tools.`,
    );
  }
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

    const timeout = AbortSignal.timeout(left);
    let response;
    try {
      response = await generateText({
        model,
        // The system prompt and the history so far are cached, so later steps pay a
        // tenth for what they resend.
        instructions: {
          role: "system",
          content: system,
          providerOptions: CACHE,
        },
        messages: withCacheMark(messages),
        tools: definitions,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        abortSignal: timeout,
      });
    } catch (error) {
      if (timeout.aborted || Date.now() - started >= limits.time) {
        return end("time");
      }
      throw error;
    }
    steps += 1;
    dollars += costOf(response.usage, prices);

    // The model's own messages; the tool results are this loop's, below.
    messages.push(
      ...response.responseMessages.filter((message) => message.role !== "tool"),
    );

    const calls = response.content.filter((part) => part.type === "tool-call");
    const text = response.text.trim();
    if (calls.length === 0) {
      // A reply cut off at the token cap, or an empty one, isn't an answer: ask again.
      if (response.finishReason === "length" || !text) {
        messages.push({ role: "user", content: RETRY_ANSWER });
        continue;
      }
      return end("answered", text);
    }
    if (text) on.thought?.(text);

    const results: ToolResultPart[] = [];
    let finished: { input: unknown } | null = null;
    for (const call of calls) {
      const remaining = limits.time - (Date.now() - started);
      const ran = await withDeadline(
        runCall(
          call,
          tools,
          messages,
          AbortSignal.timeout(Math.max(0, remaining)),
        ),
        remaining,
      );
      // A tool still running when the time is up ends the run.
      if (ran === null) return end("time");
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
  abortSignal: AbortSignal,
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
        abortSignal: AbortSignal;
        context: unknown;
      },
    ) => unknown;
    let output = await execute(call.input, {
      toolCallId: call.toolCallId,
      messages,
      abortSignal,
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

/** `work`'s value, or null when `ms` pass first (the work is left to its abort signal). */
async function withDeadline<T>(
  work: Promise<T>,
  ms: number,
): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), Math.max(0, ms));
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
