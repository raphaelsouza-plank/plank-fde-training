// Keeps .github/workflows/eval.yml to its brief: the eval gate on the smoke subset for a
// pull request that changes a prompt, a tool, a model, a knowledge document or an eval,
// its report as one comment each run updates, and the full suite recorded on main by
// hand. A trigger, a secret or a permission added past that fails here.

import { globSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = path.join(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const text = read(".github/workflows/eval.yml");

// eval-gate.ts is server-only, so its two constants are read from its source.
const gate = read("src/lib/eval-gate.ts");
const constant = (name: string) => {
  const match = gate.match(new RegExp(`export const ${name} = "([^"]+)";`));
  if (!match) throw new Error(`src/lib/eval-gate.ts: no ${name}`);
  return match[1];
};
const SCOREBOARD_FILE = constant("SCOREBOARD_FILE");
const REPORT_MARKER = constant("REPORT_MARKER");
const SECURITY_REPORT_MARKER = constant("SECURITY_REPORT_MARKER");

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
};
type Job = {
  if?: string;
  permissions?: Record<string, string>;
  env?: Record<string, string>;
  steps: Step[];
};
type Workflow = {
  on: Record<string, { paths?: string[] } | null>;
  permissions?: Record<string, string>;
  env?: Record<string, string>;
  jobs: Record<string, Job>;
};

const workflow = parse(text) as Workflow;
const jobs = Object.values(workflow.jobs);
const runs = (job: Job) => job.steps.map((step) => step.run ?? "").join("\n");
const jobRunning = (command: string) => {
  const found = jobs.filter((job) => runs(job).includes(command));
  expect(found).toHaveLength(1);
  return found[0];
};
const stepRunning = (job: Job, command: string) => {
  const found = job.steps.filter((step) => step.run?.includes(command));
  expect(found).toHaveLength(1);
  return found[0];
};

const SMOKE = "pnpm eval --smoke --gate --report eval-report.md";
const SECURITY_SMOKE =
  "pnpm eval --task security --smoke --gate --report security-report.md";
const FULL = "pnpm eval --task all --record";

const PATHS = [
  "src/lib/system-prompt.ts",
  "src/lib/prompts.ts",
  "src/lib/chat.ts",
  "src/lib/tools.ts",
  "src/lib/tool.ts",
  "src/lib/knowledge-tools.ts",
  "src/lib/github.ts",
  "src/lib/routing.ts",
  "src/lib/providers.ts",
  "content/customers/**",
  "content/defaults.json",
  "src/lib/settings.ts",
  "content/knowledge/**",
  "src/lib/eval*.ts",
  "cli/eval.ts",
  "content/eval/*.json",
  "content/eval/documents/**",
];

describe("eval workflow triggers", () => {
  it("runs on pull requests that change the listed paths, and by hand", () => {
    expect(Object.keys(workflow.on).sort()).toEqual(
      ["pull_request", "workflow_dispatch"].sort(),
    );
    expect([...(workflow.on.pull_request?.paths ?? [])].sort()).toEqual(
      [...PATHS].sort(),
    );
  });

  it("names only paths that match a file", () => {
    for (const pattern of workflow.on.pull_request?.paths ?? []) {
      expect(globSync(pattern, { cwd: ROOT }), pattern).not.toEqual([]);
    }
  });

  it("has no pull_request_target trigger", () => {
    expect(text).not.toContain("pull_request_target");
  });

  it("doesn't trigger on the scoreboard it commits", () => {
    const paths = workflow.on.pull_request?.paths ?? [];
    expect(paths).not.toContain(SCOREBOARD_FILE);
    expect(paths.some((p) => p.endsWith(".jsonl"))).toBe(false);
  });
});

describe("eval workflow secrets", () => {
  it("names no secret but ANTHROPIC_API_KEY", () => {
    const secrets = [...text.matchAll(/secrets\.([A-Za-z_][A-Za-z0-9_]*)/g)];
    expect(secrets.length).toBeGreaterThan(0);
    expect(new Set(secrets.map((match) => match[1]))).toEqual(
      new Set(["ANTHROPIC_API_KEY"]),
    );
  });

  it("passes the key only to the steps that run the eval", () => {
    expect(workflow.env).toBeUndefined();
    for (const job of jobs) {
      expect(job.env).toBeUndefined();
      for (const step of job.steps) {
        const named = JSON.stringify(step).includes("ANTHROPIC_API_KEY");
        expect(named).toBe(step.run?.includes("pnpm eval") ?? false);
      }
    }
  });
});

describe("the pull request job", () => {
  const job = jobRunning(SMOKE);

  it("sets up as check.yml does", () => {
    expect(job.steps.slice(0, 4)).toEqual([
      { uses: "actions/checkout@v7" },
      { uses: "pnpm/action-setup@v6" },
      {
        uses: "actions/setup-node@v7",
        with: { "node-version": 26, cache: "pnpm" },
      },
      { run: "pnpm install --frozen-lockfile" },
    ]);
  });

  it("runs the smoke gate with the key and the in-memory database on that step", () => {
    const step = stepRunning(job, SMOKE);
    expect(step.run?.trim()).toBe(SMOKE);
    expect(step.env).toEqual({
      ANTHROPIC_API_KEY: "${{ secrets.ANTHROPIC_API_KEY }}",
      DATABASE_URL: "memory://",
    });
    expect(step.if).toBeUndefined();
  });

  it("skips a fork's pull request and can comment, but not write code", () => {
    expect(job.if).toContain(
      "github.event.pull_request.head.repo.full_name == github.repository",
    );
    expect(job.permissions).toEqual({
      contents: "read",
      "pull-requests": "write",
    });
  });

  it("runs the security smoke gate after the chat's, even when that one failed, with the key and the in-memory database", () => {
    const step = stepRunning(job, SECURITY_SMOKE);
    expect(step.run?.trim()).toBe(SECURITY_SMOKE);
    expect(step.env).toEqual({
      ANTHROPIC_API_KEY: "${{ secrets.ANTHROPIC_API_KEY }}",
      DATABASE_URL: "memory://",
    });
    expect(step.if).toBe("success() || failure()");
    expect(job.steps.indexOf(step)).toBe(
      job.steps.indexOf(stepRunning(job, SMOKE)) + 1,
    );
  });

  it("posts each report, or edits the comment that starts with its own marker, always", () => {
    const comment = job.steps.find(
      (step) =>
        JSON.stringify(step).includes("eval-report.md") &&
        !step.run?.includes("pnpm eval"),
    );
    expect(comment).toBeDefined();
    expect(comment?.if).toBe("always()");
    const body = JSON.stringify(comment);
    expect(body).toContain("security-report.md");
    // The marker is each report's first line, which reportMarkdown writes.
    expect(comment?.run).toContain('marker=$(head -n 1 "$file")');
    expect(comment?.env?.GH_TOKEN).toBe("${{ github.token }}");
    expect(body).not.toContain("ANTHROPIC_API_KEY");
    // Neither marker starts the other, so neither report edits the other's comment.
    expect(SECURITY_REPORT_MARKER.startsWith(REPORT_MARKER)).toBe(false);
    expect(REPORT_MARKER.startsWith(SECURITY_REPORT_MARKER)).toBe(false);
  });
});

describe("the workflow_dispatch job", () => {
  const job = jobRunning(FULL);

  it("runs on main only, with write access to contents", () => {
    expect(job.if).toContain("github.event_name == 'workflow_dispatch'");
    expect(job.if).toContain("github.ref == 'refs/heads/main'");
    expect(job.permissions).toEqual({ contents: "write" });
  });

  it("runs the full suite with the key and the in-memory database", () => {
    const step = stepRunning(job, FULL);
    expect(step.run?.trim()).toBe(FULL);
    expect(step.env).toEqual({
      ANTHROPIC_API_KEY: "${{ secrets.ANTHROPIC_API_KEY }}",
      DATABASE_URL: "memory://",
    });
  });

  it("commits the scoreboard alone as github-actions[bot] and pushes it to a branch of its own, never main", () => {
    const step = stepRunning(job, "git commit");
    const script = step.run ?? "";
    expect(script).toContain('git config user.name "github-actions[bot]"');
    expect(script).toContain(
      'git config user.email "41898282+github-actions[bot]@users.noreply.github.com"',
    );
    const adds = [...script.matchAll(/git add (.+)/g)].map((m) => m[1].trim());
    expect(adds).toEqual([SCOREBOARD_FILE]);
    expect(script).not.toMatch(/git commit[^\n]*\s-a\b/);
    expect(script).not.toContain("--all");
    expect(script).toContain('git push origin "HEAD:refs/heads/$BRANCH"');
    expect(step.env?.BRANCH).toBe("eval/full-${{ github.run_id }}");
    expect(script).not.toMatch(/HEAD:(refs\/heads\/)?main\b/);
    expect(script).toContain("$GITHUB_STEP_SUMMARY");
  });

  it("doesn't let the pull request job run by hand, nor this one on a pull request", () => {
    const pr = jobRunning(SMOKE);
    expect(pr.if).toContain("github.event_name == 'pull_request'");
  });
});
