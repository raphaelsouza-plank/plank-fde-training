import { z } from "zod";

import data from "../../content/defaults.json" with { type: "json" };

/**
 * The settings in levels, and the one place their precedence is decided. The product
 * starts from `content/defaults.json`; a customer's file (`settings` in
 * `content/customers/<id>.json`) replaces a default field by field; ROUTES, from the
 * environment, puts a route first among the models its task tries. `resolve` holds that
 * order. The files are parsed as they load, so a task, route or field that doesn't exist
 * stops the app there; ROUTES is parsed when a model is asked for (`src/lib/routing.ts`),
 * so a typo in it fails that request, not the deployment. User preferences, a fourth
 * level, are not built: WorkBot has no users yet.
 *
 * Imports nothing of the server's, so plain Node and the tests load it as it is.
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
  "analyze",
] as const;
export type Task = (typeof TASKS)[number];

/** The providers with an AI SDK adapter here. */
export const PROVIDER_NAMES = ["anthropic"] as const;
export type ProviderName = (typeof PROVIDER_NAMES)[number];

export const SIZES = ["small", "large"] as const;
export type Size = (typeof SIZES)[number];

/** A provider's model of one size: `anthropic/small`. */
export type Route = `${ProviderName}/${Size}`;

/** Every route, built from the 2 lists. */
export const allRoutes = PROVIDER_NAMES.flatMap((provider) =>
  SIZES.map((size): Route => `${provider}/${size}`),
) as [Route, ...Route[]];

/** A task's routes, in order: the first answers; the rest are its chain behind it. */
export type Chain = readonly [Route, ...Route[]];

const RouteSchema = z.enum(allRoutes);

const ChainSchema = z
  .tuple([RouteSchema], RouteSchema)
  .refine((chain) => new Set(chain).size === chain.length, {
    message: "A route is named twice in one task's chain.",
  })
  .readonly();

/** How long read_url keeps a page: at least a second, at most the cache's 24 hours. */
const PageMaxAgeSchema = z
  .number()
  .int()
  .min(1_000)
  .max(24 * 60 * 60 * 1000);

/**
 * A phone number in E.164 form: a plus, then 7 to 15 digits, the first not 0. The
 * assistant's own (`phone`) and a sender's on SMS, WhatsApp or iMessage (channels.ts).
 */
export const PhoneSchema = z
  .string()
  .regex(
    /^\+[1-9]\d{6,14}$/,
    "A phone number must be in E.164 form, such as +15105550100.",
  );

/** A retention window, in whole days: at least 1. */
const DaysSchema = z.number().int().min(1);

/**
 * Every setting, as the product starts from it: each task's chain is required, and so
 * is each retention window, in days (a document's from the end of its run).
 */
export const SettingsSchema = z.strictObject({
  routes: z.record(z.enum(TASKS), ChainSchema),
  pageMaxAgeMs: PageMaxAgeSchema,
  /** The number SMS and WhatsApp reach the assistant at, or null: links then aren't shown. */
  phone: PhoneSchema.nullable(),
  retention: z.strictObject({
    traces: DaysSchema,
    cacheReads: DaysSchema,
    syncLog: DaysSchema,
    documents: DaysSchema,
    sheets: DaysSchema,
    conversations: DaysSchema,
  }),
});
export type Settings = z.infer<typeof SettingsSchema>;

/** Parses a settings level, or throws an error that names the file and every mistake in it. */
export function parseLevel<T extends z.ZodType>(
  schema: T,
  input: unknown,
  file: string,
): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new Error(`${file} is invalid:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

/** The product's settings, from `content/defaults.json`. */
export const DEFAULTS = parseLevel(
  SettingsSchema,
  data,
  "content/defaults.json",
);

/** A customer's retention window: at least a day, and never longer than the default's. */
const shorter = (name: keyof Settings["retention"]) =>
  DaysSchema.max(
    DEFAULTS.retention[name],
    `A customer may shorten ${name} retention, never lengthen it past the default ${DEFAULTS.retention[name]} days.`,
  ).optional();

/**
 * What a customer may override: any setting, any task's chain, left out to keep the
 * default's, and any retention window, which it may shorten but never lengthen past
 * the product's default.
 */
export const OverridesSchema = z.strictObject({
  routes: z.partialRecord(z.enum(TASKS), ChainSchema).optional(),
  pageMaxAgeMs: PageMaxAgeSchema.optional(),
  phone: PhoneSchema.nullable().optional(),
  retention: z
    .strictObject({
      traces: shorter("traces"),
      cacheReads: shorter("cacheReads"),
      syncLog: shorter("syncLog"),
      documents: shorter("documents"),
      sheets: shorter("sheets"),
      conversations: shorter("conversations"),
    })
    .optional(),
});
export type Overrides = z.infer<typeof OverridesSchema>;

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
 * The settings a deployment runs on: the defaults, each field the customer sets in its
 * place (a task's chain whole, the others kept), then each ROUTES route first in its
 * task's chain, with the task's other routes behind it in their order. Throws for a
 * malformed ROUTES, as `parseRoutes` does.
 */
export function resolve(
  defaults: Settings,
  overrides: Overrides,
  env: { routes: string | null },
): Settings {
  const chains = { ...defaults.routes, ...overrides.routes };
  const first = parseRoutes(env.routes);
  const routes = Object.fromEntries(
    TASKS.map((task): [Task, Chain] => {
      const chain = chains[task];
      const top = first[task];
      return [
        task,
        top ? [top, ...chain.filter((route) => route !== top)] : chain,
      ];
    }),
  ) as Record<Task, Chain>;
  return {
    pageMaxAgeMs: overrides.pageMaxAgeMs ?? defaults.pageMaxAgeMs,
    phone: overrides.phone === undefined ? defaults.phone : overrides.phone,
    routes,
    retention: { ...defaults.retention, ...overrides.retention },
  };
}
