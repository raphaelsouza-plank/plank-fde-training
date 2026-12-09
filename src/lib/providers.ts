/**
 * LLM providers behind one small interface: a Provider has a name, the models it offers
 * (the first is the default) and a `stream` method that sends a completion, passes the
 * reply's text to `onText` as it arrives, and resolves with the tokens used.
 *
 * Two kinds of provider: `anthropic()` over Anthropic's Messages API, and
 * `openaiCompatible()` over the Chat Completions format that OpenAI and local servers such
 * as Ollama share (`ollama()` builds one from the models pulled locally).
 *
 * This module reads no environment and imports nothing server-only, so plain Node
 * scripts can use it too (`scripts/try-provider.ts`, `cli/chat.ts`). Never import it
 * into a client component: an API key passed to a factory must stay on the server.
 */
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
