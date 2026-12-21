/**
 * `pnpm scrape`'s argument parsing, run as the real CLI. No key, no env file and an
 * in-memory database, so a run that parses stops at the missing key and nothing reaches
 * the network.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));

function scrape(...args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: "memory://" };
  delete env.ANTHROPIC_API_KEY;
  delete env.VOYAGE_API_KEY;
  const run = spawnSync(
    process.execPath,
    [
      "--conditions=react-server",
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "cli/scrape.ts",
      ...args,
    ],
    { cwd: root, env, encoding: "utf8", timeout: 30_000 },
  );
  return { status: run.status, stderr: run.stderr };
}

describe("pnpm scrape", () => {
  it("parses a lone URL", () => {
    const run = scrape("https://example.com");
    expect(run.stderr).toContain("needs ANTHROPIC_API_KEY");
    expect(run.stderr).not.toContain("Usage");
    expect(run.status).toBe(1);
  });

  it("parses a URL with --pages on either side", () => {
    for (const args of [
      ["https://example.com", "--pages", "2"],
      ["--pages", "2", "https://example.com"],
    ]) {
      const run = scrape(...args);
      expect(run.stderr).toContain("needs ANTHROPIC_API_KEY");
      expect(run.stderr).not.toContain("Usage");
    }
  });

  it("refuses a --pages with no value", () => {
    for (const args of [
      ["https://example.com", "--pages"],
      ["--pages", "https://example.com"],
    ]) {
      const run = scrape(...args);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("Usage: pnpm scrape");
    }
  });

  it("refuses two URLs", () => {
    const run = scrape("https://example.com", "https://example.org");
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("Usage: pnpm scrape");
  });

  it("refuses no URL and an unknown option", () => {
    for (const args of [[], ["https://example.com", "--page", "2"]]) {
      const run = scrape(...args);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("Usage: pnpm scrape");
    }
  });
});
