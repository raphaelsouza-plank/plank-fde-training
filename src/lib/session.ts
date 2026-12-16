/**
 * A chat session: one conversation with a provider and model, which can change mid-way.
 * It keeps the message history, so each turn sends the whole conversation, and one record
 * per turn of the model that answered and the tokens it used, so the cost of every turn is
 * priced by its own model.
 *
 * Like `providers.ts`, it reads no environment, so plain Node scripts can use it
 * (`cli/chat.ts`).
 */
import type {
  CompletionOption,
  Effort,
  Message,
  Model,
  Provider,
  StreamEvents,
  Usage,
} from "./providers.ts";
import { dollarsOf } from "./providers.ts";
import { recordTrace } from "./tracing.ts";
import type { Tool } from "./tools.ts";

/** One answered turn: who answered it, at what price, and the tokens it used. */
export type Turn = {
  provider: string;
  model: Model;
  usage: Usage;
};

/** Options sent with every turn; each is the provider's default when left out. */
export type SessionOptions = {
  maxTokens?: number;
  effort?: Effort;
  temperature?: number;
};

/** The tokens and dollars of every turn one model answered. */
export type ModelCost = {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** Null when the model has no published price. */
  dollars: number | null;
  /** Turns whose server reported no usage, so their tokens are missing from the counts. */
  unreportedTurns: number;
  /** True for a model used through a subscription, which has no per-token price. */
  subscription?: true;
};

export type Cost = {
  models: ModelCost[];
  inputTokens: number;
  outputTokens: number;
  /** The dollars of the priced models only. */
  dollars: number;
  /** `provider/model` of every model without a published price. */
  unpriced: string[];
  /** `provider/model` of every model used through a subscription. */
  subscription: string[];
};

/** What one call cost on `model`; null for a model without a per-token price. */
function dollarsOn(model: Model, usage: Usage): number | null {
  const { inputPrice, outputPrice, cacheReadRate } = model;
  return inputPrice === undefined ||
    outputPrice === undefined ||
    cacheReadRate === undefined
    ? null
    : dollarsOf({ inputPrice, outputPrice, cacheReadRate }, usage);
}

export class Session {
  provider: Provider;
  model: Model;
  system: string;
  options: SessionOptions;
  /** Tools the model may call on every turn. */
  tools: readonly Tool[];
  /** The conversation so far: user and assistant messages, in order. */
  messages: Message[] = [];
  turns: Turn[] = [];

  constructor(init: {
    provider: Provider;
    /** A model id from the provider's list; its first model when left out. */
    model?: string;
    system?: string;
    options?: SessionOptions;
    tools?: readonly Tool[];
  }) {
    this.tools = init.tools ?? [];
    this.provider = init.provider;
    this.model = findModel(init.provider, init.model);
    this.system = init.system ?? "";
    this.options = init.options ?? {};
    const refused = unaccepted(this.provider, this.options);
    if (refused.length > 0) {
      throw new Error(
        `${this.provider.name} doesn't accept ${refused.join(" or ")}.`,
      );
    }
  }

  /**
   * Sends `text` with the whole conversation and the session's tools, streams the reply
   * and each tool call to `events` (or just the text, to a function), and keeps both
   * messages: the user's, and the reply's text from every round of the tool loop. A turn that fails throws and leaves the history and turns unchanged.
   * An empty reply also throws and stays out of the history, since Anthropic rejects an
   * empty assistant message, but its turn is kept: its tokens were still spent.
   */
  async send(
    text: string,
    events: StreamEvents | ((text: string) => void),
  ): Promise<Usage> {
    const { text: onText, tool: onTool } =
      typeof events === "function" ? { text: events, tool: undefined } : events;
    const messages: Message[] = [
      ...this.messages,
      { role: "user", content: text },
    ];
    let reply = "";
    const began = performance.now();
    const usage = await this.provider.stream(
      {
        model: this.model.id,
        system: this.system,
        messages,
        ...this.options,
        ...(this.tools.length > 0 ? { tools: this.tools } : {}),
      },
      {
        text: (delta) => {
          reply += delta;
          onText(delta);
        },
        tool: (call) => onTool?.(call),
      },
    );
    this.record(this.model, usage, Math.round(performance.now() - began));
    if (!reply.trim()) {
      throw new Error(
        "The model sent an empty reply; it was left out of the conversation.",
      );
    }
    this.messages = [...messages, { role: "assistant", content: reply }];
    return usage;
  }

