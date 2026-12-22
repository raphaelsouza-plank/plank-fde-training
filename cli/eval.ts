/**
 * The chat eval in the terminal: `pnpm eval [--prompt name@version] [--runs n] [--only kind]`.
 *
 * Answers each case of `content/eval/golden.json` with the chat model and the prompt
 * version (`workbot/system@1` by default, read from the app's database, which
 * DATABASE_URL names, or `.data/pg`), then has the small model grade it. Prints a row
 * per case as it finishes, with the mean, the spread, the forbidden phrases found and
 * the last reason, then the overall mean, and exits 1 when a case failed. Every call is
 * traced under the tenant `eval`. It spends ANTHROPIC_API_KEY credit: on Haiku, about
 * 0.03 dollars a run of the 12 cases, at most about 0.20. With the embedded `.data/pg`,
 * don't run it while `pnpm dev` has the database open.
 */
import { argv, stderr, stdout } from "node:process";

import { type LanguageModel } from "ai";

import { modelFor } from "../src/lib/routing.ts";
import { terminalText } from "../src/lib/chat-commands.ts";
import { config } from "../src/lib/config.ts";
import {
  loadEval,
  overall,
  row,
  runCase,
  TABLE_HEADER,
  type CaseResult,
} from "../src/lib/eval.ts";

// The key first, before the database opens, so its message names this program.
if (!config.anthropicApiKey) {
  stderr.write("pnpm eval needs ANTHROPIC_API_KEY (in .env.local).\n");
  process.exit(1);
}

// Every check runs before the first model call: a bad option, golden file or version
// stops here with its message. The answers come from the chat task's model and the
// grades from the judge task's (src/lib/routing.ts); ROUTES can move either.
const { options, cases, prompt, models } = await loadEval(argv.slice(2))
  .then((loaded) => ({
    ...loaded,
    models: { answer: modelFor("chat"), judge: modelFor("judge") },
  }))
  .catch((error: unknown) => {
    stderr.write(`${(error as Error).message}\n`);
    process.exit(1);
  });

const modelId = (model: LanguageModel) =>
  typeof model === "string" ? model : model.modelId;
// Rows hold the judge's words: cleaned like a chat reply before they reach the terminal.
const clean = terminalText();

stdout.write(
  `Scoring ${options.prompt.label} on ${cases.length} cases, ${options.runs} run(s) each: ` +
    `answers on ${modelId(models.answer)}, judged by ${modelId(models.judge)}.\n\n${TABLE_HEADER}\n`,
);
const results: CaseResult[] = [];
for (const golden of cases) {
  const result = await runCase(golden, prompt, models, options.runs);
  results.push(result);
  stdout.write(`${clean(row(result))}\n`);
}
stdout.write(`\n${overall(results, options.prompt.label)}\n`);
process.exit(results.some((r) => r.error !== null) ? 1 : 0);
