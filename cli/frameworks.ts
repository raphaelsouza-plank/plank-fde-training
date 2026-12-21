/**
 * Runs the researcher on an agent framework: `pnpm frameworks [--only langgraph]
 * --topic <id> [--thread <id>]`.
 *
 * Researches one topic from content/eval/topics.json on claude-haiku-5-5 and prints the
 * report, its findings with their sources, and the run's steps, tool calls, dollars
 * (costOf) and time. Each model call spends ANTHROPIC_API_KEY credit, 10 calls a run at
 * most. With VOYAGE_API_KEY, search goes by meaning; without it, by words.
 *
 * Every node is checkpointed: to Postgres when DATABASE_URL is a postgres:// URL, in
 * memory otherwise. With Postgres, kill a run and start it again with the same --topic
 * and the --thread it printed, and it continues from the last node saved.
 */
import { stderr, stdout } from "node:process";
import { parseArgs } from "node:util";

import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";

import { config } from "../src/lib/config.ts";
import { getEmbedder } from "../src/lib/embeddings.ts";
import {
  anthropicModel,
  checkpointerFor,
  runLangGraph,
  threadFor,
} from "../src/lib/frameworks/langgraph.ts";
import { readTopics } from "../src/lib/frameworks/researcher.ts";
import { ANTHROPIC_MODELS } from "../src/lib/providers.ts";

/** The frameworks this command runs; --only picks one. */
const FRAMEWORKS = ["langgraph"] as const;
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
let thread: string;
try {
  thread = threadFor(values.thread, config.databaseUrl);
} catch (error) {
  fail((error as Error).message);
}
const apiKey = config.anthropicApiKey;
if (!apiKey) fail("pnpm frameworks needs ANTHROPIC_API_KEY.");

stdout.write(`langgraph · ${topic.id} · thread ${thread}\n`);
const checkpointer = checkpointerFor(config.databaseUrl);
try {
  const result = await runLangGraph({
    topic,
    thread,
    model: anthropicModel(MODEL, apiKey),
    modelId: MODEL,
    embedder: getEmbedder(),
    checkpointer,
  });
  stdout.write(`\n${result.report ?? "(no report)"}\n\nFindings:\n`);
  for (const [index, finding] of result.findings.entries()) {
    stdout.write(`${index + 1}. ${finding.text} (${finding.source})\n`);
  }
  const dollars =
    result.dollars === null ? "no price" : `$${result.dollars.toFixed(4)}`;
  stdout.write(
    `\n${result.model} · ${result.steps} steps · ${result.toolCalls.length} tool calls · ${dollars} · ${(result.milliseconds / 1000).toFixed(1)} s\n`,
  );
} catch (error) {
  fail(`The run failed: ${(error as Error).message}`);
} finally {
  // Closes the Postgres pool, so the process can exit.
  if (checkpointer instanceof PostgresSaver) await checkpointer.end();
}
