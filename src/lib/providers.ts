/**
 * LLM providers behind one small interface: a Provider has a name, the models it offers
 * (the first is the default) and a `stream` method that sends a completion, passes the
 * reply's text to `onText` as it arrives, and resolves with the tokens used.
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

/**
 * A model a provider offers, with its published price in US dollars per million tokens.
 * A model without a published price (a local Ollama model) leaves both prices out.
 */
export type Model = {
  id: string;
  inputPrice?: number;
  outputPrice?: number;
  /** Set for models used through a subscription (the Claude CLI): no per-token price. */
  billing?: "subscription";
};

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
};

/**
 * The tokens one completion used. `inputTokens` counts every input token, including
 * those read from or written to the prompt cache.
 */
export type Usage = {
  inputTokens: number;
  outputTokens: number;
  /** Set when the server reported no usage, so both counts are 0 but tokens were spent. */
  unreported?: true;
};

/** The optional Completion settings a provider may or may not accept. */
export type CompletionOption = "effort" | "temperature";

export type Provider = {
  name: string;
  /** The models this provider offers; the first is the default. */
  models: readonly [Model, ...Model[]];
  /** The optional settings this provider accepts; others must be left out. */
  accepts: readonly CompletionOption[];
  /** Streams the reply's text to `onText`, in order, and resolves with the tokens used. */
  stream(
    completion: Completion,
    onText: (text: string) => void,
  ): Promise<Usage>;
};

/** Retries for rate limits (429), server errors (5xx) and dropped connections. */
export const MAX_RETRIES = 3;

/** Output cap when a completion sets none. Streaming keeps long replies clear of timeouts. */
export const DEFAULT_MAX_TOKENS = 64_000;

export const ANTHROPIC_MODELS = [
  { id: "claude-haiku-5-5", inputPrice: 0.1, outputPrice: 0.5 },
  { id: "claude-sonnet-5-5", inputPrice: 2, outputPrice: 10 },
  { id: "claude-opus-5-5", inputPrice: 4, outputPrice: 20 },
] as const satisfies readonly [Model, ...Model[]];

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
    async stream(completion, onText) {
      const model = completion.model ?? ANTHROPIC_MODELS[0].id;
      checkModel("Anthropic", ANTHROPIC_MODELS, model);
      if (completion.temperature !== undefined) {
        // Current Claude models reject any temperature but the default with a 400.
        throw new Error(
          "Claude models don't accept a temperature; leave it out for anthropic.",
        );
      }
      const stream = client.messages.stream({
        model,
        max_tokens: completion.maxTokens ?? DEFAULT_MAX_TOKENS,
        ...(completion.system ? { system: completion.system } : {}),
        ...(completion.effort
          ? { output_config: { effort: completion.effort } }
          : {}),
        messages: completion.messages,
      });
      stream.on("text", (delta) => onText(delta));
      // The SDK updates the message's usage from each event, ending with message_delta.
      const { usage } = await stream.finalMessage();
      return {
        inputTokens:
          usage.input_tokens +
          (usage.cache_read_input_tokens ?? 0) +
          (usage.cache_creation_input_tokens ?? 0),
        outputTokens: usage.output_tokens,
      };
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
    async stream(completion, onText) {
      const model = completion.model ?? options.models[0].id;
      checkModel(options.name, options.models, model);
      const SDK = await loadOpenAI();
      client ??= new SDK({
        apiKey: options.apiKey ?? "none",
        baseURL: options.baseURL,
        fetch: options.fetch,
        maxRetries: MAX_RETRIES,
      });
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
        messages: [
          ...(completion.system
            ? [{ role: "system" as const, content: completion.system }]
            : []),
          ...completion.messages,
        ],
      });
      let usage: Usage = { inputTokens: 0, outputTokens: 0, unreported: true };
      for await (const chunk of stream) {
        const text = chunk.choices[0]?.delta?.content;
        if (text) onText(text);
        // With include_usage, the last chunk carries the usage and no choices.
        if (chunk.usage) {
          usage = {
            inputTokens: chunk.usage.prompt_tokens,
            outputTokens: chunk.usage.completion_tokens,
          };
        }
      }
      return usage;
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
 * so the model can only answer, and keeps no session. It has no output-token limit, so
 * `maxTokens` is ignored, and it accepts neither effort nor temperature.
 */
export function claudeCli(options: ClaudeCliOptions = {}): Provider {
  const command = options.command ?? "claude";
  const spawnCli: Spawn = options.spawn ?? (nodeSpawn as unknown as Spawn);

  return {
    name: "claude",
    models: CLAUDE_CLI_MODELS,
    accepts: [],
    async stream(completion, onText) {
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
          onText,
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
