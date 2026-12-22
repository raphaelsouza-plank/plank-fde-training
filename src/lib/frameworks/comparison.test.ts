import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { costOf } from "../providers";
import {
  compareFrameworks,
  comparisonMarkdown,
  formatRow,
  formatTotals,
  frameworkTotals,
  reportMarkdown,
  runComparison,
  saveIn,
  type Run,
} from "./comparison";
import { readTopics, type ResearchResult, type Topic } from "./researcher";

const HAIKU = "claude-haiku-5-5";
const topics = readTopics();

/** A run's result, its dollars from costOf, as researchResult prices them. */
function result(tokens: number, findings = 3): ResearchResult {
  const usage = {
    inputTokens: tokens,
    outputTokens: tokens / 10,
    cacheReadTokens: tokens / 2,
  };
  return {
    model: HAIKU,
    report: "Up to $200 alone (Refunds).",
    findings: Array.from({ length: findings }, (_, i) => ({
      text: `Fact ${i + 1}.`,
      source: "Refunds",
    })),
    toolCalls: [
      { name: "search", input: {}, result: "", failed: false },
      { name: "write_report", input: {}, result: "", failed: false },
    ],
    steps: 2,
    usage,
    dollars: costOf(HAIKU, {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      inputTokenDetails: { cacheReadTokens: usage.cacheReadTokens },
    }),
    milliseconds: 2_000,
  };
}

const steady: Run = async () => result(1_000);

describe("compareFrameworks", () => {
  it("runs every framework on every topic: 18 rows for 3 frameworks and 6 topics", async () => {
    const seen: string[] = [];
    const rows = await compareFrameworks(
      { langgraph: steady, claude: steady, openai: steady },
      topics,
      (row) => seen.push(`${row.framework}-${row.topic}`),
    );

    expect(topics).toHaveLength(6);
    expect(rows).toHaveLength(18);
    expect(rows.every((row) => row.ok)).toBe(true);
    // In turn, framework by framework, and each row reported as it ends.
    expect(seen).toEqual(rows.map((row) => `${row.framework}-${row.topic}`));
    expect(seen.slice(0, 2)).toEqual([
      `langgraph-${topics[0]!.id}`,
      `langgraph-${topics[1]!.id}`,
    ]);
    expect(
      comparisonMarkdown(rows)
        .split("\n")
        .filter((line) => line.startsWith("| ")),
    ).toHaveLength(2 + 18);
  });

  it("keeps a failed run's row, with its reason, and goes on with the others", async () => {
    const broken: Run = async (topic: Topic) => {
      if (topic.id === "refunds") throw new Error("The model is overloaded.");
      return result(1_000);
    };

    const rows = await compareFrameworks(
      { claude: broken, openai: steady },
      topics,
    );

    expect(rows).toHaveLength(12);
    const failed = rows.filter((row) => !row.ok);
    expect(failed).toEqual([
      {
        framework: "claude",
        topic: "refunds",
        ok: false,
        error: "The model is overloaded.",
      },
    ]);
    expect(formatRow(failed[0]!)).toBe(
      "refunds · claude · failed: The model is overloaded.",
    );
    expect(rows.slice(6).every((row) => row.ok)).toBe(true);
    const [claude] = frameworkTotals(rows);
    expect(claude).toMatchObject({ runs: 6, failed: 1 });
    // What a failed run spent before it failed is in no row, and the totals say so.
    expect(formatTotals(claude!)).toMatch(
      /in all, the failed runs' spend not counted$/,
    );
  });
});

