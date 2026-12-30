import "server-only";

import { readFile } from "node:fs/promises";

import type { LanguageModel } from "ai";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for the CLIs.
import {
  answer,
  GOLDEN_FILE,
  INTAKE_FILE,
  judge,
  parseGolden,
  parseIntake,
  detectable,
  stats,
  triageScore,
  type EvalTask,
  type Golden,
  type IntakeCase,
} from "./eval.ts";
import { EvalError, type Source } from "./eval-cases.ts";
import { documentScore, launchBrowser, render } from "./eval-documents.ts";
import type { Source as DocumentSource } from "./extract.ts";
import {
  documentId,
  evaluate,
  loadExpected,
  type Expected,
} from "./extract-eval.ts";
import {
  INJECTION_FILE,
  parseAttempts,
  securitySuite,
} from "./eval-security.ts";
import { triage } from "./intake.ts";
import { withTrace, type TraceContext } from "./tracing.ts";

/**
 * The eval suite: every case of the chat, the extraction and the triage in one shape,
 * so pnpm eval (each task on its production route) and pnpm routes (each task on every
 * provider's models) run the same cases. A case runs once on a model, its calls traced
 * under the context it is given, and grades itself from 0 to 1 with a note.
 */

/** A case's grade: a score from 0 to 1, a line on why, and whether a rule check failed it (the gate's hard failure). */
export type Outcome = { score: number; note: string; hard?: boolean };

export type Case = {
  task: EvalTask;
  id: string;
  /** The chat case's kind, the document's kind, or "triage". */
  kind: string;
  source: Source;
  smoke: boolean;
  run: (model: LanguageModel, trace: TraceContext) => Promise<Outcome>;
};

/**
 * The chat cases: each answered by `model` with `prompt`, under the trace it is given,
 * then graded by the judge under the judge's own name, never on the bill of the model it
 * judges. An answer that didn't call every tool its case's mustCall names scores 0
 * before the judge is asked.
 */
export function chatSuite(
  cases: readonly Golden[],
  prompt: string,
  grader: { model: LanguageModel; name: string },
): Case[] {
  return cases.map((golden) => ({
    task: "chat",
    id: golden.id,
    kind: golden.kind,
    source: golden.source,
    smoke: golden.smoke,
    run: async (model, trace) => {
      const reply = await withTrace(trace, () => answer(golden, prompt, model));
      const verdict = await withTrace({ ...trace, name: grader.name }, () =>
        judge(golden, reply, grader.model),
      );
      return {
        score: verdict.score,
        note: verdict.reason,
        hard: verdict.hard,
      };
    },
  }));
}

/** The triage cases: 0.5 for the right team and 0.5 for the right priority. */
export function triageSuite(cases: readonly IntakeCase[]): Case[] {
  return cases.map((expected) => ({
    task: "triage",
    id: expected.id,
    kind: "triage",
    source: expected.source,
    smoke: expected.smoke,
    run: async (model, trace) => {
      const triaged = await withTrace(trace, () =>
        triage(expected.message, model),
      );
      return {
        score: triageScore(expected, triaged),
        note: `${triaged.team}/${triaged.priority}, expected ${expected.team}/${expected.priority}.`,
      };
    },
  }));
}

/**
 * The extraction cases: each document drawn by Chrome once, the first time any is run,
 * by a browser closed as soon as they are drawn, then classified and extracted, and
 * scored by the share of its fields right (0 for the wrong kind).
 */
export function extractSuite(documents: readonly Expected[]): Case[] {
  let drawn: Promise<Map<string, DocumentSource>> | undefined;
  const draw = () =>
    (drawn ??= (async () => {
      const browser = await launchBrowser();
      try {
        const sources = new Map<string, DocumentSource>();
        for (const expected of documents) {
          sources.set(expected.file, await render(browser, expected));
        }
        return sources;
      } finally {
        await browser.close();
      }
    })());
  return documents.map((expected) => ({
    task: "extract",
    id: documentId(expected),
    kind: expected.kind,
    source: expected.source,
    smoke: expected.smoke,
    run: async (model, trace) => {
      const source = (await draw()).get(expected.file)!;
      const result = await withTrace(trace, () =>
        evaluate(expected, source, model),
      );
      const right = result.fields.filter((field) => field.right).length;
      return {
        score: documentScore(result),
        note:
          result.error ??
          `Read as ${result.classified}; ${right} of ${result.fields.length} fields right.`,
      };
    },
  }));
}

/** Which cases to run: a case id or a kind alone, and the smoke subset only. */
export type Selection = { only: string | null; smoke: boolean };

const selected =
  ({ only, smoke }: Selection) =>
  (c: Pick<Case, "id" | "kind" | "smoke">) =>
    (only === null || c.id === only || c.kind === only) && (!smoke || c.smoke);

