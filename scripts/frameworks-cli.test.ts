import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const CLI = fileURLToPath(new URL("../cli/frameworks.ts", import.meta.url));

/** Runs the CLI as `pnpm frameworks` does, with no API keys and an in-memory database. */
function run(...args: string[]) {
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: "test" as const,
    DATABASE_URL: "memory://",
  };
  return spawnSync(
    process.execPath,
    [
      "--conditions=react-server",
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      CLI,
      ...args,
    ],
    { env, encoding: "utf8", timeout: 60_000 },
  );
}

describe("pnpm frameworks", () => {
  it("starts no comparison run without ANTHROPIC_API_KEY", () => {
    const before = existsSync(".data/frameworks/comparison.md");
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("pnpm frameworks needs ANTHROPIC_API_KEY.");
    expect(result.stdout).not.toContain("Comparing");
    expect(existsSync(".data/frameworks/comparison.md")).toBe(before);
  });

  it("refuses --thread without --topic, before any run", () => {
    const result = run("--thread", "abc");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "--thread resumes one LangGraph run: give its --topic too.",
    );
  });
});
