/**
 * LLM providers behind one small interface: a Provider has a name, the models it offers
 * (the first is the default) and a `stream` method that sends a completion, passes the
 * reply's text and each tool call to `events` as they happen, and resolves with the
 * tokens used. With tools, `stream` runs the tool loop: the model asks for tools, they
 * run (through `runTool`), their results go back, for up to `MAX_TOOL_ROUNDS` rounds; a
 * model still asking for tools after the last round gets one more request, with tools
 * turned off, so the turn ends with an answer to their results.
 *
 * Three kinds of provider: `claudeCli()` over the Claude CLI on your own subscription
 * (local use only), `anthropic()` over Anthropic's Messages API, and
 * `openaiCompatible()` over the Chat Completions format that OpenAI and local servers such
 * as Ollama share (`ollama()` builds one from the models pulled locally).
 *
 * This module reads no environment and imports nothing server-only, so plain Node
 * scripts can use it too (`scripts/try-provider.ts`, `cli/chat.ts`). Never import it
 * into a client component: an API key passed to a factory must stay on the server.
 */
import {
  type ChildProcessWithoutNullStreams,
  spawn as nodeSpawn,
} from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import Anthropic from "@anthropic-ai/sdk";
import type OpenAI from "openai";

// A type-only import: nothing from tools.ts (or the database it uses) loads with this module.
import type { Tool } from "./tools.ts";

/**
 * A model's published price: US dollars per million input and output tokens, and what a
 * prompt-cache read costs as a fraction of the input price.
 */
export type Price = {
  inputPrice: number;
  outputPrice: number;
  cacheReadRate: number;
};

/**
 * A model a provider offers, with its price. A model without a published price (a local
 * Ollama model) leaves all three out.
 */
export type Model = {
  id: string;
  /** Set for models used through a subscription (the Claude CLI): no per-token price. */
  billing?: "subscription";
} & Partial<Price>;

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export type Message = { role: "user" | "assistant"; content: string };

/** What to send: the conversation, and optionally a model, system prompt and output cap. */
export type Completion = {
  /** A model id from the provider's list; the provider's default when left out. */
  model?: string;
  system?: string;
  messages: Message[];
  maxTokens?: number;
  /** How much the model thinks before answering; the model's default when left out. */
  effort?: Effort;
  /** Sampling temperature; only `openaiCompatible()` providers accept it. */
  temperature?: number;
  /** Tools the model may call; the Claude CLI provider ignores them. */
  tools?: readonly Tool[];
};

/** One tool call: what the model asked for, and what came back. */
export type ToolCall = {
  name: string;
  input: unknown;
  /** The text the model reads as the tool's result, or what went wrong. */
  result: string;
  /** True when the tool was unknown, the input invalid, or the tool threw. */
  isError: boolean;
};

/** What `stream` reports as it happens: text as it arrives, and each finished tool call. */
export type StreamEvents = {
  text(delta: string): void;
  tool?(call: ToolCall): void;
};

/**
 * Tool rounds per turn at most. A model still calling tools after the last one gets one
 * final request with `tool_choice` none, so a turn makes at most this plus 1 requests.
 */
export const MAX_TOOL_ROUNDS = 8;

/**
 * Runs one tool call for any provider: finds the tool, parses the input with its schema,
 * runs it and catches what it throws. It never throws itself: an unknown tool, invalid
 * input and a failure all come back as error results, so the model sees what went wrong.
 */
export async function runTool(
  tools: readonly Tool[],
  name: string,
  input: unknown,
): Promise<ToolCall> {
  const tool = tools.find((known) => known.name === name);
  if (!tool) {
    return {
      name,
      input,
      result: `Unknown tool "${name}". The tools are: ${tools.map((known) => known.name).join(", ") || "none"}.`,
      isError: true,
    };
  }
  const parsed = tool.input.safeParse(input);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) =>
        issue.path.length > 0
          ? `${issue.path.join(".")}: ${issue.message}`
          : issue.message,
      )
      .join("; ");
    return {
      name,
      input,
      result: `Invalid input for ${name}: ${problems}`,
      isError: true,
    };
  }
  try {
    return { name, input, result: await tool.run(parsed.data), isError: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { name, input, result: `${name} failed: ${message}`, isError: true };
  }
}

/** A tool's JSON Schema without the `$schema` key, which tool definitions don't need. */
export function parametersOf(tool: Tool): Record<string, unknown> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { $schema, ...schema } = tool.inputSchema;
  return schema;
}

