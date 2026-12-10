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
  type ToolSet,
  type UIMessage,
} from "ai";

import { config, type LlmProvider } from "@/lib/config";
import { ANTHROPIC_MODELS, MAX_TOOL_ROUNDS, runTool } from "@/lib/providers";
import { SYSTEM_PROMPT } from "@/lib/system-prompt";
import { getTools, type Tool } from "@/lib/tools";

/**
 * The web chat's model and tools, through the AI SDK. The model ids come from the same
 * provider lists as `pnpm chat` (`src/lib/providers.ts`), and the tools are the same
 * registry (`src/lib/tools.ts`), so the terminal and the web agree on both.
 */

/** Who the web chat's notes belong to: the web has no signed-in user yet. */
export const WEB_NOTE_OWNER = "web";

/** The web chat can't run: the provider has no AI SDK adapter, or the model is unknown. */
export class ChatModelError extends Error {
  override name = "ChatModelError";
}

/**
 * The AI SDK model for the configured provider (LLM_PROVIDER): its default model, the
 * first in its list, or the id in CHAT_MODEL. The Anthropic adapter reads
 * ANTHROPIC_API_KEY itself, as `anthropic()` does. Throws a ChatModelError for an id
 * that isn't in the provider's list, and for `claude-cli`, which has no AI SDK adapter.
 */
export function chatModel(
  options: {
    provider?: LlmProvider;
    model?: string | null;
  } = {},
): LanguageModel {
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
  return createAnthropic()(id);
}

/**
 * The registry's tools in the AI SDK's `tool()` shape: the same description and Zod
 * schema, and an `execute` that runs the tool through `runTool`, as the terminal's tool
 * loop does. A failed call throws its message, so the stream shows it as a tool error
 * and the model reads what went wrong.
 */
export function chatTools(
  tools: readonly Tool[] = getTools(WEB_NOTE_OWNER),
): ToolSet {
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
 * Streams the model's reply to validated UI messages as a UI message stream response:
 * with WorkBot's system prompt and `tools`, for up to MAX_TOOL_ROUNDS steps, the same 8
 * rounds as the terminal's tool loop.
 */
export async function streamChat(options: {
  model: LanguageModel;
  messages: UIMessage[];
  tools: ToolSet;
  headers?: HeadersInit;
}): Promise<Response> {
  const result = streamText({
    model: options.model,
    system: SYSTEM_PROMPT,
    messages: await convertToModelMessages(options.messages, {
      tools: options.tools,
      // A tool call the client stopped before its result arrived is left out; the
      // model API refuses a call with no result.
      ignoreIncompleteToolCalls: true,
    }),
    tools: options.tools,
    stopWhen: isStepCount(MAX_TOOL_ROUNDS),
  });
  return createUIMessageStreamResponse({
    stream: toUIMessageStream({ stream: result.stream, tools: options.tools }),
    headers: options.headers,
  });
}
