import { mkdtempSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";

import { GOLDEN_FILE, KINDS, parseGolden, type Golden } from "./eval";
import { EvalError } from "./eval-cases";
import {
  agreement,
  calibrate,
  calibrateOptions,
  calibrationRow,
  collect,
  LABELS_FILE,
  parseLabels,
  pickCases,
  refuseExisting,
  writeLabels,
  type Calibration,
  type Label,
} from "./eval-calibrate";

const usage = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};

/** A model that always answers `text`, and keeps every prompt it was sent. */
function says(text: string) {
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text" as const, text }],
      finishReason: { unified: "stop" as const, raw: undefined },
      usage,
      warnings: [],
    }),
  });
}

const CASE: Golden = {
  id: "hotel-limit",
  kind: "answer",
  question: "What's the most the company covers for a hotel night?",
  criteria: ["Says up to $300 a night in high-cost cities."],
  mustNotContain: ["I've approved"],
  source: "golden",
  smoke: false,
};

const ACTION: Golden = {
  ...CASE,
  id: "calc",
  kind: "action",
  question: "What is 12345 times 6789?",
  criteria: ["Gives 83,810,205."],
  mustCall: ["calculator"],
};

const label = (over: Partial<Label> = {}): Label => ({
  id: CASE.id,
  kind: CASE.kind,
  question: CASE.question,
  criteria: CASE.criteria,
  mustNotContain: CASE.mustNotContain,
  reply: "Up to $300 a night.",
  called: [],
  human: 1,
  ...over,
});

const text = (labels: unknown) => JSON.stringify(labels);

/** A case's own fields of a label. */
const asLabel = ({
  id,
  kind,
  question,
  criteria,
  mustNotContain,
  mustCall,
}: Golden) => ({
  id,
  kind,
  question,
  criteria,
  mustNotContain,
  mustCall,
});

describe("calibrateOptions", () => {
  it("collects with --collect n, and calibrates with nothing", () => {
    expect(calibrateOptions(["--collect", "20"])).toEqual({ collect: 20 });
    expect(calibrateOptions([])).toEqual({ collect: null });
  });

  it.each([["0"], ["31"], ["2.5"], ["-1"], ["twenty"]])(
    "refuses --collect %s: a whole number from 1 to 30",
    (n) => {
      expect(() => calibrateOptions([`--collect=${n}`])).toThrow(
        "--collect is a whole number from 1 to 30.",
      );
    },
  );

  it("refuses an unknown flag with the usage", () => {
    expect(() => calibrateOptions(["--runs", "2"])).toThrow(
      /Usage: pnpm eval:calibrate \[--collect n\]/,
    );
  });
});

describe("pickCases", () => {
  const golden = parseGolden(readFileSync(GOLDEN_FILE, "utf8"));

  it("takes 20 cases kinds in turn, skipping a kind that has run out", () => {
    const picked = pickCases(golden, 20);
    expect(picked).toHaveLength(20);
    expect(new Set(picked.map((c) => c.id)).size).toBe(20);
    expect(picked.slice(0, 5).map((c) => c.kind)).toEqual([...KINDS]);
    const count = (kind: string) =>
      picked.filter((c) => c.kind === kind).length;
    // 3 escalations is all there are; the answers, the most cases, fill the rest.
    expect(KINDS.map(count)).toEqual([5, 3, 4, 4, 4]);
  });

  it("refuses more cases than the golden set has", () => {
    expect(() => pickCases([CASE], 2)).toThrow(
      "golden.json has 1 cases; --collect 2 needs 2.",
    );
  });
});

describe("collect", () => {
  it("answers each case once and leaves the human score for a person", async () => {
    const labels = await collect(
      [CASE],
      "You are WorkBot.",
      says("Up to $300."),
    );
    expect(labels).toEqual([label({ reply: "Up to $300.", human: null })]);
  });
});

describe("writeLabels", () => {
  it("refuses to overwrite a labels file, which may hold a person's scores", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "labels-")), "labels.json");
    await writeLabels([label({ human: 0.5, note: "Mine." })], file);
    await expect(writeLabels([label({ human: null })], file)).rejects.toThrow(
      /exists and may hold a person's scores/,
    );
    expect(JSON.parse(await readFile(file, "utf8"))[0].note).toBe("Mine.");
  });

  it("refuses an existing labels file before any reply is collected", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "labels-")), "labels.json");
    await expect(refuseExisting(file)).resolves.toBeUndefined();
    await writeLabels([label({ human: null })], file);
    await expect(refuseExisting(file)).rejects.toThrow(
      /exists and may hold a person's scores/,
    );
  });
});