/**
 * The tokens one completion used. `inputTokens` counts every input token, including
 * those read from or written to the prompt cache.
 */
export type Usage = {
  inputTokens: number;
  outputTokens: number;
  /** Of `inputTokens`, those read from Anthropic's prompt cache, priced at the model's cacheReadRate. */
  cacheReadTokens?: number;
  /** Of `inputTokens`, those written to the prompt cache, priced at CACHE_WRITE_RATE. */
  cacheWriteTokens?: number;
  /** Set when the server reported no usage, so both counts are 0 but tokens were spent. */
  unreported?: true;
};

/** Anthropic prompt caching: a cache write costs a quarter more than input on every model. */
export const CACHE_WRITE_RATE = 1.25;

/**
 * What one call cost in dollars at `price`: fresh input at the input price, cache reads
 * at its `cacheReadRate`, cache writes at CACHE_WRITE_RATE, and output at the output
 * price. Every dollar figure (`costOf`, the agent loop's limit, `/cost`) comes from here.
 */
export function dollarsOf(
  price: Price,
  usage: Pick<
    Usage,
    "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens"
  >,
): number {
  const read = usage.cacheReadTokens ?? 0;
  const written = usage.cacheWriteTokens ?? 0;
  const fresh = Math.max(0, usage.inputTokens - read - written);
  const input = fresh + read * price.cacheReadRate + written * CACHE_WRITE_RATE;
  return (
    (input * price.inputPrice + usage.outputTokens * price.outputPrice) /
    1_000_000
  );
}

/** A call's tokens as the AI SDK reports them, in the shape `dollarsOf` takes. */
export function flatUsage(usage: CallUsage): Usage {
  return {
    inputTokens: usage.inputTokens ?? 0,
    outputTokens: usage.outputTokens ?? 0,
    cacheReadTokens: usage.inputTokenDetails?.cacheReadTokens,
    cacheWriteTokens: usage.inputTokenDetails?.cacheWriteTokens,
  };
}

/** The optional Completion settings a provider may or may not accept. */
export type CompletionOption = "effort" | "temperature";

export type Provider = {
  name: string;
  /** The models this provider offers; the first is the default. */
  models: readonly [Model, ...Model[]];
  /** The optional settings this provider accepts; others must be left out. */
  accepts: readonly CompletionOption[];
  /**
   * Streams the reply's text and each tool call to `events`, in order, and resolves with
   * the tokens used across every round.
   */
  stream(completion: Completion, events: StreamEvents): Promise<Usage>;
};

/** Retries for rate limits (429), server errors (5xx) and dropped connections. */
export const MAX_RETRIES = 3;

/** Output cap when a completion sets none. Streaming keeps long replies clear of timeouts. */
export const DEFAULT_MAX_TOKENS = 64_000;

// Anthropic's published rates on 2026-10-25: a cache read costs a tenth of the input
// price on Haiku 5.5 and a twentieth on Sonnet 5.5 and Opus 5.5.
export const ANTHROPIC_MODELS = [
  {
    id: "claude-haiku-5-5",
    inputPrice: 0.1,
    outputPrice: 0.5,
    cacheReadRate: 0.1,
  },
  {
    id: "claude-sonnet-5-5",
    inputPrice: 2,
    outputPrice: 10,
    cacheReadRate: 0.05,
  },
  {
    id: "claude-opus-5-5",
    inputPrice: 4,
    outputPrice: 20,
    cacheReadRate: 0.05,
  },
] as const satisfies readonly [Model, ...Model[]];

/** `provider`'s model `id`, its first without one; throws for an id it doesn't offer. */
export function findModel(provider: Provider, id: string | undefined): Model {
  if (id === undefined) return provider.models[0];
  const model = provider.models.find((known) => known.id === id);
  if (!model) {
    throw new Error(
      `Unknown ${provider.name} model "${id}". Expected one of: ${provider.models.map((known) => known.id).join(", ")}.`,
    );
  }
  return model;
}

/** A model's price from ANTHROPIC_MODELS, or undefined for a model the list doesn't have. */
export function priceOf(modelId: string): Price | undefined {
  const model = ANTHROPIC_MODELS.find((entry) => entry.id === modelId);
  return (
    model && {
      inputPrice: model.inputPrice,
      outputPrice: model.outputPrice,
      cacheReadRate: model.cacheReadRate,
    }
  );
}

