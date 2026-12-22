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
  let path: string;
  if (task === "chat") {
    const documents = customerDocuments().slice(0, count);
    if (documents.length < count) {
      fail(`Only ${documents.length} documents can seed chat cases.`);
    }
    path = await writeCandidates(
      task,
      await withTrace(trace, () => chatCandidates(documents, model)),
    );
  } else if (task === "triage") {
    const requests = await recentRequests(count);
    path = await writeCandidates(
      task,
      await withTrace(trace, () => triageCandidates(requests, model)),
    );
  } else {
    const documents = await withTrace(trace, () =>
      documentCandidates(count, model),
    );
    path = await writeCandidates(
      task,
      documents.map((d) => d.expected),
      documents.map((d) => ({ file: d.expected.file, text: d.text })),
    );
  }
  stdout.write(
    `Wrote ${count} ${task} candidate(s) to ${path}: review each before keeping it.\n`,
  );
} catch (error) {
  fail(`pnpm eval:generate failed: ${(error as Error).message}`);
}
// The database pool stays open: end the process, as the other commands do.
process.exit(0);