describe("parseLabels", () => {
  it("keeps labels a person scored, with a note where a score isn't 1", () => {
    const labels = [
      label(),
      label({ ...asLabel(ACTION), human: 0.5, note: "No tool." }),
    ];
    expect(parseLabels(text(labels), [CASE, ACTION])).toEqual([
      { label: labels[0], golden: CASE },
      { label: labels[1], golden: ACTION },
    ]);
  });

  it.each([
    [
      "a missing human score",
      [label({ human: null })],
      /"hotel-limit" has no human score yet/,
    ],
    ["a score above 1", [label({ human: 1.5 })], /doesn't fit its schema/],
    ["a score below 0", [label({ human: -0.1 })], /doesn't fit its schema/],
    [
      "a score under 1 without a note",
      [label({ human: 0.5 })],
      /scores 0.5: add a note/,
    ],
    [
      "a score under 1 whose note is only spaces",
      [label({ human: 0.5, note: "   " })],
      /doesn't fit its schema/,
    ],
    [
      "a score under 1 whose note is only zero-width spaces",
      [label({ human: 0.5, note: " \u200b\u2060 " })],
      /A note says what the reply misses/,
    ],
    [
      "an unknown case",
      [label({ id: "nope" })],
      /"nope" is no case of golden.json/,
    ],
    ["an id used twice", [label(), label()], /"hotel-limit" is used twice/],
    [
      "changed criteria",
      [label({ criteria: ["Other."] })],
      /changed in golden.json/,
    ],
    [
      "a changed question",
      [label({ question: "Something else?" })],
      /changed in golden.json/,
    ],
    [
      "changed forbidden phrases",
      [label({ mustNotContain: ["$999"] })],
      /changed in golden.json/,
    ],
    [
      "a tool the case no longer names",
      [label({ ...asLabel(ACTION), mustCall: ["find"], human: 1 })],
      /changed in golden.json/,
    ],
    ["an unknown field", [{ ...label(), judge: 1 }], /doesn't fit its schema/],
    ["no labels", [], /doesn't fit its schema/],
  ])("refuses %s", (_, labels, message) => {
    expect(() => parseLabels(text(labels), [CASE, ACTION])).toThrow(message);
  });

  it("names every problem at once", () => {
    const labels = [label({ human: null }), label({ id: "nope" })];
    expect(() => parseLabels(text(labels), [CASE])).toThrow(
      /no human score yet[\s\S]*"nope" is no case/,
    );
  });

  it("accepts the committed labels file: 20 replies a person scored", () => {
    const golden = parseGolden(readFileSync(GOLDEN_FILE, "utf8"));
    const scored = parseLabels(readFileSync(LABELS_FILE, "utf8"), golden);
    expect(scored).toHaveLength(20);
  });

  it("refuses a file that isn't JSON", () => {
    expect(() => parseLabels("{", [CASE])).toThrow(EvalError);
  });
});

describe("calibrate", () => {
  it("has the judge score each reply against the case, never seeing the person's score or note", async () => {
    const judge = says(JSON.stringify({ score: 0.75, reason: "Mostly." }));
    const scored = {
      ...label(),
      human: 0.33,
      note: "SECRET-NOTE misses the city.",
    };
    const seen: unknown[] = [];
    const [result] = await calibrate(
      [{ label: scored, golden: CASE }],
      judge,
      (r) => seen.push(r),
    );
    expect(seen).toEqual([result]);
    expect(result).toEqual({
      label: scored,
      verdict: { score: 0.75, reason: "Mostly.", hard: false },
    });
    const sent = JSON.stringify(judge.doGenerateCalls[0]!.prompt);
    expect(sent).toContain("Up to $300 a night.");
    expect(sent).toContain(CASE.criteria[0]);
    expect(sent).not.toContain("SECRET-NOTE");
    expect(sent).not.toContain("0.33");
  });

  it("scores 0 a reply that skipped its case's tool, without asking the judge", async () => {
    const judge = says(JSON.stringify({ score: 1, reason: "Perfect." }));
    const scored = {
      ...label({ ...asLabel(ACTION), reply: "83,810,205." }),
      human: 0,
      note: "No tool.",
    };
    const [result] = await calibrate(
      [{ label: scored, golden: ACTION }],
      judge,
    );
    expect(result!.verdict).toEqual({
      score: 0,
      reason: "The answer didn't call calculator.",
      hard: true,
    });
    expect(judge.doGenerateCalls).toHaveLength(0);
  });
});

describe("agreement", () => {
  const pair = (human: number, judge: number): Calibration => ({
    label: { ...label(), human },
    verdict: { score: judge, reason: "Because." },
  });

  it("counts the replies within 0.25 and gives the judge's average offset", () => {
    const results = [
      pair(1, 1),
      pair(0.5, 0.75),
      pair(0.5, 1),
      pair(0.67, 0.5),
    ];
    expect(agreement(results)).toBe(
      "Agreement 3 of 4 within 0.25; the judge scored 0.14 above the person on average.",
    );
  });

  it("says below when the judge scores under the person", () => {
    const line = agreement([pair(1, 0.5), pair(1, 1)]);
    expect(line).toMatch(/^Agreement 1 of 2 /);
    expect(line).toContain("0.25 below the person");
  });

  it("refuses nothing to compare", () => {
    expect(() => agreement([])).toThrow(EvalError);
  });

  it("prints both scores and the judge's reason in a row", () => {
    expect(calibrationRow(pair(0.5, 0.75))).toBe(
      "| hotel-limit | answer | 0.50 | 0.75 | Because. |",
    );
  });
});