/** A model call's tokens, as the AI SDK reports them (`LanguageModelUsage`). */
export type CallUsage = {
  inputTokens?: number;
  outputTokens?: number;
  inputTokenDetails?: { cacheReadTokens?: number; cacheWriteTokens?: number };
};

/**
 * What a model call cost in dollars, from the price table: cached input at its own rate.
 * A model with no published price costs 0, as in the session's /cost.
 */
export function costOf(modelId: string, usage: CallUsage): number {
  const price = priceOf(modelId);
  return price ? dollarsOf(price, flatUsage(usage)) : 0;
}

/** Throws when `model` is not one of the provider's models. */
function checkModel(
  provider: string,
  models: readonly Model[],
  model: string,
): void {
  if (!models.some((known) => known.id === model)) {
    throw new Error(
      `Unknown ${provider} model "${model}". Expected one of: ${models.map((known) => known.id).join(", ")}.`,
    );
  }
}

export type AnthropicOptions = {
  /** Defaults to the SDK's own lookup (ANTHROPIC_API_KEY, then a saved login). */
  apiKey?: string;
  /** Replaces the global fetch; tests pass a fake that never touches the network. */
  fetch?: typeof fetch;
};

/** A Provider over Anthropic's Messages API, with Claude Haiku 5.5 as the default model. */
export function anthropic(options: AnthropicOptions = {}): Provider {
  const client = new Anthropic({
    apiKey: options.apiKey,
    fetch: options.fetch,
    maxRetries: MAX_RETRIES,
  });

  return {
    name: "anthropic",
    models: ANTHROPIC_MODELS,
    accepts: ["effort"],
    async stream(completion, events) {
      const model = completion.model ?? ANTHROPIC_MODELS[0].id;
      checkModel("Anthropic", ANTHROPIC_MODELS, model);
      if (completion.temperature !== undefined) {
        // Current Claude models reject any temperature but the default with a 400.
        throw new Error(
          "Claude models don't accept a temperature; leave it out for anthropic.",
        );
      }
      const tools = completion.tools ?? [];
      const messages: Anthropic.MessageParam[] = [...completion.messages];
      const total: Usage = { inputTokens: 0, outputTokens: 0 };
      for (let round = 1; round <= MAX_TOOL_ROUNDS + 1; round += 1) {
        // The final request keeps the tools (Anthropic rejects tool blocks in the history
        // without them) but forbids calling one, so the model answers the last results.
        const final = round > MAX_TOOL_ROUNDS;
        const stream = client.messages.stream({
          model,
          max_tokens: completion.maxTokens ?? DEFAULT_MAX_TOKENS,
          ...(completion.system ? { system: completion.system } : {}),
          ...(completion.effort
            ? { output_config: { effort: completion.effort } }
            : {}),
          ...(tools.length > 0
            ? {
                tools: tools.map((tool) => ({
                  name: tool.name,
                  description: tool.description,
                  input_schema: parametersOf(
                    tool,
                  ) as Anthropic.Tool.InputSchema,
                })),
                ...(final ? { tool_choice: { type: "none" as const } } : {}),
              }
            : {}),
          messages,
        });
        stream.on("text", (delta) => events.text(delta));
        // The SDK updates the message's usage from each event, ending with message_delta.
        const message = await stream.finalMessage();
        const { usage } = message;
        total.inputTokens +=
          usage.input_tokens +
          (usage.cache_read_input_tokens ?? 0) +
          (usage.cache_creation_input_tokens ?? 0);
        total.outputTokens += usage.output_tokens;

        // Any other stop reason ends the turn, max_tokens included: a reply cut off in
        // the middle of a tool call has incomplete input, so nothing runs.
        // The final request never runs a tool, even if the model asks for one anyway.
        if (message.stop_reason !== "tool_use" || final) break;
        const uses = message.content.filter(
          (block): block is Anthropic.ToolUseBlock => block.type === "tool_use",
        );
        // The round's tools run at once; each call is reported as it finishes, and the
        // results go back in the order the model asked for them.
        const calls = await Promise.all(
          uses.map((block) =>
            runTool(tools, block.name, block.input).then((call) => {
              events.tool?.(call);
              return call;
            }),
          ),
        );
        const results: Anthropic.ToolResultBlockParam[] = calls.map(
          (call, index) => ({
            type: "tool_result",
            tool_use_id: uses[index]!.id,
            content: call.result,
            ...(call.isError ? { is_error: true } : {}),
          }),
        );
        // The whole reply goes back unchanged (thinking blocks included), then the results.
        messages.push({ role: "assistant", content: message.content });
        messages.push({ role: "user", content: results });
      }
      return total;
    },
  };
}

