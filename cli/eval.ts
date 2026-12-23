/**
 * The eval in the terminal: `pnpm eval [--task chat|extract|triage|all] [--prompt
 * name@version] [--runs n] [--only <id>|<kind>] [--smoke] [--gate] [--record] [--report <file>]`.
 *
 * Runs each case of the tasks asked for (the chat by default) on the task's production
 * route (src/lib/routing.ts; ROUTES can move it): the chat's golden cases answered with
 * the prompt version (`workbot/system@1` by default, read from the app's database, which
 * DATABASE_URL names, or `.data/pg`) and graded by the judge task's model; the
 * extraction's documents drawn by Chrome, classified and extracted; the triage messages
 * triaged. Prints a row per case as it finishes, with the mean, the spread and the last
 * note, then each task's overall mean, and exits 1 when a case failed. `--smoke` runs
 * only the smoke subset. `--gate` exits 1 on a hard failure or a task's mean under 0.7,
 * and compares each mean with the scoreboard's last run of the same subset; `--record`
 * appends each task's line to content/eval/scoreboard.jsonl; `--report <file>` writes
 * the Markdown a pull request comment carries (src/lib/eval-gate.ts). Every call is
 * traced under the tenant `eval`. It spends
 * ANTHROPIC_API_KEY credit: see docs/commands.md. With the embedded `.data/pg`, don't run
 * it while `pnpm dev` has the database open.
 */
import { execFileSync } from "node:child_process";
import { appendFile, readFile, writeFile } from "node:fs/promises";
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
  gate,
  parseScoreboard,
  reportMarkdown,
  SCOREBOARD_FILE,
  summarize,
  type Run,
} from "../src/lib/eval-gate.ts";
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

/** The scoreboard's runs: none before the first is recorded. */
async function scoreboard(): Promise<Run[]> {
  try {
    return parseScoreboard(await readFile(SCOREBOARD_FILE, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

// Every check runs before the first model call: a bad option, case file, version or
// scoreboard line stops here with its message.
const { options, prompt, suites, history, commit } = await (async () => {
  const options = evalOptions(argv.slice(2));
  const measured = options.gate || options.record || options.report !== null;
  const history = measured ? await scoreboard() : [];
  const commit = measured
    ? execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()
    : "";
  const prompt = await promptText(options.prompt);
  const suites = await loadSuites({
    tasks: options.tasks,
    selection: options,
    prompt: prompt.text,
    grader: { model: modelFor("judge"), name: JUDGE_LABEL },
  });
  return { options, prompt, suites, history, commit };
})().catch((error: unknown) => fail((error as Error).message));

// Rows hold the models' words: cleaned like a chat reply before they reach the terminal.
const clean = terminalText();
let failed = false;
const at = new Date().toISOString();
const measured: { run: Run; table: string }[] = [];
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
  if (commit !== "") {
    const about = {
      at,
      commit,
      subset: options.smoke ? ("smoke" as const) : ("full" as const),
      label,
      model: modelIdFor(task),
    };
    const table = [TABLE_HEADER, ...results.map(row)].join("\n");
    measured.push({ run: summarize(task, results, about), table });
  }
}

const runs = measured.map(({ run }) => run);
const verdict = gate(runs, history);
try {
  if (options.record) {
    await appendFile(
      SCOREBOARD_FILE,
      runs.map((run) => `${JSON.stringify(run)}\n`).join(""),
    );
    stdout.write(`\nRecorded ${runs.length} line(s) in ${SCOREBOARD_FILE}.\n`);
  }
  if (options.report !== null) {
    await writeFile(
      options.report,
      terminalText()(reportMarkdown(verdict, measured)),
    );
    stdout.write(`\nWrote the report to ${options.report}.\n`);
  }
} catch (error) {
  fail((error as Error).message);
}
if (options.gate) {
  stdout.write(
    `\n${[...verdict.problems, ...verdict.notes].join("\n")}\nGate: ${verdict.passed ? "PASS" : "FAIL"}.\n`,
  );
  process.exit(verdict.passed ? 0 : 1);
}
process.exit(failed ? 1 : 0);
