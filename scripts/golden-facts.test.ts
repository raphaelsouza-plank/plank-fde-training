// Keeps the chat eval's answer cases honest: every figure they expect ($N, N days, N
// working days or N unused days) is stated in a document the web chat reads (faq and
// policies), as src/lib/compare-retrieval.test.ts does for the retrieval questions. A
// policy change that leaves golden.json behind fails here, naming the case.

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.join(import.meta.dirname, "..");
const SECTIONS = ["faq", "policies"];

/** A dollar amount, or a count of days, working days or unused days. */
const FIGURE = /\$\d+(?:,\d{3})*(?:\.\d+)?|\b\d+ (?:unused |working )?days?\b/g;

type Missing = { id: string; figure: string };

/** Text with every run of whitespace, line breaks included, as one space. */
const squash = (text: string) => text.replace(/\s+/g, " ");

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a document states the figure whole: "$30" isn't in "$300", nor "5 days" in "25 days". */
const states = (doc: string, figure: string) =>
  new RegExp(`(?<![\\d,.])${escape(figure)}(?![\\d]|[,.]\\d)`).test(doc);

/** The figures in each case's criteria that no document states, with the case's id. */
function missingFigures(
  criteria: Record<string, string[]>,
  docs: string[],
): Missing[] {
  const texts = docs.map(squash);
  return Object.entries(criteria).flatMap(([id, lines]) => {
    const figures = new Set(
      lines.flatMap((line) => squash(line).match(FIGURE) ?? []),
    );
    return [...figures]
      .filter((figure) => !texts.some((text) => states(text, figure)))
      .map((figure) => ({ id, figure }));
  });
}

const golden = JSON.parse(
  readFileSync(path.join(ROOT, "content/eval/golden.json"), "utf8"),
) as { id: string; kind: string; source: string; criteria: string[] }[];

const answerCriteria = Object.fromEntries(
  golden
    .filter((golden) => golden.kind === "answer")
    .map((golden) => [golden.id, golden.criteria]),
);

const knowledge = SECTIONS.flatMap((section) => {
  const folder = path.join(ROOT, "content/knowledge", section);
  return readdirSync(folder)
    .filter((file) => file.endsWith(".md"))
    .map((file) => readFileSync(path.join(folder, file), "utf8"));
});

describe("missingFigures", () => {
  const docs = [
    "Everyone gets 25 days of paid vacation.",
    "Hotels up to $300 a night; claims within 30 days, decided within 5 working days.",
  ];

  it("names the case and the figure no document states", () => {
    expect(missingFigures({ "vacation-days": ["Says 26 days"] }, docs)).toEqual(
      [{ id: "vacation-days", figure: "26 days" }],
    );
  });

  it("finds dollars, days and working days, and passes the ones stated", () => {
    expect(
      missingFigures(
        {
          a: ["Says 25 days, $300, 30 days and 5 working days."],
          b: ["Says $250 and 7 working days."],
        },
        docs,
      ),
    ).toEqual([
      { id: "b", figure: "$250" },
      { id: "b", figure: "7 working days" },
    ]);
  });

  it("finds unused days and a single day", () => {
    expect(
      missingFigures(
        { e: ["Says 5 unused days carry over, and 1 day."] },
        docs,
      ),
    ).toEqual([
      { id: "e", figure: "5 unused days" },
      { id: "e", figure: "1 day" },
    ]);
  });

  it("doesn't take a figure for part of a longer one", () => {
    expect(
      missingFigures({ c: ["Says $30 and 5 days."] }, docs).map(
        (missing) => missing.figure,
      ),
    ).toEqual(["$30", "5 days"]);
  });

  it("reads a figure split across lines", () => {
    expect(missingFigures({ d: ["Says 25\ndays"] }, docs)).toEqual([]);
  });
});

describe("the golden set's answer cases", () => {
  it("include the 5 hand-written answer cases, each with a figure to check", () => {
    const handWritten = golden.filter(
      (golden) => golden.kind === "answer" && golden.source === "golden",
    );
    expect(handWritten).toHaveLength(5);
    for (const { id, criteria } of handWritten)
      expect(criteria.join(" ").match(FIGURE), id).not.toBeNull();
  });

  it("every figure an answer case expects is in faq or policies", () => {
    expect(knowledge.length).toBeGreaterThan(0);
    const missing = missingFigures(answerCriteria, knowledge);
    expect(
      missing,
      missing.map(({ id, figure }) => `${id}: ${figure}`).join(", "),
    ).toEqual([]);
  });

  it("fails, naming the case, when a figure changes to one no document states", () => {
    const changed = {
      ...answerCriteria,
      "hotel-limit": answerCriteria["hotel-limit"]!.map((line) =>
        line.replace("$300", "$350"),
      ),
    };
    expect(missingFigures(changed, knowledge)).toEqual([
      { id: "hotel-limit", figure: "$350" },
    ]);
  });

  it("checks the vacation case's carry-over figure too", () => {
    const changed = {
      ...answerCriteria,
      "vacation-days": answerCriteria["vacation-days"]!.map((line) =>
        line.replace("5 unused days", "7 unused days"),
      ),
    };
    expect(missingFigures(changed, knowledge)).toEqual([
      { id: "vacation-days", figure: "7 unused days" },
    ]);
  });
});
