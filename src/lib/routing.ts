import "server-only";

import { createAnthropic } from "@ai-sdk/anthropic";
import {
  APICallError,
  wrapLanguageModel,
  type LanguageModelMiddleware,
} from "ai";

import { config } from "./config.ts";
import { customer } from "./customer.ts";
import { ANTHROPIC_MODELS } from "./providers.ts";
import {
  DEFAULTS,
  PROVIDER_NAMES,
  resolve,
  type Chain,
  type ProviderName,
  type Route,
  type Task,
} from "./settings.ts";
import { traced } from "./tracing.ts";

/**
 * Which model each task runs on. Every model call in the app and the CLIs names its
 * task, and `modelFor(task)` returns the first model of that task's routes. A route is
 * a provider and a size, `anthropic/small`. The routes come only from the settings
 * (`src/lib/settings.ts`): `content/defaults.json`, the customer's overrides, then
 * ROUTES (`task=provider/size` pairs), which puts another route first for a task. The
 * files are checked as they load; ROUTES when a model is asked for, so a typo there
 * fails that request (a 503, with the reason in the server log) instead of routing to
 * a default.
 *
 * Not routed: the explainer on the Claude Agent SDK, which runs on the Claude Code
 * sign-in, and the framework comparison, which compares one model on purpose.
 */

export {
  allRoutes,
  PROVIDER_NAMES,
  SIZES,
  TASKS,
  type Chain,
  type ProviderName,
  type Route,
  type Size,
  type Task,
} from "./settings.ts";

/** The model id behind each route: one of the provider's priced models. */
const MODEL_IDS = {
  "anthropic/small": "claude-haiku-5-5",
  "anthropic/large": "claude-sonnet-5-5",
} as const satisfies Record<Route, (typeof ANTHROPIC_MODELS)[number]["id"]>;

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
 * Each task's routes, as the settings resolve them (`src/lib/settings.ts`): the
 * defaults, the customer's, then ROUTES, read on every model asked for, so a ROUTES
 * pair that names no task or no route throws a ModelError on that request.
 */
export function routes(): Record<Task, Chain> {
  return asModelError(
    () =>
      resolve(DEFAULTS, customer.settings, { routes: config.routes }).routes,
  );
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
