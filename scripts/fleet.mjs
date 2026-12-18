// The fleet: tasks small enough for one coding agent each, run side by side.
//
//   node scripts/fleet.mjs file docs/fleet-tasks.md
//
// files one GitHub issue per `## ` section of the task file, labeled fleet, with the
// Task form's fields as its body. Every section is checked before anything is filed: a
// missing field, a test that names no test file, or a file two tasks both change stops
// the run. A task whose title already has an open fleet issue is skipped, so a second
// run files only what is new.
//
//   node scripts/fleet.mjs dispatch --local 6 --cloud 12
//
// starts a coding agent on each queued task, in rounds a minute apart, until no task is
// queued: this machine's slots first (`claude -p` in a worktree of its own), then the
// cloud's (`claude --cloud`). A start that fails is logged and tried again next round.
//
//   node scripts/fleet.mjs status
//
// prints the board: one row per task with its lane and how long it has run.
//
// The fleet's state is GitHub's issues and pull requests, plus .fleet.json (ignored by
// git): the agent each task was given, by process id and session id or by cloud id,
// and later the head commit the queue reviewed.

import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { parse } from "yaml";
import { z } from "zod";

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

/** Where the fleet keeps which agent each task was given. Ignored by git. */
export const STATE_FILE = path.join(ROOT, ".fleet.json");

/** Local agents' worktrees and logs: beside the repository, so its checks skip them. */
const WORKTREES = `${ROOT}-fleet`;

/** Time between dispatch rounds. */
const ROUND_MS = 60_000;

/** The checks an agent runs before its commit, as the pull request template lists them. */
export const CHECKS = [
  "pnpm check",
  "pnpm test:unit",
  "pnpm test scripts",
  "pnpm build",
  "pnpm test:e2e",
];

/** What a local agent may run without asking, besides editing files. */
const LOCAL_TOOLS = [
  "Bash(pnpm install)",
  ...CHECKS.map((check) => `Bash(${check})`),
  "Bash(pnpm exec vitest:*)",
  "Bash(pnpm format)",
  "Bash(git status:*)",
  "Bash(git diff:*)",
  "Bash(git add:*)",
  "Bash(git commit:*)",
  "Bash(git push:*)",
  "Bash(gh pr create:*)",
];

const SHA = z.string().regex(/^[0-9a-f]{40}$/);
const Entry = z.discriminatedUnion("lane", [
  z.strictObject({
    lane: z.literal("local"),
    branch: z.string().min(1),
    started: z.iso.datetime(),
    pid: z.int().positive(),
    session: z.uuid(),
    reviewed: SHA.optional(),
  }),
  z.strictObject({
    lane: z.literal("cloud"),
    branch: z.string().min(1),
    started: z.iso.datetime(),
    cloud: z.string().min(1),
    url: z.url(),
    reviewed: SHA.optional(),
  }),
]);
/** .fleet.json: one entry per task, keyed by its issue number. */
const State = z.record(z.string().regex(/^[1-9]\d*$/), Entry);

/** @typedef {z.infer<typeof Entry>} Entry */
/** @typedef {z.infer<typeof State>} FleetState */

/**
 * Reads .fleet.json: no file is an empty fleet; anything that doesn't parse throws.
 *
 * @param {string} [file]
 * @returns {FleetState}
 */
