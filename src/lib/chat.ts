import "server-only";

import {
  convertToModelMessages,
  createIdGenerator,
  generateText,
  safeValidateUIMessages,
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

import { MODEL_UNAVAILABLE } from "./chat-errors.ts";
import { summaryNote } from "./context.ts";
import { MAX_TOOL_ROUNDS, runTool } from "./providers.ts";
import { type Caller, toolsFor, type Tool } from "./tools.ts";

/**
 * The web chat's model and tools, through the AI SDK. The model ids come from the same
 * provider lists as `pnpm chat` (`src/lib/providers.ts`), and the tools are the same
 * registry (`src/lib/tools.ts`), so the terminal and the web agree on both.
 */

/**
 * The web chat's tools: what `caller` reaches (`toolsFor`), without the ticket writes,
 * which need the terminal's confirmation. Someone who isn't signed in gets the knowledge
 * tools over the faq and policies sections, the calculator and read_url.
 */
export function webTools(caller: Caller | null = null): Tool[] {
  return toolsFor(caller);
}

/** Output tokens per step at most, so one request can't run up a large bill. */
export const CHAT_MAX_OUTPUT_TOKENS = 4_000;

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
 * UI messages checked before they reach the model, from a browser or from the store:
 * valid for `tools` (`safeValidateUIMessages`, which knows each part's shape), and
 * naming no tool the caller lacks (`unknownTools`). Answers the messages, or what's
 * wrong: `invalid` with the SDK's reason, which may quote the input, so it is for the
 * log; or `unknown` with the tool names.
 */
export async function checkMessages(
  messages: unknown[],
  tools: ToolSet,
): Promise<
  { messages: UIMessage[] } | { invalid: string } | { unknown: string[] }
> {
  const valid = await safeValidateUIMessages({ messages, tools });
  if (!valid.success) return { invalid: valid.error.message };
  const unknown = unknownTools(valid.data, tools);
  return unknown.length > 0 ? { unknown } : { messages: valid.data };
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
 * A message without its reasoning parts. Anthropic signs a reply's thinking against
 * everything before it, and a history coming back from the browser can differ from what
 * the model saw: tool outputs cut short in a saved conversation, or a system prompt that
 * changed since (an expired memory note or prompt pin, a summary). Earlier turns don't
 * need their thinking, so the history is always sent without it; the reply's own
 * thinking still goes back unchanged between the steps of its tool loop.
 */
function withoutReasoning(message: UIMessage): UIMessage {
  return {
    ...message,
    parts: message.parts.filter((part) => part.type !== "reasoning"),
  };
}

const replyId = createIdGenerator({ prefix: "msg", size: 16 });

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
  const history = options.messages.map(withoutReasoning);
  const result = streamText({
    model: options.model,
    system: systemMessages(options.system, options.memoryNote, options.summary),
    messages: await convertToModelMessages(history, {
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
      // The reply's id is made here and sent to the browser, so the server's copy of the
      // conversation and the browser's name the reply alike, and a merge keeps it once.
      generateMessageId: replyId,
      // The browser hears one sentence, not the provider's error: that one stays in the
      // trace row and the server log.
      onError: (error) => {
        console.error(`/api/chat: no model could answer: ${error}`);
        return MODEL_UNAVAILABLE;
      },
      onEnd: ({ responseMessage, isAborted }) =>
        options.onEnd?.(responseMessage, isAborted),
    }),
    headers: options.headers,
  });
}

/**
 * The model's reply to validated UI messages, waited for whole rather than streamed: for
 * a channel that sends an answer in one piece (SMS, WhatsApp, iMessage, Slack). The same
 * system messages, tools, steps and output limit as `streamChat`.
 */
export async function answerChat(options: {
  model: LanguageModel;
  messages: UIMessage[];
  tools: ToolSet;
  system: string;
  memoryNote?: string;
  summary?: string | null;
  signal?: AbortSignal;
}): Promise<Answered> {
  const result = await generateText({
    model: options.model,
    system: systemMessages(options.system, options.memoryNote, options.summary),
    messages: await convertToModelMessages(
      options.messages.map(withoutReasoning),
      { tools: options.tools, ignoreIncompleteToolCalls: true },
    ),
    tools: options.tools,
    stopWhen: isStepCount(MAX_TOOL_ROUNDS),
    maxOutputTokens: CHAT_MAX_OUTPUT_TOKENS,
    abortSignal: options.signal,
  });
  const tools = result.steps.flatMap((step) =>
    step.toolCalls.map((call) => call.toolName),
  );
  return { text: result.text, tools: [...new Set(tools)] };
}

/** A whole reply: its text and the tools it used, each once, in the order first used. */
export type Answered = { text: string; tools: string[] };
