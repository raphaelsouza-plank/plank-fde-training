/**
 * `pnpm eval` spawned as `package.json` runs it, under the react-server condition, on an
 * in-memory database and with no API keys, so nothing reaches the network.
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");

function runEval(args: string[], env: Record<string, string> = {}) {
  return spawnSync(
    process.execPath,
    [
      "--conditions=react-server",
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "cli/eval.ts",
      ...args,
    ],
    {
      cwd: root,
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
});
