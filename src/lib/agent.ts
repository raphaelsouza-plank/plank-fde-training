import "server-only";

import {
  generateText,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
  type ToolResultPart,
  type ToolSet,
} from "ai";

// Relative `.ts` imports, so plain Node can load it for `pnpm chat`'s /investigate.
import { ANTHROPIC_MODELS, priceOf, weightedInput } from "./providers.ts";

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
  /** Each model call's tokens, as the provider reported them. */
  usage?: (usage: LanguageModelUsage) => void;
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
    priceOf(id) ??
    ANTHROPIC_MODELS.reduce((most, entry) =>
      entry.outputPrice > most.outputPrice ? entry : most,
    )
  );
}

/** Anthropic prompt caching, priced by `weightedInput` in `providers.ts`. */
const CACHE = { anthropic: { cacheControl: { type: "ephemeral" } } } as const;

/**
 * A model call's cost in dollars for the loop's dollar limit, cached input at its own
 * price: unlike `costOf` in `providers.ts`, an unpriced model is charged at the most
 * expensive price (`pricesOf`), so the limit still holds.
 */
function dollarsOf(
  usage: LanguageModelUsage,
  prices: { inputPrice: number; outputPrice: number },
): number {
  const input = weightedInput({
    inputTokens: usage.inputTokens ?? 0,
    cacheReadTokens: usage.inputTokenDetails?.cacheReadTokens,
    cacheWriteTokens: usage.inputTokenDetails?.cacheWriteTokens,
  });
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
  // One deadline for the whole run, set now: every model call and tool gets it, so none
  // can outlive the time limit.
  const deadline = AbortSignal.timeout(limits.time);
  const endsAt = Date.now() + limits.time;
  // The signal flips only when its timer runs; the clock catches a deadline passed
  // while something held the thread.
  const late = () => deadline.aborted || Date.now() >= endsAt;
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
    if (late()) return end("time");
    if (dollars >= limits.dollars) return end("dollars");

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
        abortSignal: deadline,
      });
    } catch (error) {
      if (late()) return end("time");
      throw error;
    }
    steps += 1;
    dollars += dollarsOf(response.usage, prices);
    on.usage?.(response.usage);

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
      // Past the deadline, the call isn't started at all: a tool with side effects must
      // not act while its result says it was stopped.
      const ran = late()
        ? null
        : await beforeDeadline(
            runCall(call, tools, messages, deadline),
            deadline,
          );
      // A tool still running when the time is up ends the run. The step's calls get
      // their results, the unfinished ones an error, so the messages handed back stay
      // a valid conversation.
      if (ran === null) {
        for (const unfinished of calls.slice(results.length)) {
          results.push({
            type: "tool-result",
            toolCallId: unfinished.toolCallId,
            toolName: unfinished.toolName,
            output: { type: "error-text", value: OUT_OF_TIME },
          });
        }
        messages.push({ role: "tool", content: results });
        return end("time");
      }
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

/** The result of a tool call the time limit cut short. */
export const OUT_OF_TIME = "Stopped: the run reached its time limit.";

/** `work`'s value, or null if `deadline` passes first (the work has the same signal). */
async function beforeDeadline<T>(
  work: Promise<T>,
  deadline: AbortSignal,
): Promise<T | null> {
  if (deadline.aborted) return null;
  let onAbort: () => void = () => {};
  const timedOut = new Promise<null>((resolve) => {
    onAbort = () => resolve(null);
    deadline.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work, timedOut]);
  } finally {
    deadline.removeEventListener("abort", onAbort);
  }
}
