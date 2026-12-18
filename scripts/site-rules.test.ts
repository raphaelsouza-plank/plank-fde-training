// Turns the site's written rules (site/AGENTS.md) into checks: its product sentence is
// the app's SITE_DESCRIPTION, no file is a client component or imports from outside
// site/src, and site/src/proxy.ts stays, with an empty matcher. Files are read as text:
// src/lib/metadata.ts can't be imported from the scripts project.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.join(import.meta.dirname, "..");
const SITE_SRC = "site/src";
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

/** Files by path from a folder, their text as values. */
type Files = Record<string, string>;

/** The string literal assigned to a constant, or null when there is none. */
export function constantString(source: string, name: string): string | null {
  const match = new RegExp(
    String.raw`\bconst\s+${name}\s*(?::[^=]+)?=\s*("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')`,
  ).exec(source);
  if (!match) return null;
  return match[1].slice(1, -1).replace(/\\(.)/g, "$1");
}

/** The files that declare "use client". */
export function useClientFiles(files: Files): string[] {
  return Object.keys(files)
    .filter((file) => /^\s*["']use client["']/m.test(files[file]))
    .sort();
}

/** Every module specifier a file imports or re-exports, statically or dynamically. */
function specifiers(source: string): string[] {
  const patterns = [
    /\bimport\s+[^'"]*?\bfrom\s*["']([^"']+)["']/g,
    /\bexport\s+[^'"]*?\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  return patterns.flatMap((pattern) =>
    [...source.matchAll(pattern)].map(([, specifier]) => specifier),
  );
}

/**
 * The files with an import that leaves the folder they are read from: a relative path
 * that climbs out of it, or an absolute one. `@/` means site/src, and packages are fine.
 */
export function outsideImports(files: Files): string[] {
  const leaves = (file: string, specifier: string) => {
    if (path.posix.isAbsolute(specifier)) return true;
    if (!specifier.startsWith(".")) return false;
    const target = path.posix.normalize(
      path.posix.join(path.posix.dirname(file), specifier),
    );
    return target === ".." || target.startsWith("../");
  };
  return Object.keys(files)
    .filter((file) =>
      specifiers(files[file]).some((specifier) => leaves(file, specifier)),
    )
    .sort();
}

/** The strings in a proxy's `matcher` array, or null when it has no array matcher. */
export function proxyMatcher(source: string): string[] | null {
  const match = /\bmatcher\s*:\s*\[([^\]]*)\]/.exec(source);
  if (!match) return null;
  return [...match[1].matchAll(/["'`]([^"'`]*)["'`]/g)].map(
    ([, value]) => value,
  );
}

/** The site's code files, by path from site/src. */
function siteFiles(): Files {
  return Object.fromEntries(
    readdirSync(path.join(ROOT, SITE_SRC), {
      recursive: true,
      encoding: "utf8",
    })
      .map((file) => file.split(path.sep).join("/"))
      .filter((file) => /\.(?:[cm]?[jt]sx?)$/.test(file))
      .sort()
      .map((file) => [file, read(`${SITE_SRC}/${file}`)]),
  );
}

describe("the site's rules", () => {
  it("keeps the product sentence the app's", () => {
    const product = constantString(read("site/src/app/page.tsx"), "PRODUCT");
    const description = constantString(
      read("src/lib/metadata.ts"),
      "SITE_DESCRIPTION",
    );
    expect(product).toEqual(expect.any(String));
    expect(description).toEqual(expect.any(String));
    expect(product).toBe(description);
  });

  it("reads string constants as their values", () => {
    expect(constantString('const PRODUCT =\n  "A \\"b\\".";', "PRODUCT")).toBe(
      'A "b".',
    );
    expect(constantString("export const X = 'it\\'s';", "X")).toBe("it's");
    expect(constantString('const PRODUCTS = "no";', "PRODUCT")).toBeNull();
  });

  it("finds client components", () => {
    expect(useClientFiles({ "a.tsx": '"use client"' })).toEqual(["a.tsx"]);
    expect(useClientFiles({ "a.tsx": "'use client';\nexport {}" })).toEqual([
      "a.tsx",
    ]);
    expect(useClientFiles({ "a.tsx": "// a server component" })).toEqual([]);
  });

  it("finds imports that leave the folder", () => {
    expect(
      outsideImports({ "a.tsx": 'import x from "../../../src/lib/x"' }),
    ).toEqual(["a.tsx"]);
    expect(
      outsideImports({
        "app/a.tsx": 'export { x } from "../../lib/x";',
        "app/b.tsx": 'const x = await import("/abs/x");',
        "app/c.tsx": 'import "../d.css";\nimport { y } from "@/lib/y";',
        "app/d.tsx": 'import { NextResponse } from "next/server";',
      }),
    ).toEqual(["app/a.tsx", "app/b.tsx"]);
  });

  it("reads a proxy's matcher", () => {
    expect(proxyMatcher("matcher: ['/x']")).not.toEqual([]);
    expect(proxyMatcher("matcher: ['/x']")).toEqual(["/x"]);
    expect(proxyMatcher("export const config = { matcher: [] };")).toEqual([]);
    expect(proxyMatcher("export const config = {};")).toBeNull();
  });

  it("has no client component", () => {
    expect(useClientFiles(siteFiles())).toEqual([]);
  });

  it("imports nothing from outside site/src", () => {
    expect(outsideImports(siteFiles())).toEqual([]);
  });

  it("keeps its own proxy, with an empty matcher", () => {
    expect(existsSync(path.join(ROOT, SITE_SRC, "proxy.ts"))).toBe(true);
    expect(proxyMatcher(read("site/src/proxy.ts"))).toEqual([]);
  });
});
