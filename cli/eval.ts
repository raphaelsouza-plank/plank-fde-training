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
import { readFile } from "node:fs/promises";
import { argv, stderr, stdout } from "node:process";

import { type LanguageModel } from "ai";

import { chatModel } from "../src/lib/chat.ts";
import { terminalText } from "../src/lib/chat-commands.ts";
import {
  evalOptions,
  GOLDEN_FILE,
  overall,
  parseGolden,
  row,
  runCase,
  TABLE_HEADER,
  type CaseResult,
} from "../src/lib/eval.ts";
import { SYSTEM_PROMPT_NAME, versions } from "../src/lib/prompts.ts";
import { SYSTEM_PROMPT } from "../src/lib/system-prompt.ts";

/** Stops with a message on stderr, before any model call. */
function stop(message: string): never {
  stderr.write(`${message}\n`);
  process.exit(1);
}

let options: ReturnType<typeof evalOptions>;
let cases: ReturnType<typeof parseGolden>;
let models: { answer: LanguageModel; judge: LanguageModel };
let text: string;
try {
  options = evalOptions(argv.slice(2));
  cases = parseGolden(await readFile(GOLDEN_FILE, "utf8")).filter(
    (golden) => options.only === null || golden.kind === options.only,
  );
  if (options.prompt.name !== SYSTEM_PROMPT_NAME) {
    stop(`pnpm eval scores ${SYSTEM_PROMPT_NAME} only.`);
  }
  const all = await versions(SYSTEM_PROMPT_NAME, SYSTEM_PROMPT);
  const found = all.find((v) => v.version === options.prompt.version);
  if (!found) {
    stop(
      `${SYSTEM_PROMPT_NAME} has no version ${options.prompt.version}; it has ${all.map((v) => `@${v.version}`).join(", ")}.`,
    );
  }
  text = found.text;
  // The judge is the small model, the answers the chat model (CHAT_MODEL), so the model
  // under test doesn't grade its own homework.
  models = { answer: chatModel(), judge: chatModel("small") };
} catch (error) {
  stop((error as Error).message);
}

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
  const result = await runCase(
    golden,
    { text, label: options.prompt.label },
    models,
    options.runs,
  );
  results.push(result);
  stdout.write(`${clean(row(result))}\n`);
}
stdout.write(`\n${overall(results, options.prompt.label)}\n`);
process.exit(results.some((r) => r.error !== null) ? 1 : 0);
