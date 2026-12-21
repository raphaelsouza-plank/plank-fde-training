// Keeps AGENTS.md's spending caps for `pnpm browse`, `pnpm scrape` and `pnpm video` in
// step with the code. Each constant is read from its source file as text, since those
// modules import `server-only` and can't load here.

import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.join(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

/** The number a pattern's first group captures in a source file; throws when missing. */
function numberIn(file: string, pattern: RegExp): number {
  const match = read(file).match(pattern);
  if (!match) throw new Error(`${pattern} not found in ${file}`);
  return Number(match[1]);
}

const constant = (file: string, name: string) =>
  numberIn(file, new RegExp(`const ${name} = (\\d+);`));

const CLIS = [
  {
    command: "pnpm browse",
    phrase: `(${constant("src/lib/browse.ts", "BROWSE_MAX_STEPS")} steps by default, ${constant("cli/browse.ts", "MAX_STEPS")} at most)`,
  },
  {
    command: "pnpm scrape",
    phrase: `(${numberIn("cli/scrape.ts", /pages: z[^\n]*\.default\((\d+)\)/)} by default, ${constant("cli/scrape.ts", "MAX_PAGES")} at most)`,
  },
  {
    command: "pnpm video",
    // AGENTS.md's "90 at most" there is the frame cap, not a cap on --every.
    phrase: `(${constant("src/lib/video.ts", "FRAME_EVERY_SECONDS")} by default`,
  },
];

describe("AGENTS.md", () => {
  const agents = read("AGENTS.md").replace(/\s+/g, " ");

  it("AGENTS.md states each CLI's default and maximum", () => {
    for (const { command, phrase } of CLIS) {
      expect(
        agents.includes(phrase),
        `${command}: AGENTS.md should state ${phrase}`,
      ).toBe(true);
    }
  });
});
