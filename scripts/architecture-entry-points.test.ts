// Keeps the architecture diagram's entry points complete: every terminal command in
// package.json is named in the Terminal node of docs/architecture.md.

import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.join(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

const scripts: Record<string, string> = JSON.parse(
  read("package.json"),
).scripts;
const terminalLine = read("docs/architecture.md")
  .split("\n")
  .find((line) => line.trim().startsWith('term["Terminal'));

describe("docs/architecture.md entry points", () => {
  it("names every terminal command", () => {
    expect(terminalLine, "the diagram has no Terminal node").toBeDefined();
    const commands = Object.entries(scripts)
      .filter(([, command]) => command.includes("cli/"))
      .map(([name]) => name);
    expect(commands.length).toBeGreaterThan(0);
    // A whole name between separators, so `eval` isn't found inside `extract:eval`.
    const named = (name: string) =>
      new RegExp(`(^|[\\s,>])${name}(?=[\\s,<"]|$)`).test(terminalLine!);
    const missing = commands.filter((name) => !named(name));
    expect(missing).toEqual([]);
  });
});
