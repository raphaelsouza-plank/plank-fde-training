// docs/overview.md, written by /overview: its 8 sections in order, every path it names is
// in the repository, every decision it cites is in the brain, and it holds no ticket id or
// emoji.
import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

const SECTIONS = [
  "WorkBot in one paragraph",
  "What a person can do",
  "How it fits together",
  "The map of the repository",
  "The key decisions",
  "Safety and cost",
  "How it is built",
  "What is not built yet",
];

/** A repository path in backticks: no leading slash (that is a page), no spaces. */
const PATH = /^\.?[\w-]+(\/[\w.-]+)*\/?$/;

describe("docs/overview.md", () => {
  const doc = read("docs/overview.md");

  it("has the 8 sections, in order", () => {
    expect([...doc.matchAll(/^## (.+)$/gm)].map(([, title]) => title)).toEqual(
      SECTIONS,
    );
  });

  it("names only paths that exist", () => {
    const paths = [...doc.matchAll(/`([^`\n]+)`/g)]
      .map(([, text]) => text)
      .filter((text) => PATH.test(text) && /[/.]/.test(text));
    expect(paths.length).toBeGreaterThan(20);
    for (const path of paths) expect(existsSync(path), path).toBe(true);
  });

  it("cites only decisions that exist, and at least 8", () => {
    const decisions = read("brain/architecture/decisions.md");
    const cited = new Set([...doc.matchAll(/\bD(\d+)\b/g)].map(([d]) => d));
    expect(cited.size).toBeGreaterThanOrEqual(8);
    for (const d of cited)
      expect(decisions, d).toMatch(new RegExp(`^## ${d}\\. `, "m"));
  });

  it("holds no ticket id or emoji, and is shorter than the plain-words guide", () => {
    expect(doc).not.toMatch(/\bWB-\d+/);
    expect(doc).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(doc.split("\n").length).toBeLessThan(
      read("docs/explain-like-five.md").split("\n").length,
    );
  });
});

describe("the /overview skill", () => {
  it("is offered to Claude Code, Codex and OpenCode", () => {
    expect(existsSync(".claude/skills/overview/SKILL.md")).toBe(true);
    expect(read(".codex/config.toml")).toMatch(/name = "overview"/);
    expect(existsSync(".opencode/commands/overview.md")).toBe(true);
  });
});
