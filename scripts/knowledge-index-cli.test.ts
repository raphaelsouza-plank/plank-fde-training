import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));

// Runs `pnpm knowledge:index` as package.json does, on a throwaway in-memory database
// and without VOYAGE_API_KEY, so no run spends Voyage credit.
function run(...args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: "memory://" };
  delete env.VOYAGE_API_KEY;
  return spawnSync(
    process.execPath,
    [
      "--conditions=react-server",
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "cli/knowledge-index.ts",
      ...args,
    ],
    { cwd: root, env, encoding: "utf8", timeout: 120_000 },
  );
}

describe("pnpm knowledge:index", () => {
  it("refuses --help", () => {
    const result = run("--help");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Usage: pnpm knowledge:index");
    expect(result.stdout).not.toContain("Indexed");
  });

  it(
    "indexes the knowledge base without arguments",
    { timeout: 120_000 },
    () => {
      const result = run();
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.stdout).toMatch(/^Indexed \d+ documents/);
    },
  );
});
