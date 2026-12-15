/**
 * A browser agent in the terminal: `pnpm browse --start <url> "<task>" [--steps n]`.
 *
 * Drives a real, headless browser (`chromeBrowser`, held to the start site and public
 * addresses) one action at a time, printing each action and its reason as it happens,
 * then the answer, the reason it gave up, or "Stopped after N steps". Each step is one
 * claude-haiku-5-5 call with a screenshot on ANTHROPIC_API_KEY, which spends that key's
 * credit: 15 steps at most unless --steps says otherwise. Run it on sites you may
 * automate, in a sandbox, never against production systems.
 */
import { stderr, stdout } from "node:process";

import { createAnthropic } from "@ai-sdk/anthropic";
import { z } from "zod";

import { browse, BROWSE_MAX_STEPS, describeAction } from "../src/lib/browse.ts";
import { BrowserError, chromeBrowser } from "../src/lib/browser-agent.ts";
import { terminalText } from "../src/lib/chat-commands.ts";
import { config } from "../src/lib/config.ts";

/** The model that looks and acts: the small one, since every step sends an image. */
const BROWSE_MODEL = "claude-haiku-5-5";
/** Steps a run may be given at most, so a typo can't run up a long bill. */
const MAX_STEPS = 50;

const DIM = "\u001b[2m";
const UNDIM = "\u001b[22m";
const USAGE = 'Usage: pnpm browse --start <url> "<task>" [--steps n]\n';

const ArgsSchema = z.object({
  start: z.url({ protocol: /^(https?|file)$/ }),
  task: z.string().trim().min(1),
  steps: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_STEPS)
    .default(BROWSE_MAX_STEPS),
});

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
}

const args = process.argv.slice(2);
const flagValues = new Set(
  ["--start", "--steps"]
    .map((name) => args.indexOf(name) + 1)
    .filter((at) => at > 0),
);
const parsed = ArgsSchema.safeParse({
  start: option(args, "--start"),
  steps: option(args, "--steps"),
  task: args
    .filter((arg, index) => !arg.startsWith("--") && !flagValues.has(index))
    .join(" "),
});
if (!parsed.success) {
  stderr.write(
    `${USAGE}${parsed.error.issues.map((issue) => `  ${issue.path.join(".")}: ${issue.message}`).join("\n")}\n`,
  );
  process.exit(1);
}
if (!config.anthropicApiKey) {
  stderr.write("pnpm browse needs ANTHROPIC_API_KEY in .env.local.\n");
  process.exit(1);
}

const { start, task, steps } = parsed.data;
// Page text reaches the terminal through the model's answers: cleaned like a chat reply.
const clean = terminalText();
const model = createAnthropic({ apiKey: config.anthropicApiKey })(BROWSE_MODEL);
let browser;
try {
  browser = await chromeBrowser(start);
} catch (error) {
  if (!(error instanceof BrowserError)) throw error;
  stderr.write(`${error.message}\n`);
  process.exit(1);
}

try {
  stdout.write(
    `Browsing from ${start}, ${steps} steps at most, on ${BROWSE_MODEL}.\n\n`,
  );
  const result = await browse(task, start, model, browser, {
    maxSteps: steps,
    on: {
      step: (step) =>
        stdout.write(
          `${DIM}${step.step}. ${clean(describeAction(step.action))} → ${clean(step.outcome)}${UNDIM}\n`,
        ),
    },
  });
  const label = { done: "Done", gave_up: "Gave up", stopped: "Stopped" }[
    result.status
  ];
  stdout.write(
    `\n${label}: ${clean(result.text)}\n${result.steps.length} steps, ` +
      `${result.tokens.input.toLocaleString("en-US")} tokens in, ` +
      `${result.tokens.output.toLocaleString("en-US")} out.\n`,
  );
} finally {
  await browser.close();
}
process.exit(0);
