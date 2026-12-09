import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Tests that call real, paid APIs with the keys in `.env.local`: `pnpm test:live`. They
 * spend the key owner's credit, so `pnpm test`, the gate and CI never run them (the unit
 * project in `vitest.config.mts` excludes `*.live.test.ts`).
 */

/** `KEY=value` lines of an env file; `#` comments are skipped and quotes dropped. */
function readEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const text = readFileSync(path, "utf8");
  const matches = text.matchAll(/^[ \t]*([\w.]+)[ \t]*=[ \t]*(.*?)[ \t\r]*$/gm);
  const unquote = (value: string) => value.replace(/^(["'])(.*)\1$/, "$2");
  return Object.fromEntries([...matches].map(([, k, v]) => [k, unquote(v)]));
}

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    name: "live",
    include: ["src/**/*.live.test.ts"],
    env: readEnvFile(fileURLToPath(new URL("./.env.local", import.meta.url))),
    // A real model can take a while to answer, retries included.
    testTimeout: 3 * 60_000,
  },
});
