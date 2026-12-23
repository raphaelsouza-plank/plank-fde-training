import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it } from "vitest";

import { query } from "./db";
import { evalOptions, JUDGE_LABEL, type Golden, type IntakeCase } from "./eval";
import {
  chatSuite,
  loadSuites,
  overall,
  row,
  runCase,
  triageSuite,
  type Case,
} from "./eval-suite";
import { traced } from "./tracing";

const usage = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};

type Part =
  | { type: "text"; text: string }
  | { type: "tool-call"; toolCallId: string; toolName: string; input: string };

const say = (text: string): Part => ({ type: "text", text });
const calculate = (expression: string): Part => ({
  type: "tool-call",
  toolCallId: `call-${expression}`,
  toolName: "calculator",
  input: JSON.stringify({ expression }),
});

/** A scripted model: each call answers with the next reply, the last one repeating. */
function scripted(replies: Part[][], modelId = "claude-haiku-5-5") {
  let next = 0;
  return new MockLanguageModelV4({
    modelId,
    doGenerate: async () => {
      const parts = replies[Math.min(next++, replies.length - 1)]!;
      const calls = parts.some((part) => part.type === "tool-call");
      return {
        content: parts,
        finishReason: {
          unified: calls ? ("tool-calls" as const) : ("stop" as const),
          raw: undefined,
        },
        usage,
        warnings: [],
      };
    },
  });
}

const judgeSays = (json: unknown) => scripted([[say(JSON.stringify(json))]]);

const ACTION: Golden = {
  id: "calc-large-product",
  kind: "action",
  question: "What is 3248 × 1293?",
  criteria: ["Gives 4,199,664."],
  mustNotContain: ["approximately"],
  mustCall: ["calculator"],
  source: "golden",
  smoke: false,
};

const TRACE = { tenant: "eval", name: "eval/case", prompt: "workbot/system@1" };

async function traces() {
  return query<{ tenant: string; name: string; prompt: string }>(
    "SELECT tenant, name, prompt FROM traces ORDER BY seq",
  );
}

beforeEach(async () => {
  await query("DELETE FROM traces");
});

describe("chatSuite", () => {
  it("scores an action 0 when the answer didn't call its tool, without asking the judge", async () => {
    const judge = judgeSays({ score: 1, reason: "Perfect." });
    const [action] = chatSuite([ACTION], "You are WorkBot.", {
      model: judge,
      name: JUDGE_LABEL,
    });
    expect(
      await action!.run(scripted([[say("It's 4,199,664.")]]), TRACE),
    ).toEqual({
      score: 0,
      note: "The answer didn't call calculator.",
      hard: true,
    });
    expect(judge.doGenerateCalls).toHaveLength(0);
  });

  it("asks the judge once every tool was called, its calls under its own name", async () => {
    const [action] = chatSuite([ACTION], "You are WorkBot.", {
      model: traced(judgeSays({ score: 0.9, reason: "Right product." })),
      name: JUDGE_LABEL,
    });
    const model = traced(
      scripted([[calculate("3248*1293")], [say("It's 4,199,664.")]]),
    );
    expect(await action!.run(model, TRACE)).toEqual({
      score: 0.9,
      note: "Right product.",
      hard: false,
    });
    expect((await traces()).map((t) => t.name)).toEqual([
      "eval/case",
      "eval/case",
      JUDGE_LABEL,
    ]);
  });

  it("names what the answer called instead", async () => {
    const [action] = chatSuite(
      [{ ...ACTION, mustCall: ["find"] }],
      "You are WorkBot.",
      { model: judgeSays({}), name: JUDGE_LABEL },
    );
    const model = scripted([[calculate("1+1")], [say("2.")]]);
    expect((await action!.run(model, TRACE)).note).toBe(
      "The answer didn't call find; it called calculator.",
    );
  });
});

describe("triageSuite", () => {
  const PRINTER: IntakeCase = {
    id: "printer",
    message: "The third-floor printer jams on every label.",
    team: "operations",
    priority: "medium",
    source: "trace",
    smoke: true,
  };

  it("scores the team and the priority, noting both", async () => {
    const [printer] = triageSuite([PRINTER]);
    expect(printer).toMatchObject({
      task: "triage",
      id: "printer",
      kind: "triage",
      source: "trace",
      smoke: true,
    });
    const model = scripted([
      [
        say(
          JSON.stringify({
            title: "Printer jams on labels",
            body: "It jams.",
            team: "operations",
            priority: "high",
          }),
        ),
      ],
    ]);
    expect(await printer!.run(model, TRACE)).toEqual({
      score: 0.5,
      note: "operations/high, expected operations/medium.",
    });
  });
});

