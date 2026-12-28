import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/** Every source file of the app under `folders`, tests left out. */
function sources(...folders: string[]): string[] {
  return folders.flatMap((folder) =>
    readdirSync(folder, { recursive: true })
      .map(String)
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .map((file) => path.join(folder, file)),
  );
}

/** A file's code, its comments left out: what it says, not what it explains. */
function code(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
}

const APP = sources("src/app", "src/components", "src/lib", "src/inngest");

describe("configuration in levels", () => {
  it("writes the assistant's name in no page, component or prompt: it comes from the customer's file", () => {
    // The scraper's user agent names the product to the sites it reads, not the assistant.
    const named = APP.filter(
      (file) => file !== "src/lib/robots.ts" && /WorkBot/.test(code(file)),
    );
    expect(named).toEqual([]);
  });

  it("reads the customer and defaults files only in src/lib/customer.ts and src/lib/settings.ts", () => {
    const readers = APP.filter((file) =>
      /content\/customers|customers\/|defaults\.json|customer\.json/.test(
        code(file),
      ),
    );
    expect(readers.sort()).toEqual([
      "src/lib/customer.ts",
      "src/lib/settings.ts",
    ]);
  });
});
