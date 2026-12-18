import "server-only";

import { createAnthropic } from "@ai-sdk/anthropic";
import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  isStepCount,
  streamText,
  tool as sdkTool,
  toUIMessageStream,
  type LanguageModel,
  type SystemModelMessage,
  type ToolSet,
  type UIMessage,
} from "ai";

import { config, type LlmProvider } from "./config.ts";
import { summaryNote } from "./context.ts";
import { ANTHROPIC_MODELS, MAX_TOOL_ROUNDS, runTool } from "./providers.ts";
import { traced } from "./tracing.ts";
import { customerTools, type Tool } from "./tools.ts";

/**
 * The web chat's model and tools, through the AI SDK. The model ids come from the same
 * provider lists as `pnpm chat` (`src/lib/providers.ts`), and the tools are the same
 * registry (`src/lib/tools.ts`), so the terminal and the web agree on both.
 */

/**
 * The web chat's tools: the customer set, with the knowledge tools scoped to the faq
 * and policies sections, the calculator and read_url (`customerTools`).
 */
export function webTools(): Tool[] {
  return customerTools();
}

/** Output tokens per step at most, so one request can't run up a large bill. */
export const CHAT_MAX_OUTPUT_TOKENS = 4_000;

/**
 * The web chat can't run: the provider has no AI SDK adapter, the model is unknown, or
 * the API key is missing. The message is for the server log, not for callers.
 */
export class ChatModelError extends Error {
  override name = "ChatModelError";
}

/**
 * The AI SDK model for the configured provider (LLM_PROVIDER): its default model, the
 * first in its list, or the id in CHAT_MODEL, with ANTHROPIC_API_KEY from config. Throws
 * a ChatModelError for an id that isn't in the provider's list, for a missing key, and
 * for `claude-cli`, which has no AI SDK adapter. `chatModel("small")` is the provider's
 * small model, for side jobs such as remembering facts, while replies keep theirs.
 * Every call it makes is recorded in the traces table (`traced`).
 */
export function chatModel(
  options:
    | {
        provider?: LlmProvider;
        model?: string | null;
      }
    | "small" = {},
): LanguageModel {
  // "small": the provider's small model, the first in its list, whatever CHAT_MODEL says.
  if (options === "small") {
    return chatModel({ model: ANTHROPIC_MODELS[0].id });
  }
  let provider: LlmProvider;
  try {
    provider = options.provider ?? config.llmProvider;
  } catch (error) {
    // An invalid LLM_PROVIDER, or claude-cli outside development.
    throw new ChatModelError((error as Error).message);
  }
  if (provider !== "anthropic") {
    throw new ChatModelError(
      `The web chat has no AI SDK adapter for LLM_PROVIDER=${provider}; use anthropic.`,
    );
  }
  const id = options.model ?? config.chatModel ?? ANTHROPIC_MODELS[0].id;
  if (!ANTHROPIC_MODELS.some((model) => model.id === id)) {
    throw new ChatModelError(
      `Unknown anthropic model "${id}" in CHAT_MODEL. Expected one of: ` +
        `${ANTHROPIC_MODELS.map((model) => model.id).join(", ")}.`,
    );
  }
  const apiKey = config.anthropicApiKey;
  if (!apiKey) {
    throw new ChatModelError("The web chat needs ANTHROPIC_API_KEY.");
  }
  return traced(createAnthropic({ apiKey })(id));
}

/**
 * The registry's tools in the AI SDK's `tool()` shape: the same description and Zod
 * schema, and an `execute` that runs the tool through `runTool`, as the terminal's tool
 * loop does. A failed call throws its message, so the stream shows it as a tool error
 * and the model reads what went wrong.
 */
export function chatTools(tools: readonly Tool[] = webTools()): ToolSet {
  return Object.fromEntries(
    tools.map((registered) => [
      registered.name,
      sdkTool({
        description: registered.description,
        inputSchema: registered.input,
        execute: async (input: unknown) => {
          const call = await runTool(tools, registered.name, input);
          if (call.isError) throw new Error(call.result);
          return call.result;
        },
      }),
    ]),
  );
}

/**
 * The names of tools that `messages` have parts for but `tools` lacks, such as a
 * save_note call in a history the web chat never made. `safeValidateUIMessages` accepts
 * those parts without a schema to check them against, so the route refuses them itself.
 */
export function unknownTools(messages: UIMessage[], tools: ToolSet): string[] {
  const unknown = new Set<string>();
  for (const message of messages) {
    for (const part of message.parts) {
      const name =
        part.type === "dynamic-tool"
          ? part.toolName
          : part.type.startsWith("tool-")
            ? part.type.slice("tool-".length)
            : null;
      if (name !== null && !Object.hasOwn(tools, name)) unknown.add(name);
    }
  }
  return [...unknown];
}

/**
 * The chat's instructions as system messages: the prompt first, marked as a cache
 * breakpoint, so the tools and the prompt, the same on every turn, are read from
 * Anthropic's prompt cache (once they clear the model's minimum prefix); then the
 * memory note and the summary of what was left out, which differ between visitors and
 * chats, as a second message only when one of them has something to say, since the API
 * rejects an empty text block.
 */
export function systemMessages(
  prompt: string,
  memoryNote?: string,
  summary?: string | null,
): SystemModelMessage[] {
  const extra = [memoryNote, summary ? summaryNote(summary) : null]
    .filter(Boolean)
    .join("\n\n");
  return [
    {
      role: "system",
      content: prompt,
      providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } },
    },
    ...(extra ? [{ role: "system" as const, content: extra }] : []),
  ];
}

/**
 * Streams the model's reply to validated UI messages as a UI message stream response:
 * with the given system prompt (`systemMessages`) and `tools`, for up to MAX_TOOL_ROUNDS steps, the same 8
 * rounds as the terminal's tool loop, and CHAT_MAX_OUTPUT_TOKENS per step.
 */
export async function streamChat(options: {
  model: LanguageModel;
  messages: UIMessage[];
  tools: ToolSet;
  /** The system prompt's text: the version `promptOf` picked for this chat. */
  system: string;
  /** What WorkBot remembers about the person (`memoryNote`), added to the instructions. */
  memoryNote?: string;
  /** A summary of the messages left out to fit the budget (`summaryNote`), if any. */
  summary?: string | null;
  /** Called with the finished reply once the stream ends; true when it was cut short. */
  onEnd?: (reply: UIMessage, aborted: boolean) => void;
  headers?: HeadersInit;
  /** The request's signal: a client that disconnects stops the model and the tools. */
  signal?: AbortSignal;
}): Promise<Response> {
  const result = streamText({
    model: options.model,
    system: systemMessages(options.system, options.memoryNote, options.summary),
    messages: await convertToModelMessages(options.messages, {
      tools: options.tools,
      // A tool call the client stopped before its result arrived is left out; the
      // model API refuses a call with no result.
      ignoreIncompleteToolCalls: true,
    }),
    tools: options.tools,
    stopWhen: isStepCount(MAX_TOOL_ROUNDS),
    maxOutputTokens: CHAT_MAX_OUTPUT_TOKENS,
    abortSignal: options.signal,
  });
  return createUIMessageStreamResponse({
    stream: toUIMessageStream({
      stream: result.stream,
      tools: options.tools,
      onEnd: ({ responseMessage, isAborted }) =>
        options.onEnd?.(responseMessage, isAborted),
    }),
    headers: options.headers,
  });
}