export function readState(file = STATE_FILE) {
  if (!existsSync(file)) return {};
  let json;
  try {
    json = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(
      `${file} isn't JSON: ${/** @type {Error} */ (error).message}`,
    );
  }
  const parsed = State.safeParse(json);
  if (!parsed.success) {
    throw new Error(`${file} is malformed: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

/**
 * The slot counts from `--local n --cloud n`: both required, whole numbers of 0 or more.
 *
 * @param {string[]} args
 */
export function parseSlots(args) {
  const { values } = parseArgs({
    args,
    options: { local: { type: "string" }, cloud: { type: "string" } },
    strict: true,
  });
  const count = (/** @type {string | undefined} */ value, name) => {
    if (value === undefined || !/^\d+$/.test(value)) {
      throw new Error(`--${name} must be a whole number of 0 or more`);
    }
    return Number(value);
  };
  return {
    local: count(values.local, "local"),
    cloud: count(values.cloud, "cloud"),
  };
}

/** A task's branch: fleet/<issue>-<the title's first 5 words>. */
export const branchOf = (
  /** @type {{ number: number, title: string }} */ issue,
) =>
  `fleet/${issue.number}-${issue.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .slice(0, 5)
    .join("-")}`;

/**
 * The brief an agent starts with: its issue, its branch, test first, the checks, one
 * commit that closes the issue, and the pull request in the template's shape. A local
 * agent names its session id under Session; a cloud one, its claude.ai link.
 *
 * @param {{ number: number, title: string, body: string }} issue
 * @param {{ lane: "local", session: string } | { lane: "cloud" }} agent
 */
export function brief(issue, agent) {
  const n = issue.number;
  const session =
    agent.lane === "local"
      ? `Claude Code, its version (\`claude --version\`), the model, the time and the session id ${agent.session}`
      : "Claude Code on the web, the model, the time and this session's claude.ai link";
  return [
    `You are one of the fleet's coding agents. Your task is GitHub issue #${n}, "${issue.title}", copied below.`,
    "",
    agent.lane === "local"
      ? `Work on the branch \`${branchOf(issue)}\`, already checked out in this worktree from origin/main.`
      : `Work on the branch \`${branchOf(issue)}\`: create it from origin/main.`,
    "",
    "1. Run `pnpm install` first.",
    "2. Write the test the issue's Test field names first, run it and see it fail. Then make it pass.",
    '3. Change only the files the issue\'s Constraints list after "Changes only".',
    `4. Run the checks, each after the one before passes: ${CHECKS.map((check) => `\`${check}\``).join(", ")}.`,
    `5. Make one commit, its message ending with \`Closes #${n}\`, and push the branch.`,
    `6. Open a pull request into main with \`gh pr create\`, its body in the shape of .github/pull_request_template.md: under Brief, \`Closes #${n}\` and this brief; under Plan, your plan; under Session, one line: ${session}; under Checks, each check ticked once it passed.`,
    "",
    `## Issue #${n}: ${issue.title}`,
    "",
    issue.body,
  ].join("\n");
}

/** A pull request's CI state from its status checks: pass, fail, pending or none. */
function ciOf(
  /** @type {{ status?: string, conclusion?: string, state?: string }[]} */ checks,
) {
  if (checks.length === 0) return "none";
  const outcomes = checks.map((check) => check.conclusion || check.state || "");
  if (
    outcomes.some((o) =>
      /FAILURE|ERROR|CANCELLED|TIMED_OUT|ACTION_REQUIRED/.test(o),
    )
  ) {
    return "fail";
  }
  const done = checks.every(
    (check) =>
      (check.status ?? "COMPLETED") === "COMPLETED" &&
      check.state !== "PENDING",
  );
  return done ? "pass" : "pending";
}

/**
 * Every fleet task's state, from GitHub and .fleet.json: queued, local or cloud with
 * the minutes it has run, a pull request with its CI state, merged, closed or failed
 * (a local agent that stopped without a pull request, or a pull request closed
 * unmerged).
 *
 * @param {FleetState} state
 * @param {{ gh: (args: string[]) => string, alive: (pid: number) => boolean, now: () => Date }} io
 */
export function board(state, { gh: run, alive, now }) {
  const issues = z
    .array(
      z.object({
        number: z.int(),
        title: z.string(),
        body: z.string(),
        state: z.enum(["OPEN", "CLOSED"]),
      }),
    )
    .parse(
      JSON.parse(
        run([
          "issue",
          "list",
          "--label",
          LABEL,
          "--state",
          "all",
          "--limit",
          String(LIST_LIMIT),
          "--json",
          "number,title,body,state",
        ]),
      ),
    );
  const pulls = z
    .array(
      z.object({
        number: z.int(),
        headRefName: z.string(),
        state: z.enum(["OPEN", "CLOSED", "MERGED"]),
        statusCheckRollup: z.array(z.looseObject({})).nullable(),
        closingIssuesReferences: z.array(z.object({ number: z.int() })),
      }),
    )
    .parse(
      JSON.parse(
        run([
          "pr",
          "list",
          "--state",
          "all",
          "--limit",
          String(LIST_LIMIT),
          "--json",
          "number,headRefName,state,statusCheckRollup,closingIssuesReferences",
        ]),
      ),
    );
  // A full page may hide tasks or pull requests: the board would be wrong.
  if (issues.length >= LIST_LIMIT || pulls.length >= LIST_LIMIT) {
    throw new Error(
      `${LIST_LIMIT} or more issues or pull requests: the board can't read them all`,
    );
  }
  const minutes = (/** @type {string} */ started) =>
    Math.max(0, Math.floor((now().getTime() - Date.parse(started)) / 60_000));
  return issues
    .sort((a, b) => a.number - b.number)
    .map((issue) => {
      const entry = state[String(issue.number)];
      const branch = entry?.branch ?? branchOf(issue);
      // The newest pull request on the task's branch, or one that closes its issue.
      const pull = pulls
        .filter(
          (pr) =>
            pr.headRefName === branch ||
            pr.closingIssuesReferences.some(
              (ref) => ref.number === issue.number,
            ),
        )
        .sort((a, b) => b.number - a.number)[0];
      const row = { issue, entry, pull };
      if (pull?.state === "MERGED")
        return { ...row, state: "merged", text: `merged (PR #${pull.number})` };
      if (pull?.state === "OPEN") {
        const ci = ciOf(/** @type {any[]} */ (pull.statusCheckRollup ?? []));
        return { ...row, state: "pr", text: `PR #${pull.number}, CI ${ci}` };
      }
      if (issue.state === "CLOSED")
        return { ...row, state: "closed", text: "closed" };
      if (pull)
        return {
          ...row,
          state: "failed",
          text: `failed (PR #${pull.number} closed)`,
        };
      if (entry?.lane === "cloud") {
        return {
          ...row,
          state: "cloud",
          text: `cloud, ${minutes(entry.started)} min (${entry.url})`,
        };
      }
      if (entry?.lane === "local") {
        return alive(entry.pid)
          ? {
              ...row,
              state: "local",
              text: `local, ${minutes(entry.started)} min (session ${entry.session})`,
            }
          : {
              ...row,
              state: "failed",
              text: `failed (local agent stopped without a pull request)`,
            };
      }
      return { ...row, state: "queued", text: "queued" };
    });
}

/**
 * One dispatch round: fills the free local slots, then the free cloud ones, with the
 * queued tasks in issue order. A slot is taken by every live local agent and every
 * cloud agent whose task has no pull request yet, earlier rounds' included. A task
 * with an agent or a pull request is never started again. A start that fails is
 * logged and leaves the task queued for the next round. .fleet.json is written after
 * each start, so a crash loses none.
 *
 * @param {{ local: number, cloud: number }} slots
 * @param {{
 *   gh: (args: string[]) => string,
 *   alive: (pid: number) => boolean,
 *   now: () => Date,
 *   readState: () => FleetState,
 *   writeState: (state: FleetState) => void,
 *   startLocal: (issue: { number: number, title: string, body: string }, branch: string) => Promise<{ pid: number, session: string }>,
 *   startCloud: (issue: { number: number, title: string, body: string }, branch: string) => Promise<{ cloud: string, url: string }>,
 *   log: (line: string) => void,
 * }} io
 */
export async function dispatchRound(slots, io) {
  const state = io.readState();
  const rows = board(state, io);
  let freeLocal =
    slots.local - rows.filter((row) => row.state === "local").length;
  let freeCloud =
    slots.cloud - rows.filter((row) => row.state === "cloud").length;
  let started = 0;
  for (const { issue } of rows.filter((row) => row.state === "queued")) {
    const lane = freeLocal > 0 ? "local" : freeCloud > 0 ? "cloud" : null;
    if (!lane) break;
    const branch = branchOf(issue);
    try {
      const agent =
        lane === "local"
          ? await io.startLocal(issue, branch)
          : await io.startCloud(issue, branch);
      state[String(issue.number)] = /** @type {Entry} */ ({
        lane,
        branch,
        started: io.now().toISOString(),
        ...agent,
      });
      io.writeState(state);
      io.log(
        lane === "local"
          ? `Started #${issue.number} locally, session ${/** @type {any} */ (agent).session}`
          : `Started #${issue.number} in the cloud: ${/** @type {any} */ (agent).url}`,
      );
      if (lane === "local") freeLocal--;
      else freeCloud--;
      started++;
    } catch (error) {
      io.log(
        `Could not start #${issue.number} (${lane}), retrying next round: ${error instanceof Error ? error.message : error}`,
      );
    }
  }
  const after = board(state, io);
  return {
    started,
    queued: after.filter((row) => row.state === "queued").length,
    running: after.filter(
      (row) => row.state === "local" || row.state === "cloud",
    ).length,
  };
}

/**
 * Dispatch rounds a minute apart until no task is queued. Stops with an error when a
 * round leaves tasks queued with no agent running, since waiting can't change that.
 *
 * @param {{ local: number, cloud: number }} slots
 * @param {Parameters<typeof dispatchRound>[1] & { sleep: (ms: number) => Promise<void> }} io
 */
export async function dispatch(slots, io) {
  for (;;) {
    const { queued, running } = await dispatchRound(slots, io);
    io.log(`${running} running, ${queued} queued.`);
    if (queued === 0) return;
    if (running === 0) {
      throw new Error(
        `${queued} task(s) queued and no agent running: nothing more can start`,
      );
    }
    await io.sleep(ROUND_MS);
  }
}

/** Whether a process is still running. */
function alive(/** @type {number} */ pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code === "EPERM";
  }
}