describe("frameworkTotals", () => {
  it("sums each framework's runs, its dollars from each run's costOf figure", async () => {
    const sizes = [1_000, 3_000];
    let call = 0;
    const growing: Run = async () => result(sizes[call++ % 2]!, call);
    const rows = await compareFrameworks(
      { langgraph: growing },
      topics.slice(0, 2),
    );

    const [total] = frameworkTotals(rows);

    expect(total).toEqual({
      framework: "langgraph",
      runs: 2,
      failed: 0,
      milliseconds: 4_000,
      toolCalls: 4,
      findings: 1 + 2,
      inputTokens: 4_000,
      cacheReadTokens: 2_000,
      outputTokens: 400,
      dollars: result(1_000).dollars! + result(3_000).dollars!,
    });
    expect(formatTotals(total!)).toBe(
      `langgraph: 2 runs, 0 failed · 2.0 s a run · 2.0 tool calls a run · 3 findings · 4,000 input tokens (2,000 cached) · 400 output · $${total!.dollars!.toFixed(4)} in all`,
    );
  });

  it("has no total price when a run has none", async () => {
    const unpriced: Run = async () => ({ ...result(1_000), dollars: null });
    const rows = await compareFrameworks(
      { openai: unpriced, claude: steady },
      topics.slice(0, 1),
    );
    expect(frameworkTotals(rows).map((total) => total.dollars)).toEqual([
      null,
      result(1_000).dollars,
    ]);
  });
});

describe("reportMarkdown", () => {
  it("holds the question, the report and the findings with their sources", async () => {
    const [row] = await compareFrameworks(
      { claude: steady },
      topics.slice(0, 1),
    );
    const text = reportMarkdown(row!, topics[0]!);
    expect(text).toContain(`# claude · ${topics[0]!.id}`);
    expect(text).toContain(topics[0]!.question);
    expect(text).toContain("Up to $200 alone (Refunds).");
    expect(text).toContain("1. Fact 1. (Refunds)");
  });
});

describe("runComparison", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("saves a report per run and the table, a failed run's reason included", async () => {
    dir = join(mkdtempSync(join(tmpdir(), "comparison-")), "frameworks");
    const broken: Run = async () => {
      throw new Error("Overloaded | try\nlater");
    };
    const { rows, unsaved } = await runComparison(
      { claude: steady, openai: broken },
      topics.slice(0, 2),
      dir,
    );
    expect(unsaved).toEqual([]);

    expect(rows.map((row) => row.ok)).toEqual([true, true, false, false]);
    expect(readdirSync(dir).sort()).toEqual(
      [
        "comparison.md",
        ...["claude", "openai"].flatMap((framework) =>
          topics.slice(0, 2).map((topic) => `${framework}-${topic.id}.md`),
        ),
      ].sort(),
    );
    expect(
      readFileSync(join(dir, `openai-${topics[0]!.id}.md`), "utf8"),
    ).toContain("The run failed: Overloaded | try\nlater");
    // The table keeps one line a row: the reason's pipe and line break can't split it.
    const table = readFileSync(join(dir, "comparison.md"), "utf8");
    expect(table).toContain(
      `| ${topics[0]!.id} | openai | failed: Overloaded / try later |`,
    );
    expect(
      table.split("\n").filter((line) => line.startsWith("| ")),
    ).toHaveLength(2 + 4);
  });
});

describe("runComparison when a file can't be saved", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("goes on with every run and says which files weren't saved", async () => {
    // A file where the folder should be: every save fails.
    dir = join(mkdtempSync(join(tmpdir(), "comparison-")), "frameworks");
    writeFileSync(dir, "not a folder");
    const seen: (string | undefined)[] = [];

    const { rows, unsaved } = await runComparison(
      { claude: steady, openai: steady },
      topics.slice(0, 2),
      dir,
      (_, notSaved) => seen.push(notSaved),
    );

    expect(rows).toHaveLength(4);
    expect(rows.every((row) => row.ok)).toBe(true);
    expect(unsaved).toHaveLength(5);
    expect(unsaved[0]).toMatch(/^claude-[a-z-]+\.md not saved: /);
    expect(unsaved[4]).toMatch(/^comparison\.md not saved: /);
    expect(seen).toEqual(unsaved.slice(0, 4));
  });
});

describe("saveIn", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("writes a file in its folder, creating it, and refuses any name outside it", () => {
    dir = join(mkdtempSync(join(tmpdir(), "comparison-")), "frameworks");

    expect(saveIn(dir, "claude-refunds.md", "report")).toBe(
      join(dir, "claude-refunds.md"),
    );
    expect(readFileSync(join(dir, "claude-refunds.md"), "utf8")).toBe("report");

    for (const name of ["../escape.md", "nested/run.md", "/tmp/run.md"]) {
      expect(() => saveIn(dir!, name, "x")).toThrow("is not a file in");
    }
    expect(readdirSync(dir)).toEqual(["claude-refunds.md"]);
  });
});
