import "server-only";

import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import type { LanguageModel } from "ai";
import { z } from "zod";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for the CLI.
import {
  answer,
  EvalError,
  GOLDEN_FILE,
  INTAKE_FILE,
  judge,
  parseGolden,
  parseIntake,
  triageScore,
} from "./eval.ts";
import { documentScore, launchBrowser, render } from "./eval-documents.ts";
import type { Source } from "./extract.ts";
import { evaluate, loadExpected, type Expected } from "./extract-eval.ts";
import { triage } from "./intake.ts";
import { modelIdOf, PROVIDER_NAMES, SIZES, type Route } from "./routing.ts";
import { SYSTEM_PROMPT } from "./system-prompt.ts";
import { spend, withTrace, type TraceContext } from "./tracing.ts";

/**
 * `pnpm routes`: each measured task on each provider's model of each size, with its
 * score, its dollars a case and its p95, read back from the traces. Every call is traced
 * under the tenant `routes`, so /admin/traces shows the run's bill beside the visitors';
 * the judge's calls run under a name of their own, never on the bill of the model it
 * judges.
 */

/** The tasks the routes table measures: each has a set of cases with a right answer. */
export const MEASURED = ["chat", "extract", "triage"] as const;
export type Measured = (typeof MEASURED)[number];

/** The providers the table has rows for: OpenAI has none configured yet, so it reads "no key". */
export const PROVIDERS = ["anthropic", "openai"] as const;
export type RowProvider = (typeof PROVIDERS)[number];

/** The tenant the run's calls are traced under. */
export const ROUTES_TENANT = "routes";

/** The name the judge's calls run under. */
export const ROUTES_JUDGE = "routes/judge";

/** The most runs, so a typo can't run up a large bill. */
const MAX_RUNS = 5;
const RUNS_MESSAGE = `--runs is a whole number from 1 to ${MAX_RUNS}.`;

export type RoutesOptions = {
  tasks: readonly Measured[];
  providers: readonly RowProvider[];
  runs: number;
};

const OptionsSchema = z.object({
  task: z
    .enum(MEASURED, { error: `--task is one of ${MEASURED.join(", ")}.` })
    .optional(),
  provider: z
    .enum(PROVIDERS, { error: `--provider is one of ${PROVIDERS.join(", ")}.` })
    .optional(),
  runs: z
    .string()
    .regex(/^\d+$/, RUNS_MESSAGE)
    .transform(Number)
    .pipe(z.number().min(1, RUNS_MESSAGE).max(MAX_RUNS, RUNS_MESSAGE))
    .default(1),
});

/** pnpm routes's arguments, checked; anything else throws an EvalError. */
export function routesOptions(args: string[]): RoutesOptions {
  let values: Record<string, string | undefined>;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        task: { type: "string" },
        provider: { type: "string" },
        runs: { type: "string" },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    throw new EvalError(
      `${(error as Error).message}\nUsage: pnpm routes [--task ${MEASURED.join("|")}] [--provider ${PROVIDERS.join("|")}] [--runs n]`,
    );
  }
  const options = OptionsSchema.safeParse(values);
  if (!options.success) {
    throw new EvalError(options.error.issues.map((i) => i.message).join("\n"));
  }
  const { task, provider, runs } = options.data;
  return {
    tasks: task ? [task] : MEASURED,
    providers: provider ? [provider] : PROVIDERS,
    runs,
  };
}

/** A row's measures: the mean score, its dollars in all and a case, and the p95 in ms. */
export type Measures = {
  score: number;
  dollars: number;
  perCase: number;
  p95: number | null;
};

/** One row of the table: a task on a provider's model of one size. */
export type RouteRow = {
  task: Measured;
  provider: RowProvider;
  size: (typeof SIZES)[number];
  model: string | null;
  measures: Measures | "no key";
};

/** Runs every case of `task` on `model`, `runs` times, and returns a score from 0 to 1 per case run. */
export type Measure = (
  task: Measured,
  model: LanguageModel,
  ctx: TraceContext,
  runs: number,
) => Promise<number[]>;

/** The trace context of a task's calls on a route: the bill of one row. */
export const rowContext = (task: Measured, route: Route): TraceContext => ({
  tenant: ROUTES_TENANT,
  name: `routes/${task}`,
  prompt: route,
});

