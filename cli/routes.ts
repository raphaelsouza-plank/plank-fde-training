/**
 * The routing measurements in the terminal: `pnpm routes [--task chat|extract|triage]
 * [--provider anthropic|openai] [--runs n]`.
 *
 * Runs each measured task's cases on each provider's model of each size, one call after
 * another, and prints one Markdown table: the mean score, the dollars a case and the
 * p95, read back from the traces, then the judge's bill and the run's. Every call is
 * traced under the tenant `routes`, so /admin/traces shows the run's bill. It needs
 * ANTHROPIC_API_KEY, which also pays the judge, and DATABASE_URL; OpenAI has no
 * provider here yet, so its rows read "no key". Any other failure stops the run with
 * exit 1. It spends ANTHROPIC_API_KEY credit, about $0.39 a run: see docs/commands.md.
 */
import { argv, stderr, stdout } from "node:process";

import { config } from "../src/lib/config.ts";
import { EvalError } from "../src/lib/eval-cases.ts";
import {
  liveMeasure,
  measureRoutes,
  ROUTES_JUDGE,
  ROUTES_TENANT,
  routesOptions,
  routesTable,
} from "../src/lib/routes-eval.ts";
import { modelFor, modelOf } from "../src/lib/routing.ts";
import { spend } from "../src/lib/tracing.ts";

function fail(message: string): never {
  stderr.write(`${message}\n`);
  process.exit(1);
}

let options;
try {
  options = routesOptions(argv.slice(2));
} catch (error) {
  if (!(error instanceof EvalError)) throw error;
  fail(error.message);
}
if (!config.anthropicApiKey) fail("pnpm routes needs ANTHROPIC_API_KEY.");
if (!config.databaseUrl) {
  fail(
    "pnpm routes needs DATABASE_URL: it reads the run's bill back from the traces.",
  );
}

const since = new Date();
try {
  const measure = await liveMeasure(modelFor("judge"));
  stdout.write(
    `Routes: ${options.tasks.join(", ")} on ${options.providers.join(", ")}, ${options.runs} run${options.runs === 1 ? "" : "s"}.\n\n`,
  );
  const rows = await measureRoutes({
    options,
    hasKey: (provider) => provider === "anthropic",
    modelOf,
    measure,
    since,
  });
  stdout.write(`${routesTable(rows)}\n`);
  const measured = rows.flatMap((row) =>
    row.measures === "no key" ? [] : [{ ...row, measures: row.measures }],
  );
  // The judge's calls are under the route it judged: only the chat rows have any.
  const judged = await Promise.all(
    measured
      .filter((row) => row.task === "chat")
      .map((row) =>
        spend(
          {
            tenant: ROUTES_TENANT,
            name: ROUTES_JUDGE,
            prompt: `${row.provider}/${row.size}`,
          },
          since,
        ),
      ),
  );
  const judge = judged.reduce((sum, bill) => sum + bill.dollars, 0);
  const tasks = measured.reduce((sum, row) => sum + row.measures.dollars, 0);
  stdout.write(
    `\nThe judge: $${judge.toFixed(4)}. The run: $${(tasks + judge).toFixed(4)}, under the tenant ${ROUTES_TENANT} on /admin/traces.\n`,
  );
} catch (error) {
  fail(`pnpm routes failed: ${(error as Error).message}`);
}
// The database pool stays open: end the process, as the other commands do.
process.exit(0);
