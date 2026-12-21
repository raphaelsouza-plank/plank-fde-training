import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

// NODE_ENV=production makes config.agentEnv throw before the Agent SDK starts, so a
// run that gets past the argument check spends nothing.
function run(...args: string[]) {
  return spawnSync(
    process.execPath,
    [
      "--conditions=react-server",
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "cli/explain.ts",
      ...args,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, NODE_ENV: "production" },
      timeout: 30_000,
    },
  );
}

describe("pnpm explain", () => {
  it("prints usage for --help", () => {
    const result = run("--help");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Usage: pnpm explain "<question>"');
  });

  it("passes a plain question on to explain()", () => {
    const result = run("What is the refund limit?");
    expect(result.stderr).toContain("for local use only");
    expect(result.stderr).not.toContain("Usage");
  });
});
