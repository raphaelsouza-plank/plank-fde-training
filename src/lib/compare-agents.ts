import type { LanguageModel } from "ai";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for
// `pnpm compare:agents`.
import { detectable, judge, stats, type Golden } from "./eval.ts";

/**
 * One agent against the analyst and its specialists, on the golden answer cases: each
 * design answers every case, the eval's judge scores each report against the case's
 * criteria, and the decision follows a rule fixed before the run (`decide`).
 */

/** The three designs compared, in the table's order. */
export const DESIGNS = ["delegation", "alone-large", "alone-small"] as const;
export type Design = (typeof DESIGNS)[number];

/** What each design is, for the table. */
export const DESIGN_LABELS: Record<Design, string> = {
  delegation: "Analyst (large) with 2 specialists (small)",
  "alone-large": "One agent, large model",
  "alone-small": "One agent, small model",
};

/** A design's answer to one question: its report and what the investigation spent. */
export type Answered = { report: string; dollars: number };

/** One design's result on one case. */
export type Result = {
  design: Design;
  id: string;
  score: number;
  reason: string;
  dollars: number;
  seconds: number;
};

/** A design's figures over every case: the judge's mean and what a question costs. */
export type Summary = {
  design: Design;
  n: number;
  mean: number;
  /** The smallest change in the mean these scores can tell from noise (D18). */
  detectable: number;
  dollars: number;
  seconds: number;
};

/**
 * Asks every case of each design, one investigation at a time, and has the judge
 * score each report. `on` gets each result as it is scored, so a long run prints as it
 * goes. A design that throws stops the run: a failed investigation is never scored.
 */
export async function compareAgents(
  cases: Golden[],
  designs: Record<Design, (question: string) => Promise<Answered>>,
  judgeModel: LanguageModel,
  on: (result: Result) => void = () => {},
  clock: () => number = Date.now,
): Promise<Result[]> {
  const results: Result[] = [];
  for (const golden of cases) {
    for (const design of DESIGNS) {
      const started = clock();
      const answered = await designs[design](golden.question);
      const seconds = (clock() - started) / 1000;
      const grade = await judge(
        golden,
        { text: answered.report, called: [] },
        judgeModel,
      );
      const result: Result = {
        design,
        id: golden.id,
        score: grade.score,
        reason: grade.reason,
        dollars: answered.dollars,
        seconds,
      };
      results.push(result);
      on(result);
    }
  }
  return results;
}

/** Each design's mean score, its detectable change, and its dollars and seconds a question. */
export function summarize(results: Result[]): Summary[] {
  return DESIGNS.map((design) => {
    const mine = results.filter((result) => result.design === design);
    const { mean, sd } = stats(mine.map((result) => result.score));
    const average = (values: number[]) =>
      values.reduce((sum, value) => sum + value, 0) / values.length;
    return {
      design,
      n: mine.length,
      mean,
      detectable: detectable(sd, mine.length),
      dollars: average(mine.map((result) => result.dollars)),
      seconds: average(mine.map((result) => result.seconds)),
    };
  });
}

/** The winning design and why, in one sentence. */
export type Decision = { winner: Design; why: string };

/**
 * The rule, fixed before the run. One agent wins if its score is not lower than the
 * delegation's by more than the delegation's detectable change, at lower dollars a
 * question. If both one-agent designs win, the cheaper wins unless its score is lower
 * than the other's by more than the other's detectable change.
 */
export function decide(summaries: Summary[]): Decision {
  const of = (design: Design) => {
    const found = summaries.find((summary) => summary.design === design);
    if (!found) throw new Error(`There is no summary for ${design}.`);
    return found;
  };
  const delegation = of("delegation");
  const winners = (["alone-large", "alone-small"] as const)
    .map(of)
    .filter(
      (alone) =>
        alone.mean >= delegation.mean - delegation.detectable &&
        alone.dollars < delegation.dollars,
    );
  if (winners.length === 0) {
    return {
      winner: "delegation",
      why: "Neither one-agent design scores within the delegation's detectable change at lower dollars a question.",
    };
  }
  if (winners.length === 1) {
    return {
      winner: winners[0]!.design,
      why: `${DESIGN_LABELS[winners[0]!.design]} scores within the delegation's detectable change at lower dollars a question; the other one-agent design doesn't.`,
    };
  }
  const [cheaper, dearer] = [...winners].sort((a, b) => a.dollars - b.dollars);
  if (cheaper!.mean < dearer!.mean - dearer!.detectable) {
    return {
      winner: dearer!.design,
      why: `Both one-agent designs beat the delegation; the cheaper one scores lower than ${DESIGN_LABELS[dearer!.design]} by more than its detectable change.`,
    };
  }
  return {
    winner: cheaper!.design,
    why: `Both one-agent designs beat the delegation; ${DESIGN_LABELS[cheaper!.design]} is the cheaper, and its score is within the other's detectable change.`,
  };
}

/** The comparison as one Markdown table, then the decision. */
export function formatTable(summaries: Summary[], decision: Decision): string {
  const rows = summaries.map(
    (summary) =>
      `| ${DESIGN_LABELS[summary.design]} | ${summary.mean.toFixed(2)} | ±${summary.detectable.toFixed(2)} | ${summary.dollars.toFixed(4)} | ${summary.seconds.toFixed(1)} |`,
  );
  return [
    `| Design (${summaries[0]?.n ?? 0} answer cases) | Judge's score | Detectable change | Dollars a question | Seconds a question |`,
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
    `Winner: ${DESIGN_LABELS[decision.winner]}. ${decision.why}`,
  ].join("\n");
}
