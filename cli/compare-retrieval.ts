/**
 * Compares two ways to answer from the knowledge base: `pnpm compare:retrieval`.
 *
 * Asks the 10 questions in `src/lib/compare-retrieval.ts` twice, on claude-haiku-5-5:
 * once from the 5 best chunks pasted into a single call, once by the investigation agent
 * exploring with the knowledge tools. Each pair prints as it is graded, with both
 * answers' token counts, then the list: each question one approach got wrong, the token
 * ratio and whether the run confirms the expected trade. `--save` also writes the list
 * to docs/retrieval-comparison.md.
 *
 * Every run makes 10 calls plus 10 investigations with ANTHROPIC_API_KEY, which spends
 * that key's credit; each investigation is capped at 0.10 dollars. With VOYAGE_API_KEY,
 * `find` searches by meaning; without it, by words.
 */
import { writeFileSync } from "node:fs";
import { stderr, stdout } from "node:process";
import { parseArgs } from "node:util";

import {
  answerFromTopFive,
  answerWithAgent,
  compareRetrieval,
  COMPARISON_MODEL,
  COMPARISON_ROUTE,
  formatPair,
  formatReport,
  formatSummary,
  RETRIEVAL_QUESTIONS,
} from "../src/lib/compare-retrieval.ts";
import { config } from "../src/lib/config.ts";
import { getEmbedder } from "../src/lib/embeddings.ts";
import { modelOf } from "../src/lib/routing.ts";

import { asOperator } from "../src/lib/tool.ts";

// The person at the keyboard holds the deployment's keys: every tool runs as an admin.
asOperator();

const REPORT_PATH = "docs/retrieval-comparison.md";

let save: boolean;
try {
  ({
    values: { save },
  } = parseArgs({
    options: { save: { type: "boolean", default: false } },
    strict: true,
  }));
} catch (error) {
  stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n` +
      "Usage: pnpm compare:retrieval [--save]\n",
  );
  process.exit(1);
}
if (!config.anthropicApiKey) {
  stderr.write("compare:retrieval needs ANTHROPIC_API_KEY in .env.local.\n");
  process.exit(1);
}

// Through the route table, but by route, not task: it compares on one model on purpose.
const model = modelOf(COMPARISON_ROUTE);
const embedder = getEmbedder();

stdout.write(
  `Comparing top-5 chunks with the investigation agent on ${COMPARISON_MODEL}, ` +
    `${RETRIEVAL_QUESTIONS.length} questions; find searches by ` +
    `${embedder ? "meaning" : "words (no VOYAGE_API_KEY)"}.\n\n`,
);

const pairs = await compareRetrieval(
  RETRIEVAL_QUESTIONS,
  {
    topFive: (question) => answerFromTopFive(question, model, embedder),
    agent: (question) => answerWithAgent(question, model),
  },
  (pair, index) => stdout.write(`${formatPair(pair, index)}\n\n`),
);

stdout.write(`${formatSummary(pairs)}\n`);
if (save) {
  writeFileSync(
    REPORT_PATH,
    formatReport(pairs, new Date().toISOString().slice(0, 10)),
  );
  stdout.write(`\nSaved the list to ${REPORT_PATH}.\n`);
}
process.exit(0);
