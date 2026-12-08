/**
 * LLM providers behind one small interface: a Provider has a name, the models it offers
 * (the first is the default) and a `stream` method that sends a completion, passes the
 * reply's text to `onText` as it arrives, and resolves with the tokens used.
 *
 * This module reads no environment and imports nothing server-only, so plain Node
 * scripts can use it too (`scripts/try-provider.ts`). Never import it into a client
 * component: an API key passed to a factory must stay on the server.
 */
import Anthropic from "@anthropic-ai/sdk";

/** A model a provider offers, with its published price in US dollars per million tokens. */
export type Model = {
  id: string;
  inputPrice: number;
  outputPrice: number;
};

export type Message = { role: "user" | "assistant"; content: string };

/** What to send: the conversation, and optionally a model, system prompt and output cap. */
export type Completion = {
  /** A model id from the provider's list; the provider's default when left out. */
  model?: string;
  system?: string;
  messages: Message[];
  maxTokens?: number;
};

/**
 * The tokens one completion used. `inputTokens` counts every input token, including
 * those read from or written to the prompt cache.
 */
export type Usage = { inputTokens: number; outputTokens: number };

export type Provider = {
  name: string;
  /** The models this provider offers; the first is the default. */
  models: readonly [Model, ...Model[]];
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
    async stream(completion, onText) {
      const model = completion.model ?? ANTHROPIC_MODELS[0].id;
      if (!ANTHROPIC_MODELS.some((known) => known.id === model)) {
        throw new Error(
          `Unknown Anthropic model "${model}". Expected one of: ${ANTHROPIC_MODELS.map((known) => known.id).join(", ")}.`,
        );
      }
      const stream = client.messages.stream({
        model,
        max_tokens: completion.maxTokens ?? DEFAULT_MAX_TOKENS,
        ...(completion.system ? { system: completion.system } : {}),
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
