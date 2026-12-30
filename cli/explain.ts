/**
 * The explainer in the terminal: `pnpm explain "<question>"`.
 *
 * The researcher, the writer and the editor answer the question from the company
 * policies. Each tool call and handoff prints, dimmed, as it happens, then the editor's
 * verdict, the reply and what the run spent. The SDK runs on this machine's Claude Code
 * sign-in, not ANTHROPIC_API_KEY, so it spends that subscription's usage; it is for local
 * use only. The script starts Node with `--conditions=react-server`, so the server-only
 * modules (config, the policies) load.
 */
import { stderr, stdout } from "node:process";

import { terminalText } from "../src/lib/chat-commands.ts";
import {
  explain,
  ExplainerError,
  formatExplanation,
  formatTraceEntry,
} from "../src/lib/explainer.ts";

import { asOperator } from "../src/lib/tool.ts";

// The person at the keyboard holds the deployment's keys: every tool runs as an admin.
asOperator();

const DIM = "\u001b[2m";
const UNDIM = "\u001b[22m";

// A flag such as --help is a mistake, not a question: a question would start a paid run.
const args = process.argv.slice(2);
const question = args.join(" ").trim();
if (!question || args.some((arg) => arg.startsWith("--"))) {
  stderr.write('Usage: pnpm explain "<question>"\n');
  process.exit(1);
}

const clean = terminalText();
try {
  const explanation = await explain(question, {
    // Cleaned like the reply: names in the trace come from the model.
    trace: (entry) =>
      stdout.write(
        `${DIM}${terminalText()(formatTraceEntry(entry))}${UNDIM}\n`,
      ),
  });
  stdout.write(`\n${clean(formatExplanation(explanation))}\n`);
} catch (error) {
  if (!(error instanceof ExplainerError)) throw error;
  stderr.write(
    `\n${error.message} (${error.totals.turns} turns, $${error.totals.cost.toFixed(4)} of subscription usage)\n`,
  );
  process.exit(1);
}