/** Runs git in the repository, throwing on a failure. */
function git(/** @type {string[]} */ args) {
  const result = spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(
      `git ${args[0]} failed: ${(result.stderr || String(result.error)).trim()}`,
    );
  }
  return result.stdout;
}

/**
 * Starts `claude -p` in the task's own worktree, detached, its output in a log beside
 * it. `-p` prints only the final message, so the log stays empty until the agent
 * stops: watch the branch and the pull request instead.
 *
 * @type {Parameters<typeof dispatchRound>[1]["startLocal"]}
 */
async function startLocal(issue, branch) {
  const dir = path.join(WORKTREES, String(issue.number));
  if (!existsSync(dir)) {
    git(["fetch", "--quiet", "origin", "main"]);
    const exists =
      spawnSync(
        "git",
        ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`],
        { cwd: ROOT },
      ).status === 0;
    git([
      "worktree",
      "add",
      "--quiet",
      dir,
      ...(exists ? [branch] : ["-b", branch, "origin/main"]),
    ]);
  }
  const session = randomUUID();
  const log = openSync(path.join(WORKTREES, `${issue.number}.log`), "a");
  const child = spawn(
    "claude",
    [
      "-p",
      brief(issue, { lane: "local", session }),
      "--session-id",
      session,
      "--permission-mode",
      "acceptEdits",
      "--allowedTools",
      ...LOCAL_TOOLS,
    ],
    { cwd: dir, detached: true, stdio: ["ignore", log, log] },
  );
  child.on("error", () => {});
  if (!child.pid) throw new Error("claude did not start (is it installed?)");
  child.unref();
  return { pid: child.pid, session };
}

/**
 * Creates a cloud session with `claude --cloud`. It refuses a pipe for stdout, so
 * `script -q /dev/null` gives it a terminal; the session's claude.ai link is read from
 * what it prints, then the local client is closed (the session runs on). The first run
 * shows the workspace trust dialog, once.
 *
 * @type {Parameters<typeof dispatchRound>[1]["startCloud"]}
 */
function startCloud(issue) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "script",
      [
        "-q",
        "/dev/null",
        "claude",
        "--cloud",
        brief(issue, { lane: "cloud" }),
        "--name",
        `fleet #${issue.number}`,
      ],
      { cwd: ROOT, stdio: ["pipe", "pipe", "pipe"] },
    );
    let output = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(
        new Error(`no claude.ai link after 2 minutes: ${output.slice(-300)}`),
      );
    }, 120_000);
    const read = (/** @type {Buffer} */ chunk) => {
      output += chunk.toString().replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
      const match = /https:\/\/claude\.ai\/code\/(session_[A-Za-z0-9]+)/.exec(
        output,
      );
      if (match) {
        clearTimeout(timer);
        child.kill();
        resolve({ cloud: match[1], url: match[0] });
      }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(
        new Error(
          `claude --cloud exited (${code}) without a claude.ai link: ${output.trim().slice(-300)}`,
        ),
      );
    });
  });
}

