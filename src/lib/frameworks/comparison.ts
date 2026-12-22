import "server-only";

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for the scripts.
import { listFindings, type ResearchResult, type Topic } from "./researcher.ts";

/**
 * The framework comparison: every framework on every topic, one run at a time, each run
 * a row, and the totals per framework. A run that fails keeps its row, with the reason,
 * and never stops the others.
 */

/** Where the comparison saves each run's report, and the table: git ignores `.data/`. */
export const COMPARISON_DIR = ".data/frameworks";

/** What a thrown value says, for a row or a file not saved. */
const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** One framework's run of one topic. */
export type Run = (topic: Topic) => Promise<ResearchResult>;

/** One run's row: its result, or why it failed. */
export type Row = { framework: string; topic: string } & (
  { ok: true; result: ResearchResult } | { ok: false; error: string }
);

/**
 * Runs every framework of `runs` on every topic, in turn, and returns a row per run.
 * `onRow` sees each row as soon as its run ends.
 */
export async function compareFrameworks(
  runs: Record<string, Run>,
  topics: readonly Topic[],
  onRow: (row: Row) => void = () => {},
): Promise<Row[]> {
  const rows: Row[] = [];
  for (const [framework, run] of Object.entries(runs)) {
    for (const topic of topics) {
      let row: Row;
      try {
        row = {
          framework,
          topic: topic.id,
          ok: true,
          result: await run(topic),
        };
      } catch (error) {
        row = {
          framework,
          topic: topic.id,
          ok: false,
          error: messageOf(error),
        };
      }
      rows.push(row);
      onRow(row);
    }
  }
  return rows;
}

/** One framework's runs summed: dollars from each run's costOf figure. */
export type Totals = {
  framework: string;
  runs: number;
  failed: number;
  milliseconds: number;
  toolCalls: number;
  findings: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  /** Null when a run had no price. */
  dollars: number | null;
};

/** The totals of each framework, in the order the rows name them. */
export function frameworkTotals(rows: readonly Row[]): Totals[] {
  const totals = new Map<string, Totals>();
  for (const row of rows) {
    const total = totals.get(row.framework) ?? {
      framework: row.framework,
      runs: 0,
      failed: 0,
      milliseconds: 0,
      toolCalls: 0,
      findings: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      dollars: 0,
    };
    total.runs += 1;
    if (row.ok) {
      const { result } = row;
      total.milliseconds += result.milliseconds;
      total.toolCalls += result.toolCalls.length;
      total.findings += result.findings.length;
      total.inputTokens += result.usage.inputTokens;
      total.cacheReadTokens += result.usage.cacheReadTokens ?? 0;
      total.outputTokens += result.usage.outputTokens;
      total.dollars =
        total.dollars === null || result.dollars === null
          ? null
          : total.dollars + result.dollars;
    } else {
      total.failed += 1;
    }
    totals.set(row.framework, total);
  }
  return [...totals.values()];
}

/** Seconds with one decimal: `2.3 s`. */
export const seconds = (milliseconds: number) =>
  `${(milliseconds / 1000).toFixed(1)} s`;
/** Dollars to the hundredth of a cent, or why there are none. */
export const money = (dollars: number | null) =>
  dollars === null ? "no price" : `$${dollars.toFixed(4)}`;
const count = (n: number) => n.toLocaleString("en-US");

/** The columns of a row, the same in the terminal and in the Markdown table. */
const COLUMNS = [
  "Topic",
  "Framework",
  "Time",
  "Tool calls",
  "Input tokens",
  "Output tokens",
  "Cost",
  "Findings",
] as const;

/** A row's cells; a failed run's reason fills the time column, the rest left empty. */
function cells(row: Row): string[] {
  if (!row.ok) {
    return [
      row.topic,
      row.framework,
      `failed: ${row.error}`,
      ...Array<string>(COLUMNS.length - 3).fill(""),
    ];
  }
  const { result } = row;
  return [
    row.topic,
    row.framework,
    seconds(result.milliseconds),
    String(result.toolCalls.length),
    count(result.usage.inputTokens),
    count(result.usage.outputTokens),
    money(result.dollars),
    String(result.findings.length),
  ];
}

