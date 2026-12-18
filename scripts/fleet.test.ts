// The fleet's task file and its file command: every task is a closed brief with the
// Task form's fields, no two tasks change the same file, every one names the test to
// write first, and filing checks everything before it files and never files a task twice.

import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { FIELDS, LABEL, fileTasks, issueBody, parseTasks } from "./fleet.mjs";

const ROOT = path.join(import.meta.dirname, "..");
const taskFile = readFileSync(path.join(ROOT, "docs/fleet-tasks.md"), "utf8");

/** A task section with every field; `omit` leaves one out. */
const section = (
  title: string,
  changes: string[],
  { omit, test = changes.at(-1) }: { omit?: string; test?: string } = {},
) =>
  [
    `## ${title}`,
    ...FIELDS.filter((name) => name !== omit).map((name) => {
      const bodies: Record<string, string> = {
        Constraints: `- Changes only: ${changes.map((file) => `\`${file}\``).join(", ")}.`,
        Test: `Write first: \`${test}\`, "it works", asserts \`expect(x).toBe(1)\`.`,
      };
      return `### ${name}\n\n${bodies[name] ?? `${name} of ${title}.`}`;
    }),
  ].join("\n\n");

/** A fake gh that records each call and answers the open fleet issues' titles. */
function fakeGh(openTitles: string[] = []) {
  const calls: { args: string[]; input?: string }[] = [];
  const run = (args: string[], input?: string) => {
    calls.push({ args, input });
    return args[0] === "issue" && args[1] === "list"
      ? JSON.stringify(openTitles.map((title) => ({ title })))
      : "";
  };
  const created = () =>
    calls.filter(({ args }) => args[0] === "issue" && args[1] === "create");
  return { run, calls, created };
}

