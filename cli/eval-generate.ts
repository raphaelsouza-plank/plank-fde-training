/**
 * Candidate eval cases in the terminal: `pnpm eval:generate --task chat|triage|extract
 * --count n` (1 to 30).
 *
 * Writes `count` candidates on the small model into `content/eval/candidates/`, which
 * git ignores, for a person to review before keeping any: for the chat, one answer case
 * per document the web chat reads (faq and policies, in path order); for triage, one
 * message per recent request with a body, labelled with the teams and priorities in
 * turn (it reads the requests from the database DATABASE_URL names, or `.data/pg`); for
 * extraction, invoices, emails, letters and job postings in turn, each with its record.
 * One call a candidate, one after another. It spends ANTHROPIC_API_KEY credit: see
 * docs/commands.md.
 */
import { argv, stderr, stdout } from "node:process";

import { config } from "../src/lib/config.ts";
import { EVAL_TENANT } from "../src/lib/eval.ts";
import {
  chatCandidates,
  customerDocuments,
  documentCandidates,
  generateOptions,
  recentRequests,
  triageCandidates,
  writeCandidates,
} from "../src/lib/eval-generate.ts";
import { modelOf } from "../src/lib/routing.ts";
import { withTrace } from "../src/lib/tracing.ts";

function fail(message: string): never {
  stderr.write(`${message}\n`);
  process.exit(1);
}

let options;
try {
  options = generateOptions(argv.slice(2));
} catch (error) {
  fail((error as Error).message);
}
if (!config.anthropicApiKey) {
  fail("pnpm eval:generate needs ANTHROPIC_API_KEY (in .env.local).");
}

// The small model, by the decision that made this command: cheap enough to write many.
const model = modelOf("anthropic/small");
const { task, count } = options;
const trace = { tenant: EVAL_TENANT, name: "eval/generate", prompt: task };
try {
  // Seeds first (they throw when there are too few), then one call a candidate.
  const { cases, files = [] } = await withTrace(
    trace,
    async (): Promise<{
      cases: unknown[];
      files?: { file: string; text: string }[];
    }> => {
      if (task === "chat") {
        return { cases: await chatCandidates(customerDocuments(count), model) };
      }
      if (task === "triage") {
        return {
          cases: await triageCandidates(await recentRequests(count), model),
        };
      }
      return documentCandidates(count, model);
    },
  );
  const path = await writeCandidates(task, cases, files);
  stdout.write(
    `Wrote ${count} ${task} candidate(s) to ${path}: review each before keeping it.\n`,
  );
} catch (error) {
  fail(`pnpm eval:generate failed: ${(error as Error).message}`);
}
// The database pool stays open: end the process, as the other commands do.
process.exit(0);