/** A row as one terminal line. */
export function formatRow(row: Row): string {
  return row.ok
    ? cells(row).join(" · ")
    : `${row.topic} · ${row.framework} · failed: ${row.error}`;
}

/** A framework's totals as one terminal line, with the averages per successful run. */
export function formatTotals(total: Totals): string {
  const done = total.runs - total.failed;
  const each = (n: number) => (done === 0 ? 0 : n / done);
  return [
    `${total.framework}: ${total.runs} runs, ${total.failed} failed`,
    `${seconds(each(total.milliseconds))} a run`,
    `${each(total.toolCalls).toFixed(1)} tool calls a run`,
    `${total.findings} findings`,
    `${count(total.inputTokens)} input tokens (${count(total.cacheReadTokens)} cached)`,
    `${count(total.outputTokens)} output`,
    `${money(total.dollars)} in all${total.failed > 0 ? ", the failed runs' spend not counted" : ""}`,
  ].join(" · ");
}

/** The rows as a Markdown table, then the totals per framework. */
export function comparisonMarkdown(rows: readonly Row[]): string {
  // One line a cell, no pipe: a failure's reason can hold either.
  const cell = (text: string) => text.replace(/\s+/g, " ").replaceAll("|", "/");
  const line = (values: readonly string[]) =>
    `| ${values.map(cell).join(" | ")} |`;
  return [
    line(COLUMNS),
    line(COLUMNS.map(() => "---")),
    ...rows.map((row) => line(cells(row))),
    "",
    ...frameworkTotals(rows).map((total) => `- ${formatTotals(total)}`),
    "",
  ].join("\n");
}

/** A run's report and findings as Markdown, or why it failed. */
export function reportMarkdown(row: Row, topic: Topic): string {
  const head = `# ${row.framework} · ${row.topic}\n\n${topic.question}\n\n`;
  if (!row.ok) return `${head}The run failed: ${row.error}\n`;
  return `${head}${row.result.report ?? "(no report)"}\n\n## Findings\n\n${listFindings(row.result.findings) || "None."}\n\n${formatRow(row)}\n`;
}

/**
 * Writes `text` to `name` in `dir`, creating the folder; throws for a name that would
 * land outside it, so the comparison writes nowhere else.
 */
export function saveIn(dir: string, name: string, text: string): string {
  const path = resolve(dir, name);
  if (dirname(path) !== resolve(dir)) {
    throw new Error(`"${name}" is not a file in ${dir}.`);
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, text);
  return join(dir, name);
}

/**
 * The comparison as the command runs it: every framework on every topic, each run's
 * report saved to `<framework>-<topic>.md` in `dir` as it ends, then the table and the
 * totals to `comparison.md`. A file that can't be saved never stops the runs: `unsaved`
 * says which and why. `onRow` sees each row as it ends.
 */
export async function runComparison(
  runs: Record<string, Run>,
  topics: readonly Topic[],
  dir: string,
  onRow: (row: Row) => void = () => {},
): Promise<{ rows: Row[]; unsaved: string[] }> {
  const byId = new Map(topics.map((topic) => [topic.id, topic]));
  const unsaved: string[] = [];
  // A thunk, so a failure building the text is caught with the write's.
  const trySave = (name: string, text: () => string) => {
    try {
      saveIn(dir, name, text());
    } catch (error) {
      unsaved.push(`${name} not saved: ${messageOf(error)}`);
    }
  };
  const rows = await compareFrameworks(runs, topics, (row) => {
    trySave(`${row.framework}-${row.topic}.md`, () =>
      reportMarkdown(row, byId.get(row.topic)!),
    );
    onRow(row);
  });
  trySave("comparison.md", () => comparisonMarkdown(rows));
  return { rows, unsaved };
}
