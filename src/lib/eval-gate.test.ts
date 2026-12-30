import { describe, expect, it } from "vitest";

import {
  gate,
  GATE_FLOOR,
  margin,
  parseScoreboard,
  REPORT_MARKER,
  SECURITY_REPORT_MARKER,
  reportMarkdown,
  summarize,
  type Run,
} from "./eval-gate";
import type { CaseResult } from "./eval-suite";

const COMMIT = "a".repeat(40);

const result = (
  id: string,
  scores: number[],
  over: Partial<CaseResult> = {},
): CaseResult => ({
  case: { id, kind: "answer" },
  scores,
  hard: 0,
  note: "Fine.",
  error: null,
  ...over,
});

const about = {
  at: "2026-12-23T10:00:00.000Z",
  commit: COMMIT,
  subset: "smoke" as const,
  label: "workbot/system@1",
  model: "claude-haiku-5-5",
};

/** A run of `n` scores with mean `mean` and SD `sd`, as the scoreboard keeps one. */
const run = (over: Partial<Run> = {}): Run => ({
  ...about,
  task: "chat",
  cases: 10,
  n: 20,
  mean: 0.94,
  sd: 0.18,
  failed: 0,
  hard: 0,
  ...over,
});

describe("summarize", () => {
  it("makes a task's results one scoreboard line: cases, scored runs, mean, SD, failed cases and hard failures", () => {
    const line = summarize(
      "chat",
      [
        result("a", [1, 1]),
        result("b", [0, 0.5], { hard: 1 }),
        result("c", [], { error: "401" }),
      ],
      about,
    );
    expect(line).toEqual({
      ...about,
      task: "chat",
      cases: 3,
      n: 4,
      mean: 0.625,
      sd: 0.4787,
      failed: 1,
      hard: 1,
    });
    // It reads back as it was written.
    expect(parseScoreboard(`${JSON.stringify(line)}\n`)).toEqual([line]);
  });

  it("has no mean or SD when nothing was scored", () => {
    expect(
      summarize("triage", [result("a", [], { error: "boom" })], about),
    ).toMatchObject({ n: 0, mean: null, sd: null, failed: 1 });
  });
});

