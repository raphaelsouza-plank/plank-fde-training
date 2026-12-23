import "server-only";

import { readFileSync } from "node:fs";

import { z } from "zod";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for the scripts.
import type { AgentToolCall } from "../agent.ts";
import { customer } from "../customer.ts";
import type { Finding } from "../investigate.ts";
import {
  costOf,
  flatUsage,
  priceOf,
  runTool,
  type CallUsage,
  type Usage,
} from "../providers.ts";
import type { Tool } from "../tool.ts";
import { documentAt, type Notebook } from "./tools.ts";

/**
 * The researcher every agent framework runs: the same instructions, the same step limit
 * and the same result, so their reports, costs and times compare side by side. The
 * questions they research are the topics in `content/eval/topics.json`.
 */

/** Model calls a run makes at most, whatever the framework. */
export const MAX_STEPS = 10;

/** Output tokens a model call may write at most, the same for every framework. */
export const MAX_OUTPUT_TOKENS = 4_000;

export const RESEARCHER_INSTRUCTIONS = `You are ${customer.assistant}'s researcher. You answer one question from ${customer.name}'s knowledge base, and only from the documents you read.

1. Search with search, using the question's words.
2. Read the addresses that look right with read_url.
3. Save each fact that answers part of the question with save_finding: one fact per call, in plain words, with the document's title (the heading read_url shows) as its source.
4. Write the report with write_report: a few sentences that answer the question, naming each document's title as the source of what it says, and what the documents don't say. Then stop.

You have at most ${MAX_STEPS} steps. Never guess: if the documents don't cover something, say so.`;

/** One tool call as it ran. */
export type ResearchToolCall = Omit<AgentToolCall, "id">;

/**
 * Runs the tool `name` of `tools` through `runTool` and records the call in
 * `toolCalls`, so every framework records its calls the same way. A failure comes back
 * as an error result, as from `runTool`.
 */
export async function runResearchTool(
  tools: readonly Tool[],
  name: string,
  input: Record<string, unknown>,
  toolCalls: ResearchToolCall[],
) {
  const ran = await runTool(tools, name, input);
  toolCalls.push({ name, input, result: ran.result, failed: ran.isError });
  return ran;
}

/** Two calls' tokens added up, the cache included. */
export function addUsage(left: CallUsage, right: CallUsage): CallUsage {
  const add = (a?: number, b?: number) => (a ?? 0) + (b ?? 0);
  return {
    inputTokens: add(left.inputTokens, right.inputTokens),
    outputTokens: add(left.outputTokens, right.outputTokens),
    inputTokenDetails: {
      cacheReadTokens: add(
        left.inputTokenDetails?.cacheReadTokens,
        right.inputTokenDetails?.cacheReadTokens,
      ),
      cacheWriteTokens: add(
        left.inputTokenDetails?.cacheWriteTokens,
        right.inputTokenDetails?.cacheWriteTokens,
      ),
    },
  };
}

/** What every framework's run returns. */
export type ResearchResult = {
  model: string;
  /** The report write_report saved, or null when the run ended without one. */
  report: string | null;
  findings: Finding[];
  toolCalls: ResearchToolCall[];
  /** Model calls made, at most MAX_STEPS. */
  steps: number;
  /** The run's tokens, every model call summed. */
  usage: Usage;
  /** From costOf at the model's price; null when ANTHROPIC_MODELS has no price for it. */
  dollars: number | null;
  milliseconds: number;
};

/**
 * A framework's run as a ResearchResult: the notebook's report and findings, and the
 * dollars priced here with costOf, never taken from the framework. Throws when the run
 * made more than MAX_STEPS model calls.
 */
export function researchResult(run: {
  model: string;
  notebook: Notebook;
  toolCalls: ResearchToolCall[];
  steps: number;
  usage: CallUsage;
  milliseconds: number;
}): ResearchResult {
  if (!Number.isInteger(run.steps) || run.steps < 0 || run.steps > MAX_STEPS) {
    throw new Error(
      `A run makes 0 to ${MAX_STEPS} model calls; this one reports ${run.steps}.`,
    );
  }
  return {
    model: run.model,
    report: run.notebook.report,
    findings: [...run.notebook.findings],
    toolCalls: run.toolCalls,
    steps: run.steps,
    usage: flatUsage(run.usage),
    dollars: priceOf(run.model) ? costOf(run.model, run.usage) : null,
    milliseconds: run.milliseconds,
  };
}

/** One numbered line per finding, each with its source: `1. … (Refunds)`. */
export function listFindings(findings: Finding[]): string {
  return findings
    .map(
      (finding, index) => `${index + 1}. ${finding.text} (${finding.source})`,
    )
    .join("\n");
}

/** The research questions, from the repository's root. */
const TOPICS_FILE = "content/eval/topics.json";

/** Markdown emphasis left out and line breaks as spaces, so a fact matches the text a reader sees. */
const plain = (text: string) => text.replace(/\*+/g, "").replace(/\s+/g, " ");

/**
 * One research question, with the documents that answer it and facts quoted from them;
 * each source must exist and each fact must be in one of them, so every topic is one
 * the knowledge base answers.
 */
const TopicSchema = z
  .strictObject({
    id: z.string().regex(/^[a-z0-9-]+$/),
    question: z.string().trim().min(1),
    sources: z.array(z.string()).min(1),
    facts: z.array(z.string().trim().min(1)).min(1),
  })
  .superRefine((topic, context) => {
    const documents = topic.sources.map((source) => {
      const document = documentAt(source);
      if (!document) {
        context.addIssue({
          code: "custom",
          message: `${topic.id}: there is no document at "${source}".`,
        });
      }
      return document ? plain(document.body) : "";
    });
    for (const fact of topic.facts) {
      if (!documents.some((body) => body.includes(fact))) {
        context.addIssue({
          code: "custom",
          message: `${topic.id}: no source says "${fact}".`,
        });
      }
    }
  });
export type Topic = z.infer<typeof TopicSchema>;

/** The topics in TOPICS_FILE, or `text` when given; throws on any that doesn't fit. */
export function readTopics(
  text: string = readFileSync(TOPICS_FILE, "utf8"),
): Topic[] {
  const topics = z.array(TopicSchema).min(1).safeParse(JSON.parse(text));
  if (!topics.success) {
    throw new Error(
      `${TOPICS_FILE} doesn't fit:\n${z.prettifyError(topics.error)}`,
    );
  }
  return topics.data;
}