/** The real fleet: gh, git, claude and .fleet.json. */
const io = {
  gh: (/** @type {string[]} */ args) => gh(args),
  alive,
  now: () => new Date(),
  readState: () => readState(),
  writeState: (/** @type {FleetState} */ state) =>
    writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`),
  startLocal,
  startCloud,
  log: (/** @type {string} */ line) => console.log(line),
  sleep: (/** @type {number} */ ms) =>
    new Promise((resolve) => setTimeout(resolve, ms)),
};

const USAGE = [
  "Usage: node scripts/fleet.mjs file <task file>",
  "       node scripts/fleet.mjs dispatch --local <n> --cloud <n>",
  "       node scripts/fleet.mjs status",
].join("\n");

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === "file" && args.length === 1) {
      const { filed, skipped } = fileTasks(readFileSync(args[0], "utf8"));
      for (const title of filed) console.log(`Filed: ${title}`);
      for (const title of skipped) console.log(`Already open: ${title}`);
      console.log(`${filed.length} filed, ${skipped.length} already open.`);
    } else if (command === "dispatch") {
      const slots = parseSlots(args);
      readState();
      await dispatch(slots, io);
    } else if (command === "status" && args.length === 0) {
      for (const row of board(readState(), io)) {
        console.log(`#${row.issue.number}\t${row.text}\t${row.issue.title}`);
      }
    } else {
      console.error(USAGE);
      process.exit(1);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
