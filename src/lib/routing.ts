import "server-only";

import { createAnthropic } from "@ai-sdk/anthropic";
import type { LanguageModel } from "ai";

import { config } from "./config.ts";
import type { ANTHROPIC_MODELS } from "./providers.ts";
import { traced } from "./tracing.ts";

/**
 * Which model each task runs on. Every model call in the app and the CLIs names its
 * task, and `modelFor(task)` returns the first model of that task's routes. A route is
 * a provider and a size, `anthropic/small`, and the compiler checks every route in the
 * table. ROUTES (`task=provider/size` pairs) puts another route first for a task; the
 * pairs are checked when this module loads, so a typo fails the first request that
 * needs a model instead of routing to a default.
 *
 * Not routed: the explainer on the Claude Agent SDK, which runs on the Claude Code
 * sign-in, and the framework comparison, which compares one model on purpose.
 */

/** What a model is asked to do; each call site names one. */
export const TASKS = [
  "chat",
  "generate",
  "research",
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
  summarize: ["anthropic/small", "anthropic/large"],
  extract: ["anthropic/small", "anthropic/large"],
  triage: ["anthropic/small", "anthropic/large"],
  read: ["anthropic/small", "anthropic/large"],
  judge: ["anthropic/small", "anthropic/large"],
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
  table: Record<Task, Chain> = ROUTE_TABLE,
): Record<Task, Chain> {
  return Object.fromEntries(
    TASKS.map((task) => {
      const first = overrides[task];
      const chain = table[task];
      return [
        task,
        first ? [first, ...chain.filter((route) => route !== first)] : chain,
      ];
    }),
  ) as Record<Task, Chain>;
}

/** Each task's routes, with ROUTES applied: checked once, when this module loads. */
export const routes = withOverrides(parseRoutes(config.routes));

/**
 * A model can't be made: its provider's API key is missing. The message is for the
 * server log; the routes answer 503.
 */
export class ModelError extends Error {
  override name = "ModelError";
}

/**
 * The AI SDK model `id` of `provider`, with its API key from config, recording each
 * call it makes in the traces table (`traced`). Throws a ModelError without the key.
 */
export function aiModel(provider: ProviderName, id: string): LanguageModel {
  const apiKey = config.anthropicApiKey;
  if (!apiKey) {
    throw new ModelError(`The ${provider} models need ANTHROPIC_API_KEY.`);
  }
  return traced(createAnthropic({ apiKey })(id));
}

/** The model behind `route`. */
export function modelOf(route: Route): LanguageModel {
  const [provider] = route.split("/") as [ProviderName];
  return aiModel(provider, MODEL_IDS[route]);
}

/** The id of the model `task` runs on, as the traces show it. */
export function modelIdFor(task: Task): string {
  return MODEL_IDS[routes[task][0]];
}

/** The model `task` runs on: the first of its routes. */
export function modelFor(task: Task): LanguageModel {
  return modelOf(routes[task][0]);
}
