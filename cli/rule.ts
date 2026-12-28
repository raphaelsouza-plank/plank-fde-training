/**
 * A rule from one sentence, in the terminal: `pnpm rule "<sentence>" [--approve]`.
 *
 * The model on the `generate` route writes the sentence as one rule in the rule language
 * for the customer CUSTOMER names (`src/lib/rule-proposal.ts`): at most 2 calls, the
 * second only to correct a refused answer. Prints the rule and what it would change on
 * up to 100 stored records of its kind (from the database DATABASE_URL names, or
 * `.data/pg`), changing none. With --approve, it then asks "Append this rule?" and, on a
 * y or yes, appends the rule it showed to the customer's rules file, which the app reads
 * the next time it starts. It spends ANTHROPIC_API_KEY credit: see
 * docs/commands.md.
 */
import { argv, stderr, stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";

import { config } from "../src/lib/config.ts";
import {
  approve,
  dryRun,
  formatDryRun,
  isYes,
  PROPOSAL_TENANT,
  proposalModel,
  proposeRule,
  ruleOptions,
} from "../src/lib/rule-proposal.ts";
import { withTrace } from "../src/lib/tracing.ts";

function fail(message: string): never {
  stderr.write(`${message}\n`);
  process.exit(1);
}

let options;
try {
  options = ruleOptions(argv.slice(2));
} catch (error) {
  fail((error as Error).message);
}
if (!config.anthropicApiKey) {
  fail("pnpm rule needs ANTHROPIC_API_KEY (in .env.local).");
}

const { sentence } = options;
try {
  const proposal = await withTrace(
    { tenant: PROPOSAL_TENANT, name: "rule/propose", prompt: sentence },
    () => proposeRule(sentence, proposalModel()),
  );
  stdout.write(`The proposed rule:\n\n${proposal.text}\n`);
  stdout.write(`${formatDryRun(await dryRun(proposal.rule))}\n`);
  if (!options.approve) {
    stdout.write("\nNothing written: add --approve to append it.\n");
  } else {
    // The person reads the rule and its dry run above before anything is written.
    const prompt = createInterface({ input: stdin, output: stdout });
    const answer = await prompt.question(
      `\nAppend this rule to content/customers/${config.customer}.rules? [y/N] `,
    );
    prompt.close();
    if (!isYes(answer)) {
      stdout.write("Nothing written.\n");
    } else {
      const { file, count } = approve(proposal);
      stdout.write(
        `Appended to ${file}, which now has ${count} rules: it applies the next time WorkBot starts.\n`,
      );
    }
  }
} catch (error) {
  fail(`pnpm rule failed: ${(error as Error).message}`);
}
// The database pool stays open: end the process, as the other commands do.
process.exit(0);
