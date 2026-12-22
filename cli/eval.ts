/**
 * The eval in the terminal: `pnpm eval [--task chat|extract|triage|all] [--prompt
 * name@version] [--runs n] [--only <id>|<kind>] [--smoke]`.
 *
 * Runs each case of the tasks asked for (the chat by default) on the task's production
 * route (src/lib/routing.ts; ROUTES can move it): the chat's golden cases answered with
 * the prompt version (`workbot/system@1` by default, read from the app's database, which
 * DATABASE_URL names, or `.data/pg`) and graded by the judge task's model; the
 * extraction's documents drawn by Chrome, classified and extracted; the triage messages
 * triaged. Prints a row per case as it finishes, with the mean, the spread and the last
 * note, then each task's overall mean, and exits 1 when a case failed. `--smoke` runs
 * only the smoke subset. Every call is traced under the tenant `eval`. It spends
 * ANTHROPIC_API_KEY credit: see docs/commands.md. With the embedded `.data/pg`, don't run
 * it while `pnpm dev` has the database open.
 */
import { argv, stderr, stdout } from "node:process";

import { terminalText } from "../src/lib/chat-commands.ts";
import { config } from "../src/lib/config.ts";
import {
  EVAL_TASKS,
  EVAL_TENANT,
  evalOptions,
  JUDGE_LABEL,
  promptText,
} from "../src/lib/eval.ts";
import {
  loadSuites,
  overall,
  row,
  runCase,
  TABLE_HEADER,
  type CaseResult,
} from "../src/lib/eval-suite.ts";
import { modelFor, modelIdFor } from "../src/lib/routing.ts";

function fail(message: string): never {
  stderr.write(`${message}\n`);
  process.exit(1);
}

// The key first, before the database opens, so its message names this program.
if (!config.anthropicApiKey) {
  fail("pnpm eval needs ANTHROPIC_API_KEY (in .env.local).");
}

// Every check runs before the first model call: a bad option, case file or version
// stops here with its message.
const { options, prompt, suites } = await (async () => {
  const options = evalOptions(argv.slice(2));
  const prompt = await promptText(options.prompt);
  const suites = await loadSuites({
    tasks: options.tasks,
    selection: options,
    prompt: prompt.text,
    grader: { model: modelFor("judge"), name: JUDGE_LABEL },
  });
  return { options, prompt, suites };
})().catch((error: unknown) => fail((error as Error).message));

// Rows hold the models' words: cleaned like a chat reply before they reach the terminal.
const clean = terminalText();
let failed = false;
for (const task of EVAL_TASKS) {
  const cases = suites[task];
  if (!cases) continue;
  const model = modelFor(task);
  const label = task === "chat" ? prompt.label : modelIdFor(task);
  stdout.write(
    `\n${task}: ${cases.length} case(s), ${options.runs} run(s) each, on ${modelIdFor(task)}` +
      `${task === "chat" ? ` with ${prompt.label}, judged by ${modelIdFor("judge")}` : ""}.\n\n${TABLE_HEADER}\n`,
  );
  const results: CaseResult[] = [];
  for (const c of cases) {
    const trace = { tenant: EVAL_TENANT, name: `eval/${c.id}`, prompt: label };
    const result = await runCase(c, model, trace, options.runs);
    results.push(result);
    stdout.write(`${clean(row(result))}\n`);
  }
  stdout.write(`\n${overall(results, label)}\n`);
  failed ||= results.some((r) => r.error !== null);
}
process.exit(failed ? 1 : 0);