export type OpenAICompatibleOptions = {
  /** The provider's name, as `/model <name>` and `--provider` take it. */
  name: string;
  /** The server's base URL, e.g. `http://localhost:11434/v1` for Ollama. */
  baseURL: string;
  /** Local servers need none; the SDK requires a value, so a placeholder is sent. */
  apiKey?: string;
  models: readonly [Model, ...Model[]];
  /** The optional settings the server accepts; both by default. */
  accepts?: readonly CompletionOption[];
  /** Replaces the global fetch; tests pass a fake that never touches the network. */
  fetch?: typeof fetch;
};

/**
 * Loads the OpenAI SDK only when an OpenAI-format provider is used, so a chat on Anthropic
 * never pays for parsing it.
 */
async function loadOpenAI(): Promise<typeof OpenAI> {
  return (await import("openai")).default;
}

/** A Provider over the Chat Completions format, which OpenAI and Ollama both serve. */
export function openaiCompatible(options: OpenAICompatibleOptions): Provider {
  let client: OpenAI | undefined;

  return {
    name: options.name,
    models: options.models,
    accepts: options.accepts ?? ["effort", "temperature"],
    async stream(completion, events) {
      const model = completion.model ?? options.models[0].id;
      checkModel(options.name, options.models, model);
      const SDK = await loadOpenAI();
      client ??= new SDK({
        apiKey: options.apiKey ?? "none",
        baseURL: options.baseURL,
        fetch: options.fetch,
        maxRetries: MAX_RETRIES,
      });
      const tools = completion.tools ?? [];
      const messages: OpenAI.ChatCompletionMessageParam[] = [
        ...(completion.system
          ? [{ role: "system" as const, content: completion.system }]
          : []),
        ...completion.messages,
      ];
      const total: Usage = { inputTokens: 0, outputTokens: 0 };
      for (let round = 1; round <= MAX_TOOL_ROUNDS + 1; round += 1) {
        // The final request forbids tools, as Anthropic's does; a server that ignores
        // tool_choice (some local ones) still has its calls dropped below.
        const final = round > MAX_TOOL_ROUNDS;
        const stream = await client.chat.completions.create({
          model,
          stream: true,
          stream_options: { include_usage: true },
          // Ollama reads max_tokens; OpenAI's reasoning models want max_completion_tokens.
          max_tokens: completion.maxTokens ?? DEFAULT_MAX_TOKENS,
          ...(completion.effort ? { reasoning_effort: completion.effort } : {}),
          ...(completion.temperature !== undefined
            ? { temperature: completion.temperature }
            : {}),
          ...(tools.length > 0
            ? {
                tools: tools.map((tool) => ({
                  type: "function" as const,
                  function: {
                    name: tool.name,
                    description: tool.description,
                    parameters: parametersOf(tool),
                  },
                })),
                ...(final ? { tool_choice: "none" as const } : {}),
              }
            : {}),
          messages,
        });
        let text = "";
        let finishReason: string | null = null;
        let reported = false;
        // Tool calls arrive in pieces, keyed by index: the id and name first, then the
        // arguments as JSON text spread over many chunks.
        const calls: { id: string; name: string; arguments: string }[] = [];
        for await (const chunk of stream) {
          const choice = chunk.choices[0];
          const delta = choice?.delta;
          if (delta?.content) {
            text += delta.content;
            events.text(delta.content);
          }
          for (const piece of delta?.tool_calls ?? []) {
            const call = (calls[piece.index] ??= {
              id: "",
              name: "",
              arguments: "",
            });
            if (piece.id) call.id = piece.id;
            if (piece.function?.name) call.name += piece.function.name;
            if (piece.function?.arguments)
              call.arguments += piece.function.arguments;
          }
          if (choice?.finish_reason) finishReason = choice.finish_reason;
          // With include_usage, the last chunk carries the usage and no choices.
          if (chunk.usage) {
            reported = true;
            total.inputTokens += chunk.usage.prompt_tokens;
            total.outputTokens += chunk.usage.completion_tokens;
          }
        }
        if (!reported) total.unreported = true;

        // Any other finish reason ends the turn, "length" included: a reply cut off in
        // the middle of a tool call has incomplete arguments, so nothing runs.
        if (finishReason !== "tool_calls" || calls.length === 0 || final) break;
        messages.push({
          role: "assistant",
          content: text || null,
          tool_calls: calls.map((call) => ({
            id: call.id,
            type: "function" as const,
            function: { name: call.name, arguments: call.arguments },
          })),
        });
        // The round's tools run at once; each call is reported as it finishes, and the
        // results go back in the order the model asked for them.
        const results = await Promise.all(
          calls.map(async (call) => {
            let input: unknown;
            try {
              input = call.arguments ? JSON.parse(call.arguments) : {};
            } catch {
              input = undefined;
            }
            const toolCall: ToolCall =
              input === undefined
                ? {
                    name: call.name,
                    input: call.arguments,
                    result: `Invalid input for ${call.name}: the arguments are not valid JSON.`,
                    isError: true,
                  }
                : await runTool(tools, call.name, input);
            events.tool?.(toolCall);
            return toolCall;
          }),
        );
        results.forEach((toolCall, index) =>
          messages.push({
            role: "tool",
            tool_call_id: calls[index]!.id,
            content: toolCall.result,
          }),
        );
      }
      return total;
    },
  };
}

