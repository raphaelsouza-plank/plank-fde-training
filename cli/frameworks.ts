/**
 * Runs the researcher on the agent frameworks: `pnpm frameworks --topic <id>
 * [--only langgraph|claude|openai] [--thread <id>]`, one framework a run, LangGraph
 * without --only.
 *
 * Researches one topic from content/eval/topics.json on claude-haiku-5-5 and prints,
 * for each framework, the report, its findings with their sources, and the run's steps,
 * tool calls, dollars (costOf) and time. Every model call spends ANTHROPIC_API_KEY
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
  listFindings,
  readTopics,
  type ResearchResult,
} from "../src/lib/frameworks/researcher.ts";
import { ANTHROPIC_MODELS } from "../src/lib/providers.ts";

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
const topic = topics.find((entry) => entry.id === values.topic);
if (!topic) {
  fail(
    `${values.topic === undefined ? "Give --topic" : `Unknown topic "${values.topic}"`}. The topics: ${topics.map((entry) => entry.id).join(", ")}.`,
  );
}
// One framework a run, so one command spends one run's credit: LangGraph by default.
const frameworks: readonly Framework[] = [
  (values.only as Framework | undefined) ?? "langgraph",
];
if (values.thread !== undefined && !frameworks.includes("langgraph")) {
  fail("--thread resumes a LangGraph run: use it with --only langgraph.");
}
// Only LangGraph checkpoints; built here so a bad --thread stops before any model call.
let checkpoints: Checkpoints | null = null;
try {
  if (frameworks.includes("langgraph")) {
    checkpoints = checkpointsFor(config.databaseUrl, values.thread);
  }
} catch (error) {
  fail((error as Error).message);
}
const apiKey = config.anthropicApiKey;
if (!apiKey) fail("pnpm frameworks needs ANTHROPIC_API_KEY.");
const embedder = getEmbedder();

/** Each framework's run of the topic. */
const runs: Record<Framework, () => Promise<ResearchResult>> = {
  langgraph: async () => {
    const { setup, thread, checkpointer } = checkpoints!;
    stdout.write(`  thread ${thread}\n`);
    await setup();
    return runLangGraph({
      topic,
      thread,
      model: anthropicModel(MODEL, apiKey),
      modelId: MODEL,
      embedder,
      checkpointer,
    });
  },
  claude: async () => {
    const result = await runClaude({
      topic,
      model: MODEL,
      embedder,
      log: (tool) => stdout.write(`  · ${tool}\n`),
    });
    stdout.write(
      `  The PreToolUse hook counted ${result.hookCalls} tool calls.\n`,
    );
    return result;
  },
  openai: () =>
    runOpenAI({
      topic,
      model: anthropicAgentModel(MODEL, apiKey),
      modelId: MODEL,
      embedder,
    }),
};

let failed = false;
try {
  for (const framework of frameworks) {
    stdout.write(`\n${framework} · ${topic.id}\n`);
    try {
      const result = await runs[framework]();
      stdout.write(
        `\n${result.report ?? "(no report)"}\n\nFindings:\n${listFindings(result.findings) || "None."}\n`,
      );
      const dollars =
        result.dollars === null ? "no price" : `$${result.dollars.toFixed(4)}`;
      stdout.write(
        `\n${result.model} · ${result.steps} steps · ${result.toolCalls.length} tool calls · ${dollars} · ${(result.milliseconds / 1000).toFixed(1)} s\n`,
      );
    } catch (error) {
      failed = true;
      stderr.write(
        `The ${framework} run failed: ${(error as Error).message}\n`,
      );
    }
  }
} finally {
  await checkpoints?.close();
}
// The knowledge search keeps its database connection open, as in the other commands.
process.exit(failed ? 1 : 0);
