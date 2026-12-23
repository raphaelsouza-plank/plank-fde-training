/**
 * One agent against the analyst and its specialists: `pnpm compare:agents`.
 *
 * Asks the 19 golden answer cases (content/eval/golden.json, kind "answer") three ways:
 * the analyst on the large model with its two specialists on the small one, one agent on
 * the large model, and one agent on the small model. The eval's judge scores each report
 * against the case's criteria. Each result prints as it is scored, then one Markdown
 * table (the judge's mean, its detectable change, dollars and seconds a question) and the
 * winner by the rule in `decide`.
 *
 * A run makes 57 investigations and 57 judge calls with ANTHROPIC_API_KEY, which spends
 * that key's credit: each investigation is held to COMPARISON_DOLLARS.
 */
import { readFileSync } from "node:fs";
import { stderr, stdout } from "node:process";

import {
  compareAgents,
  decide,
  formatTable,
  summarize,
} from "../src/lib/compare-agents.ts";
import { config } from "../src/lib/config.ts";
import { GOLDEN_FILE, parseGolden } from "../src/lib/eval.ts";
import { investigate, investigateAlone } from "../src/lib/investigate.ts";
import { modelFor, modelOf } from "../src/lib/routing.ts";

/** Dollars an investigation (the analyst, or the one agent) may spend in this comparison. */
const COMPARISON_DOLLARS = 0.2;

if (!config.anthropicApiKey) {
  stderr.write("compare:agents needs ANTHROPIC_API_KEY in .env.local.\n");
  process.exit(1);
}

const cases = parseGolden(readFileSync(GOLDEN_FILE, "utf8")).filter(
  (golden) => golden.kind === "answer",
);
const large = modelOf("anthropic/large");
const small = modelOf("anthropic/small");

stdout.write(
  `Comparing 3 designs on ${cases.length} answer cases, judged by the judge task's model.\n\n`,
);

const results = await compareAgents(
  cases,
  {
    delegation: async (question) => {
      const run = await investigate(
        question,
        { analyst: large, specialist: small },
        { limits: { analyst: { dollars: COMPARISON_DOLLARS } } },
      );
      return { report: run.report, dollars: run.total };
    },
    "alone-large": async (question) => {
      const run = await investigateAlone(question, large, {
        limits: { dollars: COMPARISON_DOLLARS },
      });
      return { report: run.report, dollars: run.total };
    },
    "alone-small": async (question) => {
      const run = await investigateAlone(question, small, {
        limits: { dollars: COMPARISON_DOLLARS },
      });
      return { report: run.report, dollars: run.total };
    },
  },
  modelFor("judge"),
  (result) =>
    stdout.write(
      `${result.id} | ${result.design} | ${result.score.toFixed(2)} | ${result.dollars.toFixed(4)} dollars | ${result.seconds.toFixed(1)} s | ${result.reason}\n`,
    ),
);

const summaries = summarize(results);
stdout.write(`\n${formatTable(summaries, decide(summaries))}\n`);
process.exit(0);
