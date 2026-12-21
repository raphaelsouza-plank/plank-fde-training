// Keeps the pull request template's Checks list in step with the commands CI's main job
// runs, in the same order.

import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = path.join(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

type Workflow = { jobs: Record<string, { steps: { run?: string }[] }> };

/** The main job's `pnpm` steps, leaving out `pnpm install`. */
function ciCommands() {
  const workflow = parse(read(".github/workflows/check.yml")) as Workflow;
  return workflow.jobs.check.steps
    .flatMap((step) => (step.run ? [step.run.trim()] : []))
    .filter(
      (run) => run.startsWith("pnpm ") && !run.startsWith("pnpm install"),
    );
}

/** The backticked commands under `## Checks`, up to the next heading. */
function checklistCommands() {
  const text = read(".github/pull_request_template.md");
  const section = text.slice(text.indexOf("## Checks")).split("\n").slice(1);
  const end = section.findIndex((line) => line.startsWith("## "));
  return (end === -1 ? section : section.slice(0, end)).flatMap((line) => {
    const match = /^- \[[ x]\] `([^`]+)`/.exec(line);
    return match ? [match[1]] : [];
  });
}

describe("the pull request template", () => {
  it("lists CI's gate commands under Checks, in CI's order", () => {
    const expected = [
      "pnpm check",
      "pnpm test:unit",
      "pnpm test scripts",
      "pnpm build",
      "pnpm --filter workbot-site build",
      "pnpm test:e2e",
    ];
    expect(ciCommands()).toEqual(expected);
    expect(checklistCommands()).toEqual(expected);
  });
});
