/**
 * A rule from one sentence, in the terminal: `pnpm rule "<sentence>" [--approve]`.
 *
 * The model on the `generate` route writes the sentence as one rule in the rule language
 * for the customer CUSTOMER names (`src/lib/rule-proposal.ts`): at most 2 calls, the
 * second only to correct a refused answer. Prints the rule and what it would change on
 * the 100 newest stored records of its kind (from the database DATABASE_URL names, or
 * `.data/pg`), changing none. With --approve, appends it to the customer's rules file,
 * which the app reads the next time it starts. It spends ANTHROPIC_API_KEY credit: see
 * docs/commands.md.
 */
import { argv, stderr, stdout } from "node:process";

import { config } from "../src/lib/config.ts";
import {
  approve,
  dryRun,
  formatDryRun,
  PROPOSAL_TENANT,
  proposeRule,
  ruleOptions,
} from "../src/lib/rule-proposal.ts";
import { modelFor } from "../src/lib/routing.ts";
import { withTrace } from "../src/lib/tracing.ts";

function fail(message: string): never {
  stderr.write(`${message}\n`);
  process.exit(1);
}

let options;
try {
  options = ruleOptions(argv.slice(2));
} catch (error) {
  const issues = (error as { issues?: { message: string }[] }).issues;
  fail(
    issues?.map((issue) => issue.message).join("\n") ??
      (error as Error).message,
  );
}
if (!config.anthropicApiKey) {
  fail("pnpm rule needs ANTHROPIC_API_KEY (in .env.local).");
}

const { sentence } = options;
try {
  const proposal = await withTrace(
    { tenant: PROPOSAL_TENANT, name: "rule/propose", prompt: sentence },
    () => proposeRule(sentence, modelFor("generate")),
  );
  stdout.write(`The proposed rule:\n\n${proposal.text}\n`);
  stdout.write(`${formatDryRun(await dryRun(proposal.rule))}\n`);
  if (options.approve) {
    const { file, count } = approve(proposal);
    stdout.write(
      `\nAppended to ${file}, which now has ${count} rules: it applies the next time WorkBot starts.\n`,
    );
  } else {
    stdout.write("\nNothing written: add --approve to append it.\n");
  }
} catch (error) {
  fail(`pnpm rule failed: ${(error as Error).message}`);
}
// The database pool stays open: end the process, as the other commands do.
process.exit(0);
