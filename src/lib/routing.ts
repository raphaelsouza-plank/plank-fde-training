import "server-only";

import { createAnthropic } from "@ai-sdk/anthropic";
import {
  APICallError,
  wrapLanguageModel,
  type LanguageModelMiddleware,
} from "ai";

import { config } from "./config.ts";
import { ANTHROPIC_MODELS } from "./providers.ts";
import { traced } from "./tracing.ts";

/**
 * Which model each task runs on. Every model call in the app and the CLIs names its
 * task, and `modelFor(task)` returns the first model of that task's routes. A route is
 * a provider and a size, `anthropic/small`, and the compiler checks every route in the
 * table. ROUTES (`task=provider/size` pairs) puts another route first for a task; the
 * pairs are checked when the first model is asked for, so a typo fails that request
 * (a 503, with the reason in the server log) instead of routing to a default.
 *
 * Not routed: the explainer on the Claude Agent SDK, which runs on the Claude Code
 * sign-in, and the framework comparison, which compares one model on purpose.
 */

/** What a model is asked to do; each call site names one. */
export const TASKS = [
  "chat",
  "generate",
  "research",
  "investigate",
  "summarize",
  "extract",
  "triage",
  "read",
  "judge",
] as const;
export type Task = (typeof TASKS)[number];

/** The providers with an AI SDK adapter here. */
export const PROVIDER_NAMES = ["anthropic"] as const;
export type ProviderName = (typeof PROVIDER_NAMES)[number];

export const SIZES = ["small", "large"] as const;
export type Size = (typeof SIZES)[number];

/** A provider's model of one size: `anthropic/small`. */
export type Route = `${ProviderName}/${Size}`;

/** Every route, built from the 2 lists, for the ROUTES check. */
export const allRoutes: readonly Route[] = PROVIDER_NAMES.flatMap((provider) =>
  SIZES.map((size): Route => `${provider}/${size}`),
);

/** The model id behind each route: one of the provider's priced models. */
const MODEL_IDS = {
  "anthropic/small": "claude-haiku-5-5",
  "anthropic/large": "claude-sonnet-5-5",
} as const satisfies Record<Route, (typeof ANTHROPIC_MODELS)[number]["id"]>;

/** A task's routes, in order: the first answers; the rest are its chain behind it. */
type Chain = readonly [Route, ...Route[]];

/** Each task's routes: the large model first only where it builds or researches. */
export const ROUTE_TABLE = {
  chat: ["anthropic/small", "anthropic/large"],
  generate: ["anthropic/large", "anthropic/small"],
  research: ["anthropic/large", "anthropic/small"],
  investigate: ["anthropic/small", "anthropic/large"],
  summarize: ["anthropic/small", "anthropic/large"],
  extract: ["anthropic/small", "anthropic/large"],
  triage: ["anthropic/small", "anthropic/large"],
  read: ["anthropic/small", "anthropic/large"],
  judge: ["anthropic/large", "anthropic/small"],
} as const satisfies Record<Task, Chain>;

/**
 * The overrides in ROUTES, `task=provider/size` pairs separated by commas or spaces,
 * as a task-to-route map. Throws for a pair that names no task or no route, or names a
 * task twice, with the tasks and routes it accepts. Empty or null is no override.
 */
export function parseRoutes(text: string | null): Partial<Record<Task, Route>> {
  const overrides: Partial<Record<Task, Route>> = {};
  for (const pair of (text ?? "").split(/[\s,]+/).filter(Boolean)) {
    const [task, route, ...rest] = pair.split("=");
    const known =
      rest.length === 0 &&
      (TASKS as readonly string[]).includes(task!) &&
      (allRoutes as readonly string[]).includes(route ?? "");
    if (!known || Object.hasOwn(overrides, task!)) {
      throw new Error(
        `ROUTES has "${pair}", ${known ? "a task named twice" : "which names no task or no route"}. ` +
          `Write task=provider/size. The tasks: ${TASKS.join(", ")}. The routes: ${allRoutes.join(", ")}.`,
      );
    }
    overrides[task as Task] = route as Route;
  }
  return overrides;
}

/**
 * The table with each override first in its task's routes, and the task's other routes
 * behind it in their order.
 */
export function withOverrides(
  overrides: Partial<Record<Task, Route>>,
): Record<Task, Chain> {
  return Object.fromEntries(
    TASKS.map((task) => {
      const first = overrides[task];
      const chain: Chain = ROUTE_TABLE[task];
      return [
        task,
        first ? [first, ...chain.filter((route) => route !== first)] : chain,
      ];
    }),
  ) as Record<Task, Chain>;
}

/**
 * A model can't be made: ROUTES is malformed, LLM_PROVIDER isn't `anthropic`, or the
 * provider's API key is missing. The message is for the server log; the routes answer
 * 503.
 */
export class ModelError extends Error {
  override name = "ModelError";
}

/** `read()`, with what it throws as a ModelError, so the routes answer 503. */
function asModelError<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    throw new ModelError((error as Error).message);
  }
}

