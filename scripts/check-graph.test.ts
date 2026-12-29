// Keeps `pnpm check` a task graph that can't pass on a stale cache: turbo.json's tasks,
// the inputs each check hashes (from a dry run of the real graph), a failure never
// cached, and no data leaving the machine or CI (telemetry off, no remote cache).

import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

const ROOT = path.join(import.meta.dirname, "..");
const TURBO = path.join(ROOT, "node_modules", ".bin", "turbo");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const ENV = { ...process.env, TURBO_TELEMETRY_DISABLED: "1" };

const turboJson = JSON.parse(read("turbo.json"));
const scripts: Record<string, string> = JSON.parse(
  read("package.json"),
).scripts;

/** The check's tasks, as `pnpm check` runs them. */
const CHECKS = ["generate:check", "lint", "format:check", "typecheck"];

/** Each task's hashed files, from a dry run of the real graph (nothing runs). */
function inputsByTask(): Map<string, string[]> {
  const out = execFileSync(TURBO, ["run", ...CHECKS, "--dry=json"], {
    cwd: ROOT,
    env: ENV,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const { tasks } = z
    .object({
      tasks: z.array(
        z.object({
          taskId: z.string(),
          inputs: z.record(z.string(), z.string()),
        }),
      ),
    })
    .parse(JSON.parse(out));
  return new Map(tasks.map((task) => [task.taskId, Object.keys(task.inputs)]));
}

describe("pnpm check as a task graph", () => {
  it("runs the check's tasks through turbo, with telemetry off", () => {
    expect(scripts.check).toBe(`pnpm turbo run ${CHECKS.join(" ")}`);
    expect(scripts.turbo).toBe("TURBO_TELEMETRY_DISABLED=1 turbo");
    for (const task of CHECKS) expect(scripts[task], task).toBeDefined();
    // Every other script reaches turbo through `pnpm turbo`, never the bare binary.
    const bare = Object.entries(scripts).filter(
      ([name, command]) =>
        name !== "turbo" &&
        /(^|\s)turbo\s/.test(command.replaceAll("pnpm turbo", "")),
    );
    expect(bare).toEqual([]);
  });

  it("declares the root's tasks and the site's, with builds' outputs and the env they read", () => {
    expect(Object.keys(turboJson.tasks).sort()).toEqual(
      [
        "//#build",
        "//#format:check",
        "//#generate:check",
        "//#lint",
        "//#test",
        "//#typecheck",
        "build",
        "lint",
        "typecheck",
      ].sort(),
    );
    const outputs = [".next/**", "!.next/cache/**", "!.next/dev/**"];
    expect(turboJson.tasks["//#build"].outputs).toEqual(outputs);
    expect(turboJson.tasks.build.outputs).toEqual(outputs);
    for (const task of ["//#build", "//#test"]) {
      expect(turboJson.tasks[task].env, task).toEqual([
        "CUSTOMER",
        "DATABASE_URL",
      ]);
    }
  });

  it("keeps the cache on the machine: no remote cache, no update check", () => {
    expect(turboJson.remoteCache).toEqual({ enabled: false });
    expect(turboJson.noUpdateNotifier).toBe(true);
  });

  it("caches the task cache in CI by commit, restoring the newest earlier one, with telemetry off", () => {
    const workflow = read(".github/workflows/check.yml");
    expect(workflow).toMatch(/TURBO_TELEMETRY_DISABLED: "1"/);
    expect(workflow).toMatch(
      /uses: actions\/cache@v\d+\n\s+with:\n\s+path: \.turbo\/cache\n\s+key: turbo-\$\{\{ runner\.os \}\}-\$\{\{ github\.sha \}\}\n\s+restore-keys: turbo-\$\{\{ runner\.os \}\}-/,
    );
    // The cache is restored before the check that reads it.
    expect(workflow.indexOf("actions/cache")).toBeLessThan(
      workflow.indexOf("run: pnpm check"),
    );
  });

  it("hashes every file each check reads, a new uncommitted one too, and a Markdown file only for the format check", () => {
    const probe = "src/lib/zz-check-graph-probe.ts";
    writeFileSync(path.join(ROOT, probe), "export const probe = 1;\n");
    let inputs: Map<string, string[]>;
    try {
      inputs = inputsByTask();
    } finally {
      unlinkSync(path.join(ROOT, probe));
    }
    const of = (task: string) => inputs.get(task) ?? [];
    for (const task of [
      "//#generate:check",
      "//#lint",
      "//#typecheck",
      "//#format:check",
    ]) {
      expect(of(task), task).toContain(probe);
      expect(of(task), task).toContain("tsconfig.json");
      expect(of(task), task).toContain("content/entities/vendor.json");
    }
    expect(of("//#lint")).toContain("eslint.config.mjs");
    // Prettier formats site/ too, from the root.
    expect(of("//#format:check")).toContain("site/src/app/page.tsx");
    expect(of("//#format:check")).toContain("docs/commands.md");
    for (const task of ["//#generate:check", "//#lint", "//#typecheck"]) {
      expect(
        of(task).filter((file) => file.endsWith(".md")),
        task,
      ).toEqual([]);
    }
    expect(of("workbot-site#lint")).toContain("src/app/page.tsx");
    expect(of("workbot-site#typecheck")).toContain("tsconfig.json");
  });

  it("never caches a failure: a failing task runs again on the same inputs, a passing one replays", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "check-graph-"));
    try {
      writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({
          name: "probe",
          private: true,
          packageManager: JSON.parse(read("package.json")).packageManager,
          scripts: { fail: "echo broken && exit 1", pass: "echo fine" },
        }),
      );
      writeFileSync(path.join(dir, ".gitignore"), ".turbo\n");
      writeFileSync(
        path.join(dir, "turbo.json"),
        JSON.stringify({ tasks: { fail: {}, pass: {} } }),
      );
      const run = () =>
        spawnSync(TURBO, ["run", "pass", "fail", "--continue"], {
          cwd: dir,
          env: ENV,
          encoding: "utf8",
        });
      // The first run writes a pnpm-lock.yaml into the fixture, which changes its
      // hashes once: the two runs compared come after it, on the same inputs.
      run();
      const first = run();
      const second = run();
      for (const { status, stdout } of [first, second]) {
        expect(status).not.toBe(0);
        expect(stdout).toMatch(/fail: cache miss, executing/);
        expect(stdout).toMatch(/fail: broken/);
      }
      expect(second.stdout).toMatch(/pass: cache hit, replaying logs/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