/**
 * Every row of the table, in order: task by provider by size. A provider without its key
 * (OpenAI, which has no provider here yet, always) gets "no key" rows and no call; any
 * other failure throws, so the run fails rather than print a partial table.
 */
export async function measureRoutes({
  options,
  hasKey,
  modelOf,
  measure,
  since = new Date(),
}: {
  options: RoutesOptions;
  hasKey: (provider: RowProvider) => boolean;
  modelOf: (route: Route) => LanguageModel;
  measure: Measure;
  since?: Date;
}): Promise<RouteRow[]> {
  const rows: RouteRow[] = [];
  for (const task of options.tasks) {
    for (const provider of options.providers) {
      for (const size of SIZES) {
        const routed = (PROVIDER_NAMES as readonly string[]).includes(provider);
        if (!routed || !hasKey(provider)) {
          rows.push({ task, provider, size, model: null, measures: "no key" });
          continue;
        }
        const route = `${provider}/${size}` as Route;
        const ctx = rowContext(task, route);
        const scores = await measure(task, modelOf(route), ctx, options.runs);
        if (scores.length === 0) {
          throw new EvalError(`${task} on ${route} scored no case.`);
        }
        const bill = await spend(ctx, since);
        rows.push({
          task,
          provider,
          size,
          model: modelIdOf(route),
          measures: {
            score: scores.reduce((sum, s) => sum + s, 0) / scores.length,
            dollars: bill.dollars,
            perCase: bill.dollars / scores.length,
            p95: bill.p95,
          },
        });
      }
    }
  }
  return rows;
}

/** The rows as one Markdown table. */
export function routesTable(rows: readonly RouteRow[]): string {
  const line = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;
  return [
    line(["Task", "Provider", "Size", "Model", "Score", "Cost a case", "p95"]),
    line(["---", "---", "---", "---", "---", "---", "---"]),
    ...rows.map(({ task, provider, size, model, measures }) =>
      line(
        measures === "no key"
          ? [task, provider, size, "—", "no key", "", ""]
          : [
              task,
              provider,
              size,
              model ?? "—",
              measures.score.toFixed(2),
              `$${measures.perCase.toFixed(4)}`,
              measures.p95 === null
                ? "—"
                : `${(measures.p95 / 1000).toFixed(1)} s`,
            ],
      ),
    ),
  ].join("\n");
}

/**
 * The real measures: the chat's golden cases graded by `judge`, under ROUTES_JUDGE;
 * the extraction eval's documents, drawn once; and the triage cases. Every set is read
 * and checked before the first call, and `close` ends the browser.
 */
export async function liveMeasure(judgeModel: LanguageModel): Promise<{
  measure: Measure;
  close: () => Promise<void>;
}> {
  const golden = parseGolden(await readFile(GOLDEN_FILE, "utf8"));
  const intake = parseIntake(await readFile(INTAKE_FILE, "utf8"));
  const documents = await loadExpected();
  let drawn: Promise<{ expected: Expected; source: Source }[]> | undefined;
  let browserClose = async () => {};
  const draw = () =>
    (drawn ??= (async () => {
      const browser = await launchBrowser();
      browserClose = () => browser.close();
      const sources = [];
      for (const expected of documents) {
        sources.push({ expected, source: await render(browser, expected) });
      }
      return sources;
    })());

  const measure: Measure = async (task, model, ctx, runs) => {
    const scores: number[] = [];
    for (let run = 0; run < runs; run++) {
      if (task === "chat") {
        for (const golden_ of golden) {
          const reply = await withTrace(ctx, () =>
            answer(golden_, SYSTEM_PROMPT, model),
          );
          const verdict = await withTrace(
            { tenant: ROUTES_TENANT, name: ROUTES_JUDGE, prompt: ctx.prompt },
            () => judge(golden_, reply, judgeModel),
          );
          scores.push(verdict.score);
        }
      } else if (task === "triage") {
        for (const intakeCase of intake) {
          const triaged = await withTrace(ctx, () =>
            triage(intakeCase.message, model),
          );
          scores.push(triageScore(intakeCase, triaged));
        }
      } else {
        for (const { expected, source } of await draw()) {
          const result = await withTrace(ctx, () =>
            evaluate(expected, source, model),
          );
          scores.push(documentScore(result));
        }
      }
    }
    return scores;
  };
  return { measure, close: () => browserClose() };
}