describe("parseScoreboard", () => {
  const line = JSON.stringify(run());

  it("reads every line, an empty file as no runs, and a final newline only", () => {
    expect(parseScoreboard("")).toEqual([]);
    expect(parseScoreboard(`${line}\n${line}\n`)).toHaveLength(2);
    expect(parseScoreboard(`${line}\n${line}`)).toHaveLength(2);
  });

  it.each([
    [`${line}\nnot json\n`, /line 2 isn't JSON/],
    [`${line}\n\n${line}\n`, /line 2 isn't JSON/],
    [`${JSON.stringify(run({ mean: 1.2 }))}\n`, /line 1: mean/],
    [`${JSON.stringify({ ...run(), extra: 1 })}\n`, /line 1: .*extra/],
    [
      `${JSON.stringify(run({ task: "summarize" as never }))}\n`,
      /line 1: task/,
    ],
    [`${JSON.stringify(run({ commit: "abc1234" }))}\n`, /a full commit hash/],
    [`${JSON.stringify(run({ cases: 0 }))}\n`, /line 1: cases/],
  ])(
    "stops at a malformed line with its number, never skipping it: %j",
    (text, message) => {
      expect(() => parseScoreboard(text)).toThrow(message);
    },
  );
});

describe("gate", () => {
  it("passes a run with no hard failure and every mean at 0.7 or more", () => {
    const verdict = gate([run({ mean: GATE_FLOOR })], []);
    expect(verdict).toEqual({
      passed: true,
      problems: [],
      notes: ["chat (smoke): no recorded run to compare with."],
    });
  });

  it("fails on a hard failure, a failed case, a mean under 0.7, or nothing scored", () => {
    const verdict = gate(
      [
        run({ mean: 0.62, hard: 3 }),
        run({ task: "triage", failed: 1, mean: 0.95 }),
        run({ task: "extract", n: 0, mean: null, sd: null, failed: 4 }),
      ],
      [],
    );
    expect(verdict.passed).toBe(false);
    expect(verdict.problems).toEqual([
      "chat (smoke): 3 hard failure(s).",
      "chat (smoke): mean 0.62 is under 0.7.",
      "triage (smoke): 1 case(s) FAILED.",
      "extract (smoke): 4 case(s) FAILED.",
      "extract (smoke): nothing was scored.",
    ]);
    // One hard failure fails the gate whatever the mean.
    expect(gate([run({ mean: 0.99, hard: 1 })], []).passed).toBe(false);
  });

  it("calls a drop inside the detectable change noise, as at 0.94 then 0.89 over 20 answers", () => {
    const history = [
      run({ mean: 0.5, subset: "full" }),
      run({ mean: 0.94, commit: "b".repeat(40) }),
    ];
    const verdict = gate([run({ mean: 0.89, sd: 0.18 })], history);
    expect(verdict.passed).toBe(true);
    expect(verdict.notes).toEqual([
      "chat (smoke): mean 0.89 against the last recorded 0.94 (bbbbbbb, 2026-12-23): a change under 0.11 is noise at this size.",
    ]);
  });

  it("warns when the mean is below the last recorded run of the same subset by more than the detectable change", () => {
    const history = [
      run({ mean: 0.94 }),
      // Another task, another subset and an unscored run: none is the last of chat (smoke).
      run({ task: "triage", mean: 0.99 }),
      run({ subset: "full", mean: 0.99 }),
      run({ n: 0, mean: null, sd: null, failed: 10 }),
    ];
    const verdict = gate([run({ mean: 0.8, sd: 0.18 })], history);
    expect(verdict.passed).toBe(true);
    expect(verdict.notes).toEqual([
      "Warning: chat (smoke): mean 0.80 is 0.14 below the last recorded 0.94 (aaaaaaa, 2026-12-23), more than the 0.11 that is noise at this size.",
    ]);
  });

  it("can't call a single scored run noise or not", () => {
    expect(gate([run({ n: 1, sd: 0, mean: 0.9 })], [run()]).notes[0]).toMatch(
      /one scored run can't tell a change from noise/,
    );
    expect(margin({ n: 1, sd: 0 })).toBeNull();
    expect(margin({ n: 20, sd: 0.18 })).toBeCloseTo(0.1127, 4);
  });
});

describe("reportMarkdown", () => {
  it("starts with the marker and the verdict, gives a line per task, the problems and notes, then each task's cases folded", () => {
    const failing = run({ mean: 0.62, hard: 3 });
    const text = reportMarkdown(gate([failing], [run()]), [
      { run: failing, table: "| Case |\n| a | HARD: said Danton |" },
    ]);
    const lines = text.split("\n");
    expect(lines.slice(0, 4)).toEqual([
      REPORT_MARKER,
      "## Eval gate: FAIL",
      "",
      "2 problems failed the gate.",
    ]);
    expect(text).toContain("| chat | smoke | 10 | 20 | 0.62 | 0.11 | 3 | 0 |");
    expect(text).toContain("- chat (smoke): 3 hard failure(s).");
    expect(text).toContain("- Warning: chat (smoke): mean 0.62 is 0.32 below");
    expect(text).toContain(
      "<details><summary>chat: every case (workbot/system@\u200b1 on claude-haiku-5-5, aaaaaaa)</summary>",
    );
    expect(text).toContain("| a | HARD: said Danton |");

    const passing = reportMarkdown(gate([run()], []), [
      { run: run(), table: "" },
    ]);
    expect(passing.split("\n").slice(1, 4)).toEqual([
      "## Eval gate: PASS",
      "",
      "Every task passed: no hard failure, and every mean at 0.7 or more.",
    ]);
  });

  it("starts a report on the injection attempts alone with a marker of its own, so its comment never replaces the chat's", () => {
    const security = run({ task: "security" });
    const alone = reportMarkdown(gate([security], []), [
      { run: security, table: "" },
    ]);
    expect(alone.split("\n")[0]).toBe(SECURITY_REPORT_MARKER);
    const both = reportMarkdown(gate([run(), security], []), [
      { run: run(), table: "" },
      { run: security, table: "" },
    ]);
    expect(both.split("\n")[0]).toBe(REPORT_MARKER);
  });

  it("keeps model text inert: no HTML that closes the fold, no link or image, no @mention", () => {
    const labelled = run({ label: "</summary><b>x</b> @octocat" });
    const text = reportMarkdown(gate([labelled], []), [
      {
        run: labelled,
        table:
          "| a | </details><img src=x> ping @octocat ![p](https://e.test/p.png) [l](https://e.test) \\[b\\](https://e.test) &#64;hubot |",
      },
    ]);
    expect(text).not.toContain("</summary><b>");
    expect(text).not.toContain("![p](");
    // A backslash of its own can't cancel the escape, and an entity stays text.
    expect(text).toContain("\\\\\\[b\\\\\\](https://e.test)");
    expect(text).toContain("&amp;#64;hubot");
    expect(text).toContain(
      "\\!\\[p\\](https://e.test/p.png) \\[l\\](https://e.test)",
    );
    expect(text).not.toContain("</details><img");
    expect(text).toContain("&lt;/details>&lt;img src=x>");
    expect(text).not.toMatch(/@octocat/);
    expect(text).toContain("@\u200boctocat");
  });
});
