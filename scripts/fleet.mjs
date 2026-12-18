// The fleet: tasks small enough for one coding agent each, run side by side.
//
//   node scripts/fleet.mjs file docs/fleet-tasks.md
//
// files one GitHub issue per `## ` section of the task file, labeled fleet, with the
// Task form's fields as its body. Every section is checked before anything is filed: a
// missing field, a test that names no test file, or a file two tasks both change stops
// the run. A task whose title already has an open fleet issue is skipped, so a second
// run files only what is new.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The Task form's field labels, in order: the issue body's headings.
 *
 * @type {string[]}
 */
const FORM = parse(
  readFileSync(path.join(ROOT, ".github/ISSUE_TEMPLATE/task.yml"), "utf8"),
).body.map((field) => field.attributes.label);

/** A task's fields: the form's, but the session link, which a run fills in later. */
export const FIELDS = FORM.filter((label) => label !== "Session link");

export const LABEL = "fleet";

/** The most open fleet issues one `gh issue list` reads. */
const LIST_LIMIT = 1000;

/** The Changes only line's list: backticked paths, comma-separated, ending in ".". */
const FILE_LIST = /^`[^`]+`(, `[^`]+`)*\.$/;

/** A file's path from the repository's root: no `./`, `..`, `/` at either end or glob. */
const isPlainPath = (file) =>
  !/[*\s]/.test(file) &&
  file.split("/").every((part) => part && part !== "." && part !== "..");

/** The Test field's opening: the test file to write first, then what it asserts. */
const WRITE_FIRST = /^Write first: `([^`\s]+\.test\.tsx?)`[\s\S]*\basserts\b/;

/**
 * The tasks in a task file: each `## ` section, its `### ` fields and the files it
 * changes (the backticked paths on its Constraints line "Changes only: …"). Throws one
 * error listing every problem, so nothing is filed from a file that is partly wrong.
 *
 * @param {string} markdown
 * @returns {{ title: string, fields: Record<string, string>, changes: string[] }[]}
 */
export function parseTasks(markdown) {
  const problems = [];
  const tasks = markdown
    .split(/^## /m)
    .slice(1)
    .map((section) => {
      const [heading, ...rest] = section.split("\n");
      const title = heading.trim();
      if (!title) problems.push("A `## ` heading has no title");
      const fields = {};
      for (const part of rest.join("\n").split(/^### /m).slice(1)) {
        const [name, ...lines] = part.split("\n");
        const body = lines.join("\n").trim();
        if (!body) problems.push(`${title}: ${name.trim()} is empty`);
        if (name.trim() in fields) {
          problems.push(`${title}: ${name.trim()} appears twice`);
        }
        fields[name.trim()] = body;
      }
      const names = Object.keys(fields);
      if (names.join("|") !== FIELDS.join("|")) {
        problems.push(
          `${title}: its fields must be ${FIELDS.join(", ")}, in order (found ${names.join(", ") || "none"})`,
        );
      }
      const lines = [
        ...(fields.Constraints ?? "").matchAll(/^- Changes only: (.*)$/gm),
      ].map(([, list]) => list);
      const changes = lines.length
        ? [...lines[0].matchAll(/`([^`]+)`/g)].map(([, file]) => file)
        : [];
      if (lines.length > 1) {
        problems.push(
          `${title}: Constraints has more than one Changes only line`,
        );
      } else if (lines.length && !FILE_LIST.test(lines[0])) {
        problems.push(
          `${title}: Changes only must list backticked paths, comma-separated, ending in "."`,
        );
      }
      for (const file of changes.filter((file) => !isPlainPath(file))) {
        problems.push(
          `${title}: ${file} isn't a plain path from the repository's root to a file`,
        );
      }
      const test = WRITE_FIRST.exec(fields.Test ?? "")?.[1];
      if (changes.length === 0) {
        problems.push(
          `${title}: Constraints has no "- Changes only: \`file\`" line`,
        );
      } else if (!test) {
        problems.push(
          `${title}: Test doesn't open "Write first: \`….test.ts\`" and say what it asserts`,
        );
      } else if (!changes.includes(test)) {
        problems.push(
          `${title}: its test file ${test} isn't among the files it changes`,
        );
      }
      return { title, fields, changes };
    });

  if (tasks.length === 0) problems.push("The file has no `## ` task sections");
  const owner = new Map();
  const titles = new Set();
  for (const { title, changes } of tasks) {
    if (titles.has(title)) problems.push(`Two tasks are titled "${title}"`);
    titles.add(title);
    for (const file of changes) {
      // Case folded: on macOS and Windows, A.ts and a.ts are one file.
      const key = file.toLowerCase();
      if (owner.has(key)) {
        problems.push(
          `${file} is changed by both "${owner.get(key)}" and "${title}"`,
        );
      } else owner.set(key, title);
    }
  }
  if (problems.length > 0) {
    throw new Error(
      `The task file has ${problems.length} problem(s):\n- ${problems.join("\n- ")}`,
    );
  }
  return tasks;
}

/** A task's issue body, as the Task form writes one: a `### ` heading per form field. */
export function issueBody(task) {
  return FORM.map(
    (label) => `### ${label}\n\n${task.fields[label] ?? "_No response_"}`,
  ).join("\n\n");
}

/**
 * Runs gh with arguments and optional stdin, returning its stdout; throws on a failure.
 *
 * @param {string[]} args
 * @param {string} [input]
 */
function gh(args, input) {
  const result = spawnSync("gh", args, { input, encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `gh ${args.slice(0, 2).join(" ")} failed: ${result.stderr.trim()}`,
    );
  }
  return result.stdout;
}

/**
 * Files one issue per task not already open under the fleet label. `run` is gh, or a
 * fake in tests. Returns the titles filed and the titles skipped.
 *
 * @param {string} markdown
 * @param {(args: string[], input?: string) => string} [run]
 */
export function fileTasks(markdown, run = gh) {
  const tasks = parseTasks(markdown);
  run([
    "label",
    "create",
    LABEL,
    "--force",
    "--color",
    "5319e7",
    "--description",
    "A task for one coding agent, from docs/fleet-tasks.md",
  ]);
  /** @type {{ title: string }[]} */
  const listed = JSON.parse(
    run([
      "issue",
      "list",
      "--label",
      LABEL,
      "--state",
      "open",
      "--limit",
      String(LIST_LIMIT),
      "--json",
      "title",
    ]),
  );
  // A full page may hide more: filing then could file a task a second time.
  if (listed.length >= LIST_LIMIT) {
    throw new Error(
      `${LIST_LIMIT} or more open ${LABEL} issues: close some before filing more`,
    );
  }
  const open = new Set(listed.map((issue) => issue.title));
  const filed = [];
  const skipped = [];
  for (const task of tasks) {
    if (open.has(task.title)) {
      skipped.push(task.title);
      continue;
    }
    run(
      [
        "issue",
        "create",
        "--title",
        task.title,
        "--label",
        LABEL,
        "--body-file",
        "-",
      ],
      issueBody(task),
    );
    filed.push(task.title);
  }
  return { filed, skipped };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, file] = process.argv.slice(2);
  if (command !== "file" || !file) {
    console.error("Usage: node scripts/fleet.mjs file <task file>");
    process.exit(1);
  }
  try {
    const { filed, skipped } = fileTasks(readFileSync(file, "utf8"));
    for (const title of filed) console.log(`Filed: ${title}`);
    for (const title of skipped) console.log(`Already open: ${title}`);
    console.log(`${filed.length} filed, ${skipped.length} already open.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
