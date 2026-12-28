// The data layer in docs/data-layer.md: every measured figure names the reference run
// (R1, dated), what is built is kept apart from what is not, no secret or personal data
// from the real run is in it, and D21, the newest decision, records the choice.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const doc = read("docs/data-layer.md");

/** The doc's `## ` sections, each with its heading. */
const sections = doc
  .split(/^## /m)
  .slice(1)
  .map((text) => ({ heading: text.slice(0, text.indexOf("\n")), text }));

/** A measured figure: a time, a lag, a rate, a count of matches, missed or gone. */
const MEASURED =
  /\b\d[\d,]* ms\b|\b\d+ s\b|\b\d+%|\bmatched \d+ of \d+|\b\d+ missed\b|\b\d+ gone\b/;

describe("docs/data-layer.md", () => {
  it("has the run, the shape, the paths, the rules, the cache, and built kept apart from not built", () => {
    expect(sections.map(({ heading }) => heading)).toEqual([
      "R1, the reference run",
      "The shape",
      "The paths into the copy",
      "The rule table",
      "The cache",
      "Built and not built",
    ]);
    const built = sections.at(-1)!.text;
    expect(built).toMatch(/^\*\*Built,\*\*/m);
    expect(built).toMatch(/^\*\*Not built,\*\*/m);
  });

  it("dates the reference run and names the code and repository it ran on", () => {
    const run = sections[0].text;
    expect(run).toMatch(/\*\*When:\*\* 2026-12-28, 15:56:24 to 15:56:31 UTC/);
    expect(run).toMatch(/\*\*Code:\*\* commit [0-9a-f]{7}/);
    expect(run).toMatch(/\*\*Repository:\*\*/);
  });

  it("puts a measured figure only where the section names the run", () => {
    for (const { heading, text } of sections) {
      if (MEASURED.test(text)) expect(text, heading).toMatch(/\bR1\b/);
    }
  });

  it("gives the paths and the rules a column for what R1 measured", () => {
    for (const heading of ["The paths into the copy", "The rule table"]) {
      const { text } = sections.find((section) => section.heading === heading)!;
      const header = text.split("\n").find((line) => line.startsWith("| "))!;
      expect(header.trim(), heading).toMatch(/\|\s*R1\s*\|$/);
    }
  });

  it("lists the 6 rules of content/rules.json, in their order", () => {
    const { rules } = JSON.parse(read("content/rules.json")) as {
      rules: { id: string }[];
    };
    const { text } = sections.find(
      ({ heading }) => heading === "The rule table",
    )!;
    const ids = [...text.matchAll(/^\| `([a-z0-9-]+)`/gm)].map(([, id]) => id);
    expect(ids).toEqual(rules.map(({ id }) => id));
    expect(ids).toHaveLength(6);
  });
});

describe("what the real run must not leave in the docs", () => {
  const files = [
    "docs/data-layer.md",
    "brain/architecture/decisions.md",
    "docs/architecture.md",
    "README.md",
    "AGENTS.md",
  ];

  it("has no token, secret, email address or phone number", () => {
    for (const file of files) {
      const text = read(file);
      expect(text, file).not.toMatch(/gh[pousr]_[A-Za-z0-9]{20,}|github_pat_/);
      expect(text, file).not.toMatch(/sk-ant-|\b[0-9a-f]{64}\b/);
      expect(text, file).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
      expect(text, file).not.toMatch(/\+?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/);
    }
  });
});

describe("decision D21", () => {
  const decisions = read("brain/architecture/decisions.md");
  const numbers = [...decisions.matchAll(/^## D(\d+)\. /gm)].map(([, n]) =>
    Number(n),
  );
  const d21 = decisions.slice(decisions.indexOf("## D21."));

  it("is the newest decision, after D1 to D20", () => {
    expect(numbers).toEqual(Array.from({ length: 21 }, (_, i) => i + 1));
  });

  it("names its tickets, what it turned down, its price, and the way back", () => {
    for (const field of [
      "Decision",
      "Ticket",
      "Turned down",
      "Price",
      "Revisit",
      "To reverse",
    ])
      expect(d21).toMatch(new RegExp(`\\*\\*${field}:\\*\\* \\S`));
    expect(d21).toMatch(/docs\/data-layer\.md/);
    expect(d21).toMatch(/R1, 2026-12-28/);
  });

  it("is cited in the architecture, the README, the conventions and the backlog", () => {
    for (const file of ["docs/architecture.md", "README.md", "AGENTS.md"]) {
      expect(read(file), file).toMatch(/D21/);
      expect(read(file), file).toMatch(/data-layer\.md/);
    }
    expect(read("docs/backlog.md")).toMatch(/^### Data Layer$/m);
  });
});
