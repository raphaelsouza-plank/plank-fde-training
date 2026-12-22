import "server-only";

import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import type { LanguageModel } from "ai";
import { z } from "zod";

import {
  answer,
  judge,
  KINDS,
  runsSchema,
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

/** One collected reply: its case, what the answer said and called, and the person's score. */
const LabelSchema = z
  .object({
    id: z.string().min(1),
    kind: z.enum(KINDS),
    question: z.string().min(1),
    criteria: z.array(z.string().min(1)).min(1),
    reply: z.string(),
    called: z.array(z.string().min(1)),
    // null until a person scores it: collect writes null, calibrate refuses it.
    human: z.number().min(0).max(1).nullable(),
    note: z.string().min(1).optional(),
  })
  .strict();
export type Label = z.infer<typeof LabelSchema>;

const LabelsSchema = z
  .array(LabelSchema)
  .min(1)
  .superRefine((labels, ctx) => {
    const seen = new Set<string>();
    for (const { id } of labels) {
      if (seen.has(id)) {
        ctx.addIssue({
          code: "custom",
          message: `The id "${id}" is used twice.`,
        });
      }
      seen.add(id);
    }
  });

/**
 * The labels, checked against the golden set before any model call: each a case that
 * exists, with the kind and criteria it had when it was collected, and a person's score
 * from 0 to 1, with a note where it isn't 1. Every problem is named at once.
 */
export function parseLabels(text: string, golden: readonly Golden[]): Label[] {
  const labels = parseCases(text, LABELS_FILE, LabelsSchema);
  const byId = new Map(golden.map((g) => [g.id, g]));
  const problems = labels.flatMap((label): string[] => {
    const golden = byId.get(label.id);
    if (!golden) return [`"${label.id}" is no case of golden.json.`];
    if (
      golden.kind !== label.kind ||
      JSON.stringify(golden.criteria) !== JSON.stringify(label.criteria)
    ) {
      return [
        `"${label.id}" changed in golden.json since it was collected: collect it again.`,
      ];
    }
    if (label.human === null) {
      return [`"${label.id}" has no human score yet: score it from 0 to 1.`];
    }
    if (label.human < 1 && label.note === undefined) {
      return [
        `"${label.id}" scores ${label.human}: add a note saying what it misses.`,
      ];
    }
    return [];
  });
  if (problems.length > 0) {
    throw new EvalError(`${LABELS_FILE} isn't ready:\n${problems.join("\n")}`);
  }
  return labels;
}

/** pnpm eval:calibrate's arguments: `--collect n` (1 to 30) collects; nothing calibrates. */
export function calibrateOptions(args: string[]): { collect: number | null } {
  let values: { collect?: string };
  try {
    ({ values } = parseArgs({
      args,
      options: { collect: { type: "string" } },
      strict: true,
      allowPositionals: false,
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
      id: golden.id,
      kind: golden.kind,
      question: golden.question,
      criteria: golden.criteria,
      reply: text,
      called: [...called],
      human: null,
    });
  }
  return labels;
}

/**
 * Writes the labels for a person to score. Refuses to overwrite a labels file, which
 * may hold a person's scores: move it away to collect again.
 */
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
    throw new EvalError(
      `${file} exists and may hold a person's scores: move it away to collect again.`,
    );
  }
}

/** A scored label: the person's score and the judge's verdict on the same reply. */
export type Calibration = {
  label: Label & { human: number };
  verdict: Verdict;
};

/**
 * The judge's verdict on each label's reply, graded against its case from golden.json:
 * the judge gets the reply, the tools it called and the case, never the person's score.
 */
export async function calibrate(
  labels: readonly Label[],
  golden: readonly Golden[],
  model: LanguageModel,
): Promise<Calibration[]> {
  const byId = new Map(golden.map((g) => [g.id, g]));
  const results: Calibration[] = [];
  for (const label of labels) {
    const verdict = await judge(
      byId.get(label.id)!,
      { text: label.reply, called: label.called },
      model,
    );
    results.push({ label: label as Label & { human: number }, verdict });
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
 * far above or below the person it scored on average.
 */
export function agreement(results: readonly Calibration[]): string {
  if (results.length === 0) throw new EvalError("There is nothing to compare.");
  const offsets = results.map((r) => r.verdict.score - r.label.human);
  // The epsilon keeps a gap of exactly 0.25 (0.75 against 0.5) an agreement.
  const agreed = offsets.filter((o) => Math.abs(o) <= AGREEMENT + 1e-9).length;
  const mean = offsets.reduce((sum, o) => sum + o, 0) / offsets.length;
  return `Agreement ${agreed} of ${results.length} within ${AGREEMENT}; the judge scored ${Math.abs(mean).toFixed(2)} ${Number(mean.toFixed(2)) < 0 ? "below" : "above"} the person on average.`;
}
