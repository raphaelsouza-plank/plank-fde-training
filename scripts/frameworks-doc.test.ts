import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

describe("docs/frameworks.md", () => {
  const doc = read("docs/frameworks.md");

  it("holds the 18 runs, a row each: every framework on every topic", () => {
    const topics = (
      JSON.parse(read("content/eval/topics.json")) as { id: string }[]
    ).map((topic) => topic.id);
    const rows = [
      ...doc.matchAll(/^\| ([a-z-]+) +\| (langgraph|claude|openai) +\|/gm),
    ].map(([, topic, framework]) => `${framework}-${topic}`);

    expect(rows).toHaveLength(18);
    expect(new Set(rows).size).toBe(18);
    for (const framework of ["langgraph", "claude", "openai"]) {
      for (const topic of topics)
        expect(rows).toContain(`${framework}-${topic}`);
    }
  });

  it("names the choice and its 2 reasons", () => {
    expect(doc).toMatch(/## What each framework made easier and harder/);
    expect(doc).toMatch(/## What WorkBot uses/);
    expect(doc).toMatch(/for 2 reasons:/);
    expect(doc).toMatch(
      /1\. Its checkpoints live in the Postgres the app already has/,
    );
    expect(doc).toMatch(
      /2\. Its graph can be drawn and tested with a scripted model/,
    );
  });
});

describe("decision D16", () => {
  it("is in the brain and in docs/architecture.md", () => {
    const decisions = read("brain/architecture/decisions.md");
    const d16 = decisions.slice(decisions.indexOf("## D16."));
    expect(d16).toMatch(/^## D16\. /);
    for (const point of [
      "the product keeps its own agent loop",
      "The Claude Agent SDK stays on\n  the explainer",
      "LangGraph.js is the framework for the first agent that must pause for a person",
      "The OpenAI Agents SDK is a pattern\n  to copy, not a product dependency",
    ]) {
      expect(d16).toContain(point);
    }
    expect(read("docs/architecture.md")).toMatch(/D16/);
  });
});