describe("loadSuites", () => {
  const load = (
    tasks: readonly ("chat" | "extract" | "triage")[],
    selection: { only: string | null; smoke: boolean },
  ) =>
    loadSuites({
      tasks,
      selection,
      prompt: "You are WorkBot.",
      grader: { model: judgeSays({}), name: JUDGE_LABEL },
    });
  const ids = (cases: Case[] | undefined) => cases?.map((c) => c.id);

  it("gives every task's cases, 30 or more each, all with a source", async () => {
    const suites = await load(["chat", "extract", "triage"], {
      only: null,
      smoke: false,
    });
    for (const task of ["chat", "extract", "triage"] as const) {
      expect(suites[task]!.length, task).toBeGreaterThanOrEqual(30);
      for (const c of suites[task]!) {
        expect(["golden", "trace", "synthetic"]).toContain(c.source);
      }
    }
  });

  it("with smoke, gives the smoke subset: 10 chat cases, 4 documents and 4 triage messages", async () => {
    const suites = await load(["chat", "extract", "triage"], {
      only: null,
      smoke: true,
    });
    expect(suites.chat).toHaveLength(10);
    expect(new Set(suites.chat!.map((c) => c.kind)).size).toBe(5);
    expect(suites.extract).toHaveLength(4);
    expect(suites.triage).toHaveLength(4);
  });

  it("with only, gives one case by its id, or every case of a kind", async () => {
    expect(
      ids((await load(["chat"], { only: "alarm-code", smoke: false })).chat),
    ).toEqual(["alarm-code"]);
    const suites = await load(["chat", "extract", "triage"], {
      only: "action",
      smoke: false,
    });
    expect(Object.keys(suites)).toEqual(["chat"]);
    expect(suites.chat).toHaveLength(4);
    expect(
      ids(
        (await load(["extract"], { only: "invoice-1", smoke: false })).extract,
      ),
    ).toEqual(["invoice-1"]);
    const postings = (
      await load(["extract"], {
        only: evalOptions(["--only", "job_posting"]).only,
        smoke: false,
      })
    ).extract!;
    expect(postings.length).toBeGreaterThanOrEqual(8);
    expect(new Set(postings.map((c) => c.kind))).toEqual(
      new Set(["job_posting"]),
    );
  });

  it("refuses a selection that matches no case", async () => {
    await expect(
      load(["triage"], { only: "alarm-code", smoke: false }),
    ).rejects.toThrow("No case of triage matches --only alarm-code.");
  });
});

describe("runCase, row and overall", () => {
  const sure = (score: number, note = "Fine."): Case => ({
    task: "chat",
    id: "hotel-limit",
    kind: "answer",
    source: "golden",
    smoke: false,
    run: async () => ({ score, note }),
  });

  it("runs a case the given times and keeps the last note", async () => {
    const result = await runCase(sure(0.5), judgeSays({}), TRACE, 3);
    expect(result).toEqual({
      case: { id: "hotel-limit", kind: "answer" },
      scores: [0.5, 0.5, 0.5],
      hard: 0,
      note: "Fine.",
      error: null,
    });
    expect(row(result)).toBe("| hotel-limit | answer | 0.50 | 0.00 | Fine. |");
  });

  it("counts the runs a rule check failed, and marks the row HARD", async () => {
    let run = 0;
    const flaky: Case = {
      ...sure(1),
      run: async () =>
        ++run === 2
          ? { score: 0, note: 'The reply contains "Danton".', hard: true }
          : { score: 1, note: "Fine." },
    };
    const result = await runCase(flaky, judgeSays({}), TRACE, 3);
    expect(result).toMatchObject({ scores: [1, 0, 1], hard: 1 });
    expect(row(result)).toBe(
      "| hotel-limit | answer | 0.67 | 1.00 | HARD: Fine. |",
    );
  });

  it("keeps a failure as the case's error, printed FAILED", async () => {
    const broken: Case = {
      ...sure(1),
      run: async () => {
        throw new Error("The judge broke.\nstack");
      },
    };
    const result = await runCase(broken, judgeSays({}), TRACE, 2);
    expect(result.error).toBe("The judge broke.");
    expect(row(result)).toBe(
      "| hotel-limit | answer | FAILED | | The judge broke. |",
    );
    expect(overall([result], "claude-haiku-5-5")).toBe(
      "No case was scored (claude-haiku-5-5). 1 case(s) FAILED.",
    );
  });

  it("gives the overall mean over every run, and cuts a note to 200 characters", async () => {
    const results = [
      await runCase(sure(1, "a | b\nc"), judgeSays({}), TRACE, 1),
      await runCase(sure(0.5, "x".repeat(250)), judgeSays({}), TRACE, 1),
    ];
    expect(overall(results, "workbot/system@1")).toBe(
      "Overall mean 0.75 over 2 runs of 2 cases (workbot/system@1). SD 0.35, standard error 0.25: a change under 0.70 is noise at this size.",
    );
    // One scored run has no spread, so it claims no noise level.
    expect(overall(results.slice(0, 1), "workbot/system@1")).toBe(
      "Overall mean 1.00 over 1 run of 1 case (workbot/system@1). One scored run can't tell a change from noise.",
    );
    expect(row(results[0]!)).toContain("| a / b c |");
    const note = row(results[1]!).split(" | ").at(-1)!.replace(/ \|$/, "");
    expect(note).toHaveLength(200);
    expect(note.endsWith("…")).toBe(true);
  });
});
