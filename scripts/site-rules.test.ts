// Turns the site's written rules (site/AGENTS.md) into checks: its product sentence is
// the app's SITE_DESCRIPTION with WorkBot as the assistant's name, no file is a client component or imports from outside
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

/**
 * The string literal assigned to a constant, or null when there is none. Only the
 * escapes of a quote or a backslash are decoded; any other throws, so none is misread.
 */
export function constantString(source: string, name: string): string | null {
  const match = new RegExp(
    String.raw`\bconst\s+${name}\s*(?::[^=]+)?=\s*("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')`,
  ).exec(source);
  if (!match) return null;
  return match[1]
    .slice(1, -1)
    .replace(/\\(.)/g, (escape: string, character: string) => {
      if (`"'\\`.includes(character)) return character;
      throw new Error(
        `${name} has the escape ${escape}, which this test doesn't decode`,
      );
    });
}

/** The files that open with "use client", after any comments and whitespace. */
export function useClientFiles(files: Files): string[] {
  const directive = /^(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*["']use client["']/;
  return Object.keys(files)
    .filter((file) => directive.test(files[file]))
    .sort();
}

/**
 * Every module specifier a file imports or re-exports, statically or dynamically; null
 * for a dynamic import or require whose argument isn't a plain string literal, since
 * where it leads can't be read from the text.
 */
function specifiers(source: string): (string | null)[] {
  const patterns = [
    /\bimport\s+[^'"]*?\bfrom\s*["']([^"']+)["']/g,
    /\bexport\s+[^'"]*?\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  const unreadable = /\b(?:import|require)\s*\((?!\s*["'][^"']+["']\s*\))/g;
  return [
    ...patterns.flatMap((pattern) =>
      [...source.matchAll(pattern)].map(([, specifier]) => specifier),
    ),
    ...[...source.matchAll(unreadable)].map(() => null),
  ];
}

/**
 * The files with an import that leaves the folder they are read from: a relative path
 * that climbs out of it, an absolute one, or a dynamic one that isn't a string literal.
 * `@/` means site/src, and packages are fine.
 */
export function outsideImports(files: Files): string[] {
  const leaves = (file: string, specifier: string | null) => {
    if (specifier === null) return true;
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

const files = siteFiles();

describe("the site's rules", () => {
  it("keeps the product sentence the app's", () => {
    const product = constantString(read("site/src/app/page.tsx"), "PRODUCT");
    // The app writes its customer's assistant where the site writes the product's name.
    const description =
      /\bconst SITE_DESCRIPTION = `\$\{SITE_NAME\}([^`$]*)`;/
        .exec(read("src/lib/metadata.ts"))
        ?.at(1) ?? null;
    expect(product).toEqual(expect.any(String));
    expect(description).toEqual(expect.any(String));
    expect(product).toBe(`WorkBot${description}`);
  });

  it("reads string constants as their values", () => {
    expect(constantString('const PRODUCT =\n  "A \\"b\\".";', "PRODUCT")).toBe(
      'A "b".',
    );
    expect(constantString("export const X = 'it\\'s';", "X")).toBe("it's");
    expect(constantString('const X = "a\\\\b";', "X")).toBe("a\\b");
    expect(constantString('const PRODUCTS = "no";', "PRODUCT")).toBeNull();
    expect(() => constantString('const X = "a\\nb";', "X")).toThrow(/escape/);
  });

  it("finds client components", () => {
    expect(useClientFiles({ "a.tsx": '"use client"' })).toEqual(["a.tsx"]);
    expect(useClientFiles({ "a.tsx": "'use client';\nexport {}" })).toEqual([
      "a.tsx",
    ]);
    expect(
      useClientFiles({ "a.tsx": '// first\n/* a\n b */\n"use client";' }),
    ).toEqual(["a.tsx"]);
    expect(
      useClientFiles({
        "a.tsx": "// a server component",
        "b.tsx": 'export {};\n/*\n"use client"\n*/',
        "c.tsx": 'const s = `\n"use client"\n`;',
      }),
    ).toEqual([]);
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
        "app/e.tsx": "const x = await import(`../../${name}`);",
        "app/f.tsx": "const x = require(name);",
        "app/g.tsx": 'const x = await import("./h");',
      }),
    ).toEqual(["app/a.tsx", "app/b.tsx", "app/e.tsx", "app/f.tsx"]);
  });

  it("reads a proxy's matcher", () => {
    expect(proxyMatcher("matcher: ['/x']")).toEqual(["/x"]);
    expect(proxyMatcher("export const config = { matcher: [] };")).toEqual([]);
    expect(proxyMatcher("export const config = {};")).toBeNull();
  });

  it("has no client component", () => {
    expect(useClientFiles(files)).toEqual([]);
  });

  it("imports nothing from outside site/src", () => {
    expect(outsideImports(files)).toEqual([]);
  });

  it("keeps its own proxy, with an empty matcher", () => {
    expect(existsSync(path.join(ROOT, SITE_SRC, "proxy.ts"))).toBe(true);
    expect(proxyMatcher(read("site/src/proxy.ts"))).toEqual([]);
  });
});