export const OLLAMA_BASE_URL = "http://localhost:11434/v1";

/**
 * A Provider over a local Ollama server, offering the models pulled into it. Local models
 * have no published price. Throws when the server is not running or has no models.
 */
export async function ollama(
  options: { baseURL?: string; fetch?: typeof fetch } = {},
): Promise<Provider> {
  const baseURL = options.baseURL ?? OLLAMA_BASE_URL;
  const SDK = await loadOpenAI();
  const client = new SDK({
    apiKey: "none",
    baseURL,
    fetch: options.fetch,
    maxRetries: 0,
  });
  const ids: string[] = [];
  try {
    for await (const model of client.models.list()) ids.push(model.id);
  } catch (error) {
    if (error instanceof SDK.APIConnectionError) {
      throw new Error(
        `Ollama is not running at ${baseURL}. Start it with \`ollama serve\`.`,
      );
    }
    throw error;
  }
  const [first, ...rest] = ids.sort();
  if (!first) {
    throw new Error(
      "Ollama has no models. Pull one with `ollama pull <model>`.",
    );
  }
  return openaiCompatible({
    name: "ollama",
    baseURL,
    models: [{ id: first }, ...rest.map((id) => ({ id }))],
    // Ollama rejects reasoning_effort for every model that doesn't think, and it can't
    // say which do through this API, so effort is never sent to it.
    accepts: ["temperature"],
    fetch: options.fetch,
  });
}

/**
 * Models of the Claude CLI, named by its aliases. They run on the developer's own Claude
 * subscription, so they have no per-token price.
 */
export const CLAUDE_CLI_MODELS = [
  { id: "haiku", billing: "subscription" },
  { id: "sonnet", billing: "subscription" },
  { id: "opus", billing: "subscription" },
] as const satisfies readonly [Model, ...Model[]];

/** The part of `child_process.spawn` the CLI provider uses; tests pass a fake. */
export type Spawn = (
  command: string,
  args: string[],
  options: { cwd: string; stdio: ["pipe", "pipe", "pipe"] },
) => ChildProcessWithoutNullStreams;

/**
 * `claude -p` takes one prompt, and its stream-json input has no documented way to
 * replay assistant turns, so a conversation goes in as a plain transcript.
 */
export function transcript(messages: Message[]): string {
  if (messages.length === 1) return messages[0]!.content;
  return [
    "The conversation so far, oldest first:",
    ...messages.map(
      (message) =>
        `${message.role === "user" ? "User" : "Assistant"}: ${message.content}`,
    ),
    "Reply as the assistant to the user's last message.",
  ].join("\n\n");
}

/** One line of the CLI's stream-json output; only the fields this provider reads. */
type CliEvent = {
  type?: string;
  event?: { delta?: { type?: string; text?: string } };
  is_error?: boolean;
  subtype?: string;
  result?: string | null;
  errors?: unknown[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };
};

export type ClaudeCliOptions = {
  /** The command to run; `claude` on the PATH by default. */
  command?: string;
  spawn?: Spawn;
  /** Where the CLI runs; by default a fresh private folder per run, removed afterwards. */
  cwd?: string;
};

