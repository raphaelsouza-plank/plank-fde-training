import "server-only";

import { access, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import type { LanguageModel } from "ai";
import { z } from "zod";

import {
  answer,
  GoldenSchema,
  judge,
  KINDS,
  normal,
  runsSchema,
  stats,
  type Golden,
  type Verdict,
} from "./eval.ts";
import { EvalError, parseCases } from "./eval-cases.ts";
import { cell } from "./eval-suite.ts";

/**
 * The judge's calibration: chat replies a person scored, which the judge then scores
 * blind, to show how often the two agree. The labels file is the only place a person's
 * scores live; the judge reads the reply and the case's criteria from golden.json, never
 * the label's score or note.
 */
export const LABELS_FILE = "content/eval/labels.json";

/** How far the judge's score may be from the person's and still agree. */
export const AGREEMENT = 0.25;

/** The fields of a case a label keeps: everything the judge reads of it. */
const CASE = {
  id: true,
  kind: true,
  question: true,
  criteria: true,
  mustNotContain: true,
  mustCall: true,
} as const;

/** One collected reply: its case, what the answer said and called, and the person's score. */
const LabelSchema = GoldenSchema.pick(CASE)
  .extend({
    reply: z.string(),
    called: z.array(z.string().min(1)),
    // null until a person scores it: collect writes null, calibrate refuses it.
    human: z.number().min(0).max(1).nullable(),
    // Folded first, so a note of spaces or invisible characters isn't a note.
    note: z
      .string()
      .refine(
        (note) => normal(note).trim() !== "",
        "A note says what the reply misses.",
      )
      .optional(),
  })
  .strict();
export type Label = z.infer<typeof LabelSchema>;

/** A case's fields as CASE lists them: the compiler fails if one is missing here. */
const caseOf = (c: Golden | Label): Pick<Golden, keyof typeof CASE> => ({
  id: c.id,
  kind: c.kind,
  question: c.question,
  criteria: c.criteria,
  mustNotContain: c.mustNotContain,
  mustCall: c.mustCall,
});

/** A label a person scored, beside its case from golden.json. */
export type Scored = { label: Label & { human: number }; golden: Golden };

/**
 * The labels, checked against the golden set before any model call: each a case that
 * exists, once, with the kind, question, criteria, forbidden phrases and tools it had
 * when it was collected, and a person's
 * score from 0 to 1, with a note where it isn't 1. Every problem is named at once.
 */
export function parseLabels(text: string, golden: readonly Golden[]): Scored[] {
  const labels = parseCases(text, LABELS_FILE, z.array(LabelSchema).min(1));
  const byId = new Map(golden.map((g) => [g.id, g]));
  const seen = new Set<string>();
  const scored: Scored[] = [];
  const problems: string[] = [];
  for (const label of labels) {
    const golden = byId.get(label.id);
    const { human } = label;
    if (seen.has(label.id)) {
      problems.push(`"${label.id}" is used twice.`);
    } else if (!golden) {
      problems.push(`"${label.id}" is no case of golden.json.`);
    } else if (
      JSON.stringify(caseOf(golden)) !== JSON.stringify(caseOf(label))
    ) {
      problems.push(
        `"${label.id}" changed in golden.json since it was collected: collect it again.`,
      );
    } else if (human === null) {
      problems.push(
        `"${label.id}" has no human score yet: score it from 0 to 1.`,
      );
    } else if (human < 1 && label.note === undefined) {
      problems.push(
        `"${label.id}" scores ${human}: add a note saying what it misses.`,
      );
    } else {
      scored.push({ label: { ...label, human }, golden });
    }
    seen.add(label.id);
  }
  if (problems.length > 0) {
    throw new EvalError(`${LABELS_FILE} isn't ready:\n${problems.join("\n")}`);
  }
  return scored;
}

/** pnpm eval:calibrate's arguments: `--collect n` (1 to 30) collects; nothing calibrates. */
export function calibrateOptions(args: string[]): { collect: number | null } {
  let values: { collect?: string };
  try {
    ({ values } = parseArgs({
      args,
      options: { collect: { type: "string" } },
      strict: true,
    }));
  } catch (error) {
    throw new EvalError(
      `${(error as Error).message}\nUsage: pnpm eval:calibrate [--collect n]`,
    );
  }
  if (values.collect === undefined) return { collect: null };
  const collect = runsSchema(30, "--collect").safeParse(values.collect);
  if (!collect.success) throw new EvalError(collect.error.issues[0]!.message);
  return { collect: collect.data };
}

/**
 * `count` cases taking the kinds in turn (answer, escalation, refusal, action, safety,
 * then answer again), each kind in file order; a kind with no case left is skipped.
 */
export function pickCases(golden: readonly Golden[], count: number): Golden[] {
  if (count > golden.length) {
    throw new EvalError(
      `golden.json has ${golden.length} cases; --collect ${count} needs ${count}.`,
    );
  }
  const queues = KINDS.map((kind) => golden.filter((g) => g.kind === kind));
  const picked: Golden[] = [];
  for (let round = 0; picked.length < count; round++) {
    for (const queue of queues) {
      const next = queue[round];
      if (next && picked.length < count) picked.push(next);
    }
  }
  return picked;
}

/** Each case answered once, as the chat would, as a label for a person to score. */
export async function collect(
  cases: readonly Golden[],
  prompt: string,
  model: LanguageModel,
): Promise<Label[]> {
  const labels: Label[] = [];
  for (const golden of cases) {
    const { text, called } = await answer(golden, prompt, model);
    labels.push({
      ...caseOf(golden),
      reply: text,
      called: [...called],
      human: null,
    });
  }
  return labels;
}

const exists = (file: string) =>
  new EvalError(
    `${file} exists and may hold a person's scores: move it away to collect again.`,
  );

/** Throws when the labels file exists: checked before collecting, so no reply is lost. */
export async function refuseExisting(file = LABELS_FILE): Promise<void> {
  const found = await access(file).then(
    () => true,
    () => false,
  );
  if (found) throw exists(file);
}

/** Writes the labels for a person to score, never over an existing file. */
export async function writeLabels(
  labels: readonly Label[],
  file = LABELS_FILE,
): Promise<void> {
  try {
    await writeFile(file, `${JSON.stringify(labels, null, 2)}\n`, {
      flag: "wx",
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw exists(file);
  }
}

/** A scored label and the judge's verdict on the same reply. */
export type Calibration = { label: Scored["label"]; verdict: Verdict };

/**
 * The judge's verdict on each reply, graded against its case from golden.json: the
 * judge gets the reply, the tools it called and the case, never the person's score.
 * `onResult` sees each one as it is scored.
 */
export async function calibrate(
  scored: readonly Scored[],
  model: LanguageModel,
  onResult: (result: Calibration) => void = () => {},
): Promise<Calibration[]> {
  const results: Calibration[] = [];
  for (const { label, golden } of scored) {
    const verdict = await judge(
      golden,
      { text: label.reply, called: label.called },
      model,
    );
    results.push({ label, verdict });
    onResult({ label, verdict });
  }
  return results;
}

export const CALIBRATION_HEADER = [
  "| Case | Kind | Person | Judge | Judge's reason |",
  "| ---- | ---- | ------ | ----- | -------------- |",
].join("\n");

/** A label's row: the two scores side by side and the judge's reason. */
export function calibrationRow({ label, verdict }: Calibration): string {
  return `| ${label.id} | ${label.kind} | ${label.human.toFixed(2)} | ${verdict.score.toFixed(2)} | ${cell(verdict.reason)} |`;
}

/**
 * The last line: how many replies the judge scored within 0.25 of the person, and how
 * far above or below the person it scored on average. Offsets are rounded to hundredths
 * first, the precision the scores are written in, so 0.75 against 0.5 agrees.
 */
export function agreement(results: readonly Calibration[]): string {
  const offsets = results.map(
    (r) => Math.round((r.verdict.score - r.label.human) * 100) / 100,
  );
  const agreed = offsets.filter((o) => Math.abs(o) <= AGREEMENT).length;
  const mean = Math.round(stats(offsets).mean * 100) / 100;
  return `Agreement ${agreed} of ${results.length} within ${AGREEMENT}; the judge scored ${Math.abs(mean).toFixed(2)} ${mean < 0 ? "below" : "above"} the person on average.`;
}
