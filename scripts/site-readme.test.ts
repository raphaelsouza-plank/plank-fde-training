// Keeps site/README.md true to the site (site/AGENTS.md, site/package.json): its port,
// its package manager, its scripts and the files it names, not the create-next-app
// template's.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const SITE = path.join(import.meta.dirname, "..", "site");
const readme = readFileSync(path.join(SITE, "README.md"), "utf8");
const scripts: Record<string, string> = JSON.parse(
  readFileSync(path.join(SITE, "package.json"), "utf8"),
).scripts;

describe("site/README.md", () => {
  it("documents the real port, package manager and paths", () => {
    expect(readme).toContain("3001");
    expect(readme).toContain("pnpm --filter workbot-site dev");
    expect(readme).not.toContain("localhost:3000");
    expect(readme).not.toMatch(/\b(npm|yarn|bun)\b/i);

    const paths = [...readme.matchAll(/`([^`\s]+\.tsx?)`/g)].map((m) => m[1]);
    expect(paths.length).toBeGreaterThan(0);
    for (const file of paths) {
      expect(existsSync(path.join(SITE, file)), file).toBe(true);
    }
  });

  it("names the port the dev and start scripts use, and only real scripts", () => {
    for (const name of ["dev", "start"]) {
      expect(scripts[name], name).toMatch(/--port 3001\b/);
    }

    const named = [...readme.matchAll(/pnpm --filter workbot-site (\w+)/g)].map(
      (m) => m[1],
    );
    expect(named).toContain("dev");
    for (const name of named)
      expect(Object.keys(scripts), name).toContain(name);
  });
});
