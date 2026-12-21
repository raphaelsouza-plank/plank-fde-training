import { spawnSync } from "node:child_process";

import { describe, expect, it } from "vitest";

/** Runs a CLI as its pnpm script does, without .env.local, API keys or a real database. */
function run(cli: string, ...args: string[]) {
  // Only what Node needs: no key from the shell reaches the CLI.
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    NODE_ENV: "test" as const,
    DATABASE_URL: "memory://",
  };
  const result = spawnSync(
    process.execPath,
    [
      "--conditions=react-server",
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      cli,
      ...args,
    ],
    { encoding: "utf8", env, timeout: 30_000 },
  );
  return { code: result.status, stderr: result.stderr };
}

const CLIS = [
  { cli: "cli/extract.ts", usage: "Usage: pnpm extract" },
  { cli: "cli/video.ts", usage: "Usage: pnpm video" },
];

describe("pnpm extract and pnpm video arguments", () => {
  it.each(CLIS)("refuses a directory: $cli", ({ cli }) => {
    const { code, stderr } = run(cli, "content/eval");
    expect(code).toBe(1);
    expect(stderr).toContain("content/eval");
    expect(stderr).not.toContain("ANTHROPIC_API_KEY");
    expect(stderr).not.toMatch(/EISDIR|\n\s+at /);
  });

  it.each(CLIS)("refuses a second positional: $cli", ({ cli, usage }) => {
    const { code, stderr } = run(cli, "content/eval/golden.json", "a question");
    expect(code).toBe(1);
    expect(stderr).toContain(usage);
    expect(stderr).not.toContain("ANTHROPIC_API_KEY");
  });

  it.each(CLIS)("still takes a regular file: $cli", ({ cli }) => {
    // With the arguments valid, the key check is what stops it.
    const { code, stderr } = run(cli, "content/eval/golden.json");
    expect(code).toBe(1);
    expect(stderr).toContain("ANTHROPIC_API_KEY");
  });
});
