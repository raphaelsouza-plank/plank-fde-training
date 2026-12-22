/**
 * The judge's calibration in the terminal: `pnpm eval:calibrate [--collect n]`.
 *
 * With `--collect n` (1 to 30), answers n golden cases on the chat's route with
 * `workbot/system@1`, taking the kinds in turn, and writes them to
 * `content/eval/labels.json` with an empty `human` field, for a person to score each
 * from 0 to 1 against its criteria, with a note where the score is not 1. It refuses to
 * overwrite that file. Without it, checks every label, then has the judge task's model
 * score the same replies, prints a row per reply with both scores, and ends with
 * "Agreement k of n": the replies where the judge was within 0.25 of the person, and its
 * average offset. Every call is traced under the tenant `eval`. It spends
 * ANTHROPIC_API_KEY credit: see docs/commands.md.
 */
import { readFile } from "node:fs/promises";
import { argv, stderr, stdout } from "node:process";

import { terminalText } from "../src/lib/chat-commands.ts";
import { config } from "../src/lib/config.ts";
import {
  EVAL_TENANT,
  GOLDEN_FILE,
  JUDGE_LABEL,
  parseGolden,
  promptText,
} from "../src/lib/eval.ts";
import {
  agreement,
  CALIBRATION_HEADER,
  calibrate,
  calibrateOptions,
  calibrationRow,
  collect,
  LABELS_FILE,
  parseLabels,
  pickCases,
  refuseExisting,
  writeLabels,
} from "../src/lib/eval-calibrate.ts";
import { modelFor, modelIdFor } from "../src/lib/routing.ts";
import { withTrace } from "../src/lib/tracing.ts";

function fail(message: string): never {
  stderr.write(`${message}\n`);
  process.exit(1);
}

try {
  const options = calibrateOptions(argv.slice(2));
  if (!config.anthropicApiKey) {
    fail("pnpm eval:calibrate needs ANTHROPIC_API_KEY (in .env.local).");
  }
  const golden = parseGolden(await readFile(GOLDEN_FILE, "utf8"));
  if (options.collect !== null) {
    const cases = pickCases(golden, options.collect);
    // Before the first call, so a file a person may have scored never costs a run.
    await refuseExisting();
    const prompt = await promptText({ version: 1, label: "workbot/system@1" });
    const trace = {
      tenant: EVAL_TENANT,
      name: "eval/calibrate",
      prompt: prompt.label,
    };
    const labels = await withTrace(trace, () =>
      collect(cases, prompt.text, modelFor("chat")),
    );
    await writeLabels(labels);
    stdout.write(
      `Wrote ${labels.length} replies from ${modelIdFor("chat")} to ${LABELS_FILE}. ` +
        "Score each one's human field from 0 to 1 against its criteria, with a note " +
        "where it isn't 1, then run pnpm eval:calibrate.\n",
    );
  } else {
    const text = await readFile(LABELS_FILE, "utf8").catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return fail(
        `There is no ${LABELS_FILE} yet: run pnpm eval:calibrate --collect 20 first.`,
      );
    });
    // Every label is checked before the first judge call.
    const scored = parseLabels(text, golden);
    const trace = {
      tenant: EVAL_TENANT,
      name: JUDGE_LABEL,
      prompt: "calibrate",
    };
    stdout.write(
      `${scored.length} replies, judged by ${modelIdFor("judge")}.\n\n${CALIBRATION_HEADER}\n`,
    );
    const clean = terminalText();
    const results = await withTrace(trace, () =>
      calibrate(scored, modelFor("judge"), (result) =>
        stdout.write(`${clean(calibrationRow(result))}\n`),
      ),
    );
    stdout.write(`\n${agreement(results)}\n`);
  }
} catch (error) {
  fail((error as Error).message);
}
process.exit(0);
