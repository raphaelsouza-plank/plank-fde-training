import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Tests that call real, paid APIs with the keys in `.env.local`: `pnpm test:live`. They
 * spend the key owner's credit, so `pnpm test`, the gate and CI never run them (the unit
 * project in `vitest.config.mts` excludes `*.live.test.ts`).
 */

/** The only `.env.local` keys the live tests get; the rest (database, PostHog) stay out. */
const LIVE_KEYS = [
  "ANTHROPIC_API_KEY",
  "LIVE_PROVIDER",
  "ROUTES",
  // The ticket tools' and the reconciliation's live tests (src/lib/github.live.test.ts,
  // src/lib/tickets.live.test.ts).
  "GITHUB_TOKEN",
  "GITHUB_REPO",
];

/** One `[export ]KEY=value` line; `.` never crosses a line, nor does `[ \t]`. */
const ENV_LINE =
  /^[ \t]*(?:export[ \t]+)?([\w.]+)[ \t]*=[ \t]*(.*?)[ \t\r]*$/gm;

/**
 * `KEY=value` lines of an env file, with an optional `export ` before the key. Lines that
 * start with `#` are skipped and surrounding quotes dropped. A `#` later in a line is kept
 * as part of the value, since keys can contain one.
 */
function readEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const text = readFileSync(path, "utf8");
  const matches = text.matchAll(ENV_LINE);
  const unquote = (value: string) => value.replace(/^(["'])(.*)\1$/, "$2");
  return Object.fromEntries([...matches].map(([, k, v]) => [k, unquote(v)]));
}

function pick(env: Record<string, string>, keys: string[]) {
  return Object.fromEntries(
    keys.filter((key) => key in env).map((key) => [key, env[key]]),
  );
}

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    name: "live",
    include: ["src/**/*.live.test.ts"],
    // The setup's in-memory database loads the empty one this saves, as unit tests do.
    globalSetup: ["./vitest.global-setup.ts"],
    // `server-only` is a no-op outside a client bundle; the tools use it.
    setupFiles: ["./vitest.setup.ts"],
    env: {
      ...pick(
        readEnvFile(fileURLToPath(new URL("./.env.local", import.meta.url))),
        LIVE_KEYS,
      ),
      // The web chat counts requests in the database: a throwaway one, never .data/pg.
      DATABASE_URL: "memory://",
    },
    // A real model can take a while to answer, retries included.
    testTimeout: 3 * 60_000,
  },
});
