/**
 * `pnpm eval` spawned as `package.json` runs it, under the react-server condition, on an
 * in-memory database and with no API keys, so nothing reaches the network.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");

function runEval(args: string[], env: Record<string, string> = {}, cwd = root) {
  return spawnSync(
    process.execPath,
    [
      "--conditions=react-server",
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      join(root, "cli/eval.ts"),
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
      timeout: 60_000,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        NODE_ENV: "test",
        DATABASE_URL: "memory://",
        ...env,
      },
    },
  );
}

describe("pnpm eval", () => {
  it("names pnpm eval when the key is missing", () => {
    const missing = runEval([]);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("pnpm eval needs ANTHROPIC_API_KEY");

    const badOption = runEval(["--runs", "0"], {
      ANTHROPIC_API_KEY: "sk-ant-test",
    });
    expect(badOption.status).toBe(1);
    expect(badOption.stderr).toContain("--runs is a whole number from 1 to");
    expect(badOption.stderr).not.toContain("needs ANTHROPIC_API_KEY");
  }, 120_000);

  it("stops a gate or a record before any model call: on --only, and on a malformed scoreboard line, with its number", () => {
    const key = { ANTHROPIC_API_KEY: "sk-ant-test" };
    const only = runEval(["--only", "invoice-to-pay", "--gate"], key);
    expect(only.status).toBe(1);
    expect(only.stderr).toContain("--gate and --record measure a whole subset");

    // A folder of its own, so the repository's scoreboard is never touched.
    const dir = mkdtempSync(join(tmpdir(), "eval-gate-"));
    mkdirSync(join(dir, "content/eval"), { recursive: true });
    // The CLI reads the served customer and the rules from its working folder, as the
    // scoreboard.
    for (const path of ["content/customers", "content/rules.rules"]) {
      symlinkSync(join(root, path), join(dir, path));
    }
    writeFileSync(
      join(dir, "content/eval/scoreboard.jsonl"),
      '{"task":"chat"}\n',
    );
    for (const flag of ["--gate", "--record"]) {
      const bad = runEval(["--smoke", flag], key, dir);
      expect(bad.status).toBe(1);
      expect(bad.stderr).toContain("content/eval/scoreboard.jsonl line 1:");
    }
  }, 120_000);
});