describe("docs/fleet-tasks.md", () => {
  const tasks = parseTasks(taskFile);

  it("has 50 tasks, each with Goal, Acceptance criteria, Constraints, Related code and docs, and Test", () => {
    expect(tasks).toHaveLength(50);
    for (const task of tasks) expect(Object.keys(task.fields)).toEqual(FIELDS);
  });

  it("never has two tasks change the same file", () => {
    const files = tasks.flatMap((task) => task.changes);
    expect(new Set(files).size).toBe(files.length);
  });

  it("names, in every task, the test file to write first and the assertion it makes", () => {
    // parseTasks refuses a Test that doesn't open "Write first: `….test.ts`" and say
    // what it asserts, or names a file the task doesn't change.
    expect(tasks.map(({ fields }) => fields.Test.slice(0, 13))).toEqual(
      tasks.map(() => "Write first: "),
    );
  });

  it("comes from docs/fleet-survey.md: 25 candidates in each of 3 areas, the kept ones the survey's tasks, and 4 Day 21 findings", () => {
    const survey = readFileSync(
      path.join(ROOT, "docs/fleet-survey.md"),
      "utf8",
    );
    /** A table row's cells, for the rows under a `### ` or `## ` heading. */
    const rowsUnder = (heading: string) => {
      const start = survey.indexOf(`${heading}\n`);
      const end = survey.indexOf("\n#", start + heading.length);
      return survey
        .slice(start, end === -1 ? undefined : end)
        .split("\n")
        .filter((line) => /^\| (?!Task |#|-)/.test(line))
        .map((line) =>
          line
            .split("|")
            .slice(1, -1)
            .map((cell) => cell.trim()),
        );
    };
    const AREAS = [
      "Libraries, routes and workflows",
      "CLIs, docs, the site and the eval sets",
      "Pages and components",
    ];
    let kept = 0;
    for (const area of AREAS) {
      const rows = rowsUnder(`### ${area}`);
      expect(
        rows.map(([n]) => Number(n)),
        area,
      ).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
      for (const [n, title] of rows.filter((row) => row[3] === "Kept")) {
        const task = tasks.find((t) => t.title === title);
        expect(
          task?.fields.Constraints.toLowerCase(),
          `${area} ${n}`,
        ).toContain(`source: survey, ${area.toLowerCase()}, candidate ${n}.`);
        kept += 1;
      }
    }
    const day21 = rowsUnder("## Day 21 review findings: 4 tasks").map(
      ([title]) => title,
    );
    expect(day21).toHaveLength(4);
    for (const title of day21) {
      expect(
        tasks.find((t) => t.title === title)?.fields.Constraints,
        title,
      ).toMatch(/Source: Day 21 review/);
    }
    expect(kept + day21.length).toBe(tasks.length);
  });
});

describe("parseTasks", () => {
  it("reads each section's title, fields and changed files", () => {
    const [task] = parseTasks(section("Fix a", ["src/a.ts", "src/a.test.ts"]));
    expect(task.title).toBe("Fix a");
    expect(task.changes).toEqual(["src/a.ts", "src/a.test.ts"]);
  });

  it("rejects a task missing a field, an empty file, and a test it doesn't change or doesn't open with Write first", () => {
    expect(() =>
      parseTasks(section("A", ["a.test.ts"], { omit: "Test" })),
    ).toThrow(
      /A: its fields must be Goal, .*\(found Goal, Acceptance criteria, Constraints, Related code and docs\)/,
    );
    expect(() => parseTasks("# Nothing here\n")).toThrow(
      /no `## ` task sections/,
    );
    expect(() =>
      parseTasks(section("A", ["a.ts"], { test: "b.test.ts" })),
    ).toThrow(/A: its test file b\.test\.ts isn't among the files it changes/);
    expect(() =>
      parseTasks(
        section("A", ["a.test.ts"]).replace(/asserts .*$/m, "checks it."),
      ),
    ).toThrow(/A: Test doesn't open "Write first/);
  });

  it("rejects a Changes only line it can't read whole, and paths that aren't plain files", () => {
    const withLine = (line: string) =>
      section("A", ["a.test.ts"]).replace(/^- Changes only: .*$/m, line);
    expect(() =>
      parseTasks(withLine("- Changes only: `a.test.ts`, src/shared.ts.")),
    ).toThrow(/A: Changes only must list backticked paths/);
    expect(() =>
      parseTasks(
        withLine(
          "- Changes only: `a.test.ts`.\n- Changes only: `src/shared.ts`.",
        ),
      ),
    ).toThrow(/A: Constraints has more than one Changes only line/);
    for (const file of ["./src/a.ts", "src/", "src/*.ts", "src/../a.ts"]) {
      expect(() =>
        parseTasks(withLine(`- Changes only: \`${file}\`, \`a.test.ts\`.`)),
      ).toThrow(/isn't a plain path from the repository's root to a file/);
    }
  });

  it("rejects two tasks on one file, case folded, a repeated field and an untitled section", () => {
    expect(() =>
      parseTasks(
        [
          section("A", ["shared.ts", "a.test.ts"]),
          section("B", ["shared.ts", "b.test.ts"]),
        ].join("\n\n"),
      ),
    ).toThrow(/shared\.ts is changed by both "A" and "B"/);
    expect(() =>
      parseTasks(
        [
          section("A", ["src/Shared.ts", "a.test.ts"]),
          section("B", ["src/shared.ts", "b.test.ts"]),
        ].join("\n\n"),
      ),
    ).toThrow(/src\/shared\.ts is changed by both "A" and "B"/);
    expect(() =>
      parseTasks(
        section("A", ["a.test.ts"]).replace(
          "### Goal",
          "### Goal\n\nOne.\n\n### Goal",
        ),
      ),
    ).toThrow(/A: Goal appears twice/);
    expect(() => parseTasks(section("", ["a.test.ts"]))).toThrow(
      /A `## ` heading has no title/,
    );
  });
});

describe("fileTasks", () => {
  const two = [section("A", ["a.test.ts"]), section("B", ["b.test.ts"])].join(
    "\n\n",
  );

  it("files one issue per task, labeled fleet, with the form's fields as its body", () => {
    const gh = fakeGh();
    expect(fileTasks(two, gh.run)).toEqual({ filed: ["A", "B"], skipped: [] });
    expect(gh.created().map(({ args }) => args)).toEqual([
      ["issue", "create", "--title", "A", "--label", LABEL, "--body-file", "-"],
      ["issue", "create", "--title", "B", "--label", LABEL, "--body-file", "-"],
    ]);
    const [task] = parseTasks(two);
    expect(gh.created()[0].input).toBe(issueBody(task));
    expect(issueBody(task).match(/^### .+$/gm)).toEqual([
      ...FIELDS.map((name) => `### ${name}`),
      "### Session link",
    ]);
  });

  it("never files a second issue for a task whose title is already open under the label", () => {
    const gh = fakeGh(["A"]);
    expect(fileTasks(two, gh.run)).toEqual({ filed: ["B"], skipped: ["A"] });
    expect(gh.created()).toHaveLength(1);
  });

  it("files nothing when the open fleet issues may not all have been read", () => {
    const gh = fakeGh(Array.from({ length: 1000 }, (_, i) => `Task ${i}`));
    expect(() => fileTasks(two, gh.run)).toThrow(
      /1000 or more open fleet issues/,
    );
    expect(gh.created()).toEqual([]);
  });

  it("files nothing, and never calls gh, when any section is missing a field or names no test", () => {
    const gh = fakeGh();
    const broken = [
      section("A", ["a.test.ts"]),
      section("B", ["b.ts"], { test: "" }),
    ].join("\n\n");
    expect(() => fileTasks(broken, gh.run)).toThrow(
      /B: Test doesn't open "Write first/,
    );
    expect(() =>
      fileTasks(
        [
          section("A", ["a.test.ts"]),
          section("B", ["b.test.ts"], { omit: "Goal" }),
        ].join("\n\n"),
        gh.run,
      ),
    ).toThrow(/B: its fields must be/);
    expect(gh.calls).toEqual([]);
  });
});
