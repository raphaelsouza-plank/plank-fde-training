import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const CLI = fileURLToPath(
  new URL("../cli/compare-retrieval.ts", import.meta.url),
);

/** Runs the CLI as `pnpm compare:retrieval` does, with no API keys and an in-memory database. */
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
    { env, encoding: "utf8", timeout: 30_000 },
  );
}

describe("pnpm compare:retrieval", () => {
  it("refuses an unknown flag before any call", () => {
    const result = run("--sav");
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Usage: pnpm compare:retrieval/);
    expect(result.stderr).toContain("--save");
    expect(result.stderr).not.toMatch(/ANTHROPIC_API_KEY/);
  });

  it("states the investigation's cost cap in its header", () => {
    expect(readFileSync(CLI, "utf8")).toMatch(
      /each investigation is capped at 0\.10 dollars/,
    );
  });
});