/**
 * Each task's routes, with ROUTES applied, read on every model asked for: a pair that
 * names no task or no route throws a ModelError.
 */
export function routes(): Record<Task, Chain> {
  return asModelError(() => withOverrides(parseRoutes(config.routes)));
}

/** A model the AI SDK can wrap: what `aiModel` makes and `chain` folds. */
export type AiModel = ReturnType<
  typeof traced<ReturnType<ReturnType<typeof createAnthropic>>>
>;

/**
 * The model OUTAGE rehearses an outage of, a provider name or a model id from the price
 * list, or null. Throws a ModelError for any other value, and outside development and
 * test.
 */
const OUTAGE_TARGETS: readonly string[] = [
  ...PROVIDER_NAMES,
  ...ANTHROPIC_MODELS.map(({ id }) => id),
];

function outage(): string | null {
  const value = asModelError(() => config.outage);
  if (value !== null && !OUTAGE_TARGETS.includes(value)) {
    throw new ModelError(
      `OUTAGE is "${value}". Expected a provider or a model: ${OUTAGE_TARGETS.join(", ")}.`,
    );
  }
  return value;
}

/** Each call fails with a 503 before it leaves, as a provider that is down would. */
function outageOf(id: string): LanguageModelMiddleware {
  const down = () => {
    throw new APICallError({
      message: `Simulated outage of ${id}`,
      url: "simulated://outage",
      requestBodyValues: {},
      statusCode: 503,
      isRetryable: true,
    });
  };
  return {
    specificationVersion: "v4",
    wrapGenerate: async () => down(),
    wrapStream: async () => down(),
  };
}

/**
 * The AI SDK model `id` of `provider`, with its API key from config, recording each
 * call it makes in the traces table (`traced`), a rehearsed outage's included. Throws
 * a ModelError unless LLM_PROVIDER is `anthropic`, the only provider with an AI SDK
 * adapter here, or without the key.
 */
export function aiModel(provider: ProviderName, id: string): AiModel {
  // An invalid LLM_PROVIDER, or claude-cli outside development, throws here too.
  const llmProvider = asModelError(() => config.llmProvider);
  if (llmProvider !== "anthropic") {
    throw new ModelError(
      `The routed models have no AI SDK adapter for LLM_PROVIDER=${llmProvider}; use anthropic.`,
    );
  }
  const apiKey = config.anthropicApiKey;
  if (!apiKey) {
    throw new ModelError(`The ${provider} models need ANTHROPIC_API_KEY.`);
  }
  const model = createAnthropic({ apiKey })(id);
  const down = outage();
  return traced(
    down === provider || down === id
      ? wrapLanguageModel({ model, middleware: outageOf(id) })
      : model,
  );
}

/**
 * A failure the next model may answer instead. On purpose the SDK's own retry flag, so
 * the chain falls back on what the SDK would retry: a 5xx, a 429, a 408 or a 409. A 400
 * and every other failure stay with the call.
 */
function isTransient(error: unknown): boolean {
  return APICallError.isInstance(error) && error.isRetryable;
}

/** `run()`, or `instead()` when it fails transiently. */
async function orElse<T>(
  run: () => PromiseLike<T>,
  instead: () => PromiseLike<T>,
) {
  try {
    return await run();
  } catch (error) {
    if (!isTransient(error)) throw error;
    return instead();
  }
}

/** On a transient failure, the same call, with the same params, on `next`. */
function fallbackTo(next: AiModel): LanguageModelMiddleware {
  return {
    specificationVersion: "v4",
    wrapGenerate: ({ doGenerate, params }) =>
      orElse(doGenerate, () => next.doGenerate(params)),
    // Only before the stream starts: once a part has gone out, a second model can't
    // take the reply over.
    wrapStream: ({ doStream, params }) =>
      orElse(doStream, () => next.doStream(params)),
  };
}

/**
 * The models as one: each falls back to the next on a transient failure, and the last
 * fails the call. The chain's modelId is its first model's; the response names the one
 * that answered, and each model writes its own trace row.
 */
export function chain(models: readonly [AiModel, ...AiModel[]]): AiModel {
  return models.reduceRight((next, model) =>
    wrapLanguageModel({ model, middleware: fallbackTo(next) }),
  );
}

/** The model behind `route`. */
export function modelOf(route: Route): AiModel {
  const [provider] = route.split("/") as [ProviderName];
  return aiModel(provider, modelIdOf(route));
}

/** The id of the model behind `route`, as the traces show it. */
export function modelIdOf(route: Route): string {
  return MODEL_IDS[route];
}

/** The id of the model `task` runs on. */
export function modelIdFor(task: Task): string {
  return modelIdOf(routes()[task][0]);
}

/** The model `task` runs on: its routes as a chain, the first answering. */
export function modelFor(task: Task): AiModel {
  const [first, ...rest] = routes()[task];
  return chain([modelOf(first), ...rest.map(modelOf)]);
}