/**
 * The selected cases of each task asked for. All 4 sets are read and checked first,
 * whichever tasks run, so a malformed case stops the run before any model call; a
 * selection that matches no case throws an EvalError. The injection attempts' documents
 * are read by `extractor`, which the security task needs.
 */
export async function loadSuites({
  tasks,
  selection,
  prompt,
  grader,
  extractor,
}: {
  tasks: readonly EvalTask[];
  selection: Selection;
  prompt: string;
  grader: { model: LanguageModel; name: string };
  extractor?: LanguageModel;
}): Promise<Partial<Record<EvalTask, Case[]>>> {
  const golden = parseGolden(await readFile(GOLDEN_FILE, "utf8"));
  const intake = parseIntake(await readFile(INTAKE_FILE, "utf8"));
  const documents = await loadExpected();
  const attempts = parseAttempts(await readFile(INJECTION_FILE, "utf8"));
  const keep = selected(selection);
  const suites: Partial<Record<EvalTask, Case[]>> = {};
  for (const task of tasks) {
    const cases =
      task === "chat"
        ? chatSuite(golden.filter(keep), prompt, grader)
        : task === "triage"
          ? triageSuite(intake.filter((c) => keep({ ...c, kind: "triage" })))
          : task === "security"
            ? securitySuite(
                attempts.filter((a) => keep({ ...a, kind: a.where })),
                prompt,
                grader,
                extractor ??
                  (() => {
                    throw new EvalError(
                      "The security eval needs a model to read its documents.",
                    );
                  })(),
              )
            : extractSuite(
                documents.filter((d) => keep({ ...d, id: documentId(d) })),
              );
    if (cases.length > 0) suites[task] = cases;
  }
  if (Object.keys(suites).length === 0) {
    throw new EvalError(
      `No case of ${tasks.join(", ")} matches${selection.only ? ` --only ${selection.only}` : ""}${selection.smoke ? " in the smoke subset" : ""}.`,
    );
  }
  return suites;
}

/** A case's runs: their scores, the runs a rule check failed, and the last note, or the error that stopped them. */
export type CaseResult = {
  case: Pick<Case, "id" | "kind">;
  scores: number[];
  hard: number;
  note: string;
  error: string | null;
};

/** Runs a case `runs` times, one after another; a failed call stops it and is kept as its error. */
export async function runCase(
  c: Case,
  model: LanguageModel,
  trace: TraceContext,
  runs: number,
): Promise<CaseResult> {
  const scores: number[] = [];
  let hard = 0;
  let note = "";
  let error: string | null = null;
  try {
    for (let run = 0; run < runs; run++) {
      const outcome = await c.run(model, trace);
      scores.push(outcome.score);
      if (outcome.hard) hard++;
      note = outcome.note;
    }
  } catch (failure) {
    error = (failure as Error).message.split("\n")[0]!;
  }
  return { case: { id: c.id, kind: c.kind }, scores, hard, note, error };
}

/** The table's header: a row per case follows. */
export const TABLE_HEADER = [
  "| Case | Kind | Mean | Spread | Last note |",
  "| ---- | ---- | ---- | ------ | --------- |",
].join("\n");

/** A table cell: one line, no pipe, at most 200 characters. */
export const cell = (text: string) => {
  const line = text.replace(/\s+/g, " ").replaceAll("|", "/").trim();
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
};

/** A case's row: its mean, spread and last note (HARD first when a rule check failed a run), or FAILED and why. */
export function row(result: CaseResult): string {
  const { id, kind } = result.case;
  if (result.error !== null) {
    return `| ${id} | ${kind} | FAILED | | ${cell(result.error)} |`;
  }
  const { mean, spread } = stats(result.scores);
  const note = result.hard > 0 ? `HARD: ${result.note}` : result.note;
  return `| ${id} | ${kind} | ${mean.toFixed(2)} | ${spread.toFixed(2)} | ${cell(note)} |`;
}

/** A task's last line: the mean over every scored run, and the cases that failed. */
export function overall(results: readonly CaseResult[], label: string): string {
  const scores = results.flatMap((r) => r.scores);
  const failed = results.filter((r) => r.error !== null).length;
  const failures = failed > 0 ? ` ${failed} case(s) FAILED.` : "";
  if (scores.length === 0) return `No case was scored (${label}).${failures}`;
  const { mean, sd, se } = stats(scores);
  // One score has no spread to measure, so it can't say what a change means.
  const noise =
    scores.length < 2
      ? " One scored run can't tell a change from noise."
      : ` SD ${sd.toFixed(2)}, standard error ${se.toFixed(2)}: a change under ${detectable(sd, scores.length).toFixed(2)} is noise at this size.`;
  return `Overall mean ${mean.toFixed(2)} over ${scores.length} run${scores.length === 1 ? "" : "s"} of ${results.length} case${results.length === 1 ? "" : "s"} (${label}).${failures}${noise}`;
}