  /**
   * Switches to `provider` and one of its models (its first when left out). Drops the
   * options the new provider doesn't accept, and returns their names.
   */
  use(provider: Provider, model?: string): CompletionOption[] {
    this.model = findModel(provider, model);
    this.provider = provider;
    const dropped = unaccepted(provider, this.options);
    for (const option of dropped) delete this.options[option];
    return dropped;
  }

  /**
   * Records a model call, priced by its own model, so `cost()` counts it, and stores it
   * in the traces table under the tenant `terminal` (`ms` is null when untimed). `send`
   * records its own turns; other callers record calls made outside it, such as a step
   * of the research chain. The history is left as it is.
   */
  record(model: Model, usage: Usage, ms: number | null = null): void {
    this.turns.push({ provider: this.provider.name, model, usage });
    void recordTrace({
      tenant: "terminal",
      name: "pnpm chat",
      prompt: "terminal",
      model: model.id,
      input: usage.inputTokens,
      output: usage.outputTokens,
      cached: usage.cacheReadTokens ?? 0,
      // A model without a per-token price (local, or on a subscription) costs 0, as in /cost.
      dollars: dollarsOn(model, usage) ?? 0,
      ms,
      ok: true,
      error: null,
    });
  }

  /** Tokens and dollars per model, each turn priced by the model that answered it. */
  cost(): Cost {
    const byModel = new Map<string, ModelCost>();
    for (const turn of this.turns) {
      const key = `${turn.provider}/${turn.model.id}`;
      const entry = byModel.get(key) ?? {
        provider: turn.provider,
        model: turn.model.id,
        inputTokens: 0,
        outputTokens: 0,
        dollars: null,
        unreportedTurns: 0,
      };
      if (turn.usage.unreported) entry.unreportedTurns += 1;
      if (turn.model.billing === "subscription") entry.subscription = true;
      entry.inputTokens += turn.usage.inputTokens;
      entry.outputTokens += turn.usage.outputTokens;
      const dollars = dollarsOn(turn.model, turn.usage);
      if (dollars !== null) entry.dollars = (entry.dollars ?? 0) + dollars;
      byModel.set(key, entry);
    }
    const models = [...byModel.values()];
    return {
      models,
      inputTokens: sum(models.map((entry) => entry.inputTokens)),
      outputTokens: sum(models.map((entry) => entry.outputTokens)),
      dollars: sum(models.map((entry) => entry.dollars ?? 0)),
      unpriced: models
        .filter((entry) => entry.dollars === null && !entry.subscription)
        .map((entry) => `${entry.provider}/${entry.model}`),
      subscription: models
        .filter((entry) => entry.subscription)
        .map((entry) => `${entry.provider}/${entry.model}`),
    };
  }
}

/** The cost as lines a person can read, naming any model without a published price. */
export function formatCost(cost: Cost): string {
  if (cost.models.length === 0) return "No turns yet.";
  const lines = cost.models.map(
    (entry) =>
      `${entry.provider}/${entry.model}: ${entry.inputTokens} input, ${entry.outputTokens} output tokens, ${
        entry.subscription
          ? "subscription usage"
          : entry.dollars === null
            ? "no published price"
            : dollars(entry.dollars)
      }`,
  );
  lines.push(
    `Total: ${cost.inputTokens} input, ${cost.outputTokens} output tokens, ${dollars(cost.dollars)}`,
  );
  for (const entry of cost.models) {
    if (entry.unreportedTurns > 0) {
      lines.push(
        `${entry.provider}/${entry.model} reported no usage for ${entry.unreportedTurns} turn(s), so its tokens are under-counted.`,
      );
    }
  }
  if (cost.subscription.length > 0) {
    lines.push(
      `On your subscription, so not in the total: ${cost.subscription.join(", ")}`,
    );
  }
  if (cost.unpriced.length > 0) {
    lines.push(`Unpriced, so not in the total: ${cost.unpriced.join(", ")}`);
  }
  return lines.join("\n");
}

function findModel(provider: Provider, id: string | undefined): Model {
  if (id === undefined) return provider.models[0];
  const model = provider.models.find((known) => known.id === id);
  if (!model) {
    throw new Error(
      `Unknown ${provider.name} model "${id}". Expected one of: ${provider.models.map((known) => known.id).join(", ")}.`,
    );
  }
  return model;
}

/** The options set in `options` that `provider` doesn't accept. */
function unaccepted(
  provider: Provider,
  options: SessionOptions,
): CompletionOption[] {
  return (["effort", "temperature"] as const).filter(
    (option) =>
      options[option] !== undefined && !provider.accepts.includes(option),
  );
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/** Dollars to six decimal places: one Haiku turn can cost a few millionths. */
function dollars(value: number): string {
  return `$${value.toFixed(6)}`;
}