/**
 * A Provider over the Claude CLI (`claude -p`), on the developer's own subscription: for
 * local use only (`pnpm chat --provider claude`, or LLM_PROVIDER=claude-cli under
 * `pnpm dev`), never for a deployed server. The CLI runs with no tools and no MCP servers,
 * so the model can only answer, and keeps no session; it ignores `completion.tools`. It
 * has no output-token limit, so
 * `maxTokens` is ignored, and it accepts neither effort nor temperature.
 */
export function claudeCli(options: ClaudeCliOptions = {}): Provider {
  const command = options.command ?? "claude";
  const spawnCli: Spawn = options.spawn ?? (nodeSpawn as unknown as Spawn);

  return {
    name: "claude",
    models: CLAUDE_CLI_MODELS,
    accepts: [],
    async stream(completion, events) {
      const model = completion.model ?? CLAUDE_CLI_MODELS[0].id;
      checkModel("claude", CLAUDE_CLI_MODELS, model);
      if (
        completion.effort !== undefined ||
        completion.temperature !== undefined
      ) {
        throw new Error(
          "The Claude CLI accepts neither effort nor temperature.",
        );
      }
      const system = [
        completion.system || "You are a helpful assistant.",
        completion.messages.length > 1
          ? "The user's message holds the conversation so far as a transcript; answer only as the assistant, to the last user message."
          : "",
      ]
        .filter(Boolean)
        .join("\n\n");
      const args = [
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--model",
        model,
        "--system-prompt",
        system,
        "--tools",
        "",
        "--strict-mcp-config",
        "--no-session-persistence",
      ];
      // A fresh private folder per run (mkdtemp makes it readable only by you), so no
      // CLAUDE.md or hooks that someone else left in a shared folder can load.
      const ownDir = options.cwd
        ? null
        : await mkdtemp(join(tmpdir(), "workbot-claude-"));
      try {
        return await runClaude({
          spawnCli,
          command,
          args,
          cwd: options.cwd ?? ownDir!,
          input: transcript(completion.messages),
          onText: (text) => events.text(text),
        });
      } finally {
        if (ownDir) await rm(ownDir, { recursive: true, force: true });
      }
    },
  };
}

/** Runs the CLI once in `cwd`, writes `input` to its stdin, and reads its stream-json output. */
async function runClaude(run: {
  spawnCli: Spawn;
  command: string;
  args: string[];
  cwd: string;
  input: string;
  onText: (text: string) => void;
}): Promise<Usage> {
  const { spawnCli, command, args, cwd, input, onText } = run;
  const child = spawnCli(command, args, {
    cwd,
    stdio: ["pipe", "pipe", "pipe"],
  });

  const exited = new Promise<number | null>((resolve, reject) => {
    child.on("error", (error: NodeJS.ErrnoException) =>
      reject(
        error.code === "ENOENT"
          ? new Error(
              `The ${command} command was not found. Install Claude Code and sign in by running \`claude\`.`,
            )
          : error,
      ),
    );
    child.on("close", (code) => resolve(code));
  });
  // Read errors are reported through `exited`; this keeps them from going unhandled.
  exited.catch(() => {});

  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    if (stderr.length < 4_000) stderr += chunk.toString();
  });
  child.stdin.on("error", () => {}); // a CLI that exits early closes stdin
  child.stdin.end(input);

  let result: CliEvent | undefined;
  let streamed = false;
  for await (const line of createInterface({ input: child.stdout })) {
    let event: CliEvent;
    try {
      event = JSON.parse(line) as CliEvent;
    } catch {
      continue; // not a JSON event line
    }
    const delta = event.event?.delta;
    if (
      event.type === "stream_event" &&
      delta?.type === "text_delta" &&
      delta.text
    ) {
      streamed = true;
      onText(delta.text);
    } else if (event.type === "result") {
      result = event;
    }
  }
  const code = await exited;

  if (result?.is_error) {
    const detail =
      result.result ||
      result.errors?.map(String).join("; ") ||
      result.subtype ||
      "unknown error";
    throw new Error(`The Claude CLI failed: ${detail}`);
  }
  if (code !== 0) {
    const last = stderr.trim().split("\n").pop() || "no error output";
    throw new Error(`The Claude CLI exited with code ${code}: ${last}`);
  }
  if (!result) throw new Error("The Claude CLI ended without a result.");
  // Without partial messages (an older CLI), the whole reply is in the result.
  if (!streamed && result.result) onText(result.result);
  const usage = result.usage ?? {};
  return {
    inputTokens:
      (usage.input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0),
    outputTokens: usage.output_tokens ?? 0,
    ...(result.usage ? {} : { unreported: true as const }),
  };
}
