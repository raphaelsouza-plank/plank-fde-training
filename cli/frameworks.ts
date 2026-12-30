/**
 * Runs the researcher on the agent frameworks, on claude-haiku-5-5:
 *
 * - `pnpm frameworks [--only langgraph|claude|openai]`: the comparison. Every framework
 *   (or the one --only names) on every topic of content/eval/topics.json, one run at a
 *   time: a row per run as it ends, then the totals per framework. Each run's report
 *   goes to .data/frameworks/<framework>-<topic>.md and the table to
 *   .data/frameworks/comparison.md. A run that fails keeps its row, with the reason;
 *   the others go on, and the command then exits with 1.
 * - `pnpm frameworks --topic <id> [--only …] [--thread <id>]`: one framework (LangGraph
 *   without --only) on one topic, printing the report, its findings with their sources,
 *   and the run's steps, tool calls, dollars (costOf) and time.
 *
 * Dollars always come from costOf. Every model call spends ANTHROPIC_API_KEY
 * credit, 10 calls a run at most. With VOYAGE_API_KEY, search goes by meaning; without
 * it, by words.
 *
 * LangGraph checkpoints every node: to Postgres when DATABASE_URL is a postgres:// URL,
 * in memory otherwise. With Postgres, kill a run and start it again with the same
 * --topic and the --thread it printed, and it continues from the last node saved.
 * The OpenAI agents refuse a topic outside the research desk's remit before any call.
 */
import { stderr, stdout } from "node:process";
import { parseArgs } from "node:util";

import { config } from "../src/lib/config.ts";
import { getEmbedder } from "../src/lib/embeddings.ts";
import {
  anthropicModel,
  checkpointsFor,
  runLangGraph,
  type Checkpoints,
} from "../src/lib/frameworks/langgraph.ts";
import { runClaude } from "../src/lib/frameworks/claude.ts";
import {
  anthropicAgentModel,
  runOpenAI,
} from "../src/lib/frameworks/openai.ts";
import {
  COMPARISON_DIR,
  formatRow,
  formatTotals,
  frameworkTotals,
  money,
  runComparison,
  seconds,
  type Run,
} from "../src/lib/frameworks/comparison.ts";
import { listFindings, readTopics } from "../src/lib/frameworks/researcher.ts";
import { ANTHROPIC_MODELS } from "../src/lib/providers.ts";

import { asOperator } from "../src/lib/tool.ts";

// The person at the keyboard holds the deployment's keys: every tool runs as an admin.
asOperator();

/** The frameworks this command can run; --only picks one. */
const FRAMEWORKS = ["langgraph", "claude", "openai"] as const;
type Framework = (typeof FRAMEWORKS)[number];
const MODEL = ANTHROPIC_MODELS[0].id;

function fail(message: string): never {
  stderr.write(`${message}\n`);
  process.exit(1);
}

let values: { only?: string; topic?: string; thread?: string };
try {
  ({ values } = parseArgs({
    options: {
      only: { type: "string" },
      topic: { type: "string" },
      thread: { type: "string" },
    },
  }));
} catch (error) {
  fail((error as Error).message);
}

if (values.only !== undefined && !FRAMEWORKS.includes(values.only as never)) {
  fail(
    `Unknown framework "${values.only}". Expected one of: ${FRAMEWORKS.join(", ")}.`,
  );
}
const topics = readTopics();
const topic =
  values.topic === undefined
    ? undefined
    : (topics.find((entry) => entry.id === values.topic) ??
      fail(
        `Unknown topic "${values.topic}". The topics: ${topics.map((entry) => entry.id).join(", ")}.`,
      ));
if (values.thread !== undefined && !topic) {
  fail("--thread resumes one LangGraph run: give its --topic too.");
}
const only = values.only as Framework | undefined;
// One run: LangGraph by default. The comparison: every framework, or the one --only names.
const framework = only ?? "langgraph";
if (values.thread !== undefined && framework !== "langgraph") {
  fail("--thread resumes a LangGraph run: use it with --only langgraph.");
}
// One run's LangGraph checkpoints, built here so a bad --thread stops before any call;
// each comparison run keeps its own in memory.
let single: Checkpoints | null = null;
try {
  if (topic && framework === "langgraph") {
    single = checkpointsFor(config.databaseUrl, values.thread);
  }
} catch (error) {
  fail((error as Error).message);
}
const checkpoints = () => single ?? checkpointsFor(null);
// One run prints its progress; the comparison prints a row per run instead.
const progress = (line: string) => {
  if (topic) stdout.write(`  ${line}\n`);
};
const apiKey: string =
  config.anthropicApiKey ?? fail("pnpm frameworks needs ANTHROPIC_API_KEY.");
const embedder = getEmbedder();

/** Each framework's run of a topic. */
const runs: Record<Framework, Run> = {
  langgraph: async (subject) => {
    const { setup, thread, checkpointer } = checkpoints();
    progress(`thread ${thread}`);
    await setup();
    return runLangGraph({
      topic: subject,
      thread,
      model: anthropicModel(MODEL, apiKey),
      modelId: MODEL,
      embedder,
      checkpointer,
    });
  },
  claude: async (subject) => {
    const result = await runClaude({
      topic: subject,
      model: MODEL,
      embedder,
      log: (tool) => progress(`· ${tool}`),
    });
    progress(`The PreToolUse hook counted ${result.hookCalls} tool calls.`);
    return result;
  },
  openai: (subject) =>
    runOpenAI({
      topic: subject,
      model: anthropicAgentModel(MODEL, apiKey),
      modelId: MODEL,
      embedder,
    }),
};

if (!topic) {
  const chosen = only ? { [only]: runs[only] } : runs;
  const names = Object.keys(chosen);
  stdout.write(
    `Comparing ${names.join(", ")} on ${topics.length} topics: ${names.length * topics.length} runs.\n\n`,
  );
  const { rows, unsaved } = await runComparison(
    chosen,
    topics,
    COMPARISON_DIR,
    (row) => stdout.write(`${formatRow(row)}\n`),
  );
  stdout.write(
    `\n${frameworkTotals(rows).map(formatTotals).join("\n")}\n\nEach run's report, and the table in comparison.md, are in ${COMPARISON_DIR}/.\n`,
  );
  for (const reason of unsaved) stderr.write(`${reason}\n`);
  // The knowledge search keeps its database connection open, as in the other commands.
  process.exit(rows.every((row) => row.ok) && unsaved.length === 0 ? 0 : 1);
}

let failed = false;
stdout.write(`\n${framework} · ${topic.id}\n`);
try {
  const result = await runs[framework](topic);
  stdout.write(
    `\n${result.report ?? "(no report)"}\n\nFindings:\n${listFindings(result.findings) || "None."}\n`,
  );
  stdout.write(
    `\n${result.model} · ${result.steps} steps · ${result.toolCalls.length} tool calls · ${money(result.dollars)} · ${seconds(result.milliseconds)}\n`,
  );
} catch (error) {
  failed = true;
  stderr.write(`The ${framework} run failed: ${(error as Error).message}\n`);
} finally {
  await single?.close();
}
// The knowledge search keeps its database connection open, as in the other commands.
process.exit(failed ? 1 : 0);
