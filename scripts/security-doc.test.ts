// Keeps docs/security.md true to the repository: every file, route, decision and test
// it names exists, its roles are the code's, its retention windows are the defaults',
// and it holds no secret or personal detail (D24).
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { ROLES } from "../src/lib/sign-in";

const read = (file: string) => readFileSync(file, "utf8");
const doc = read("docs/security.md");

/** A file path in backticks: folders and an extension, or a dotfile such as `.env.example`. */
const FILE =
  /`(\.?[\w-]+(?:\/[\w.-]+)*\.(?:ts|tsx|md|json|jsonc|toml|yml)|\.env\.example)`/g;
/**
 * An API route in backticks: `/api/chat` (its route.ts), `POST /api/requests` (a route.ts
 * that exports POST), or `/api/admin/` (a folder of routes).
 */
const ROUTE = /`(?:(GET|POST) )?(\/api\/[\w/-]*\w)(\/)?`/g;
const DECISION = /\bD(\d+)\b/g;
/** A test's name, quoted in the doc; one ending in "…" is the start of the name. */
const TEST_NAME = /"([a-z][^"]{15,}?)(…)?"/g;

const decisions = new Set(
  [...read("brain/architecture/decisions.md").matchAll(/^## D(\d+)\. /gm)].map(
    ([, n]) => n,
  ),
);

/** The titles of a test file's tests: `it(` or `test(`, in any quotes. */
const titlesOf = (file: string) =>
  [
    ...read(file).matchAll(
      /\b(?:it|test)\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g,
    ),
  ].map(([, , title]) => title!);

/** Whether the route `text` names is there, with the method it names. */
function routeExists(
  method: string | undefined,
  route: string,
  folder: boolean,
) {
  if (folder) return existsSync(`src/app${route}`);
  const file = `src/app${route}/route.ts`;
  if (!existsSync(file)) return false;
  return (
    !method ||
    new RegExp(
      `export (?:async function ${method}\\b|const \\{[^}]*\\b${method}\\b)`,
    ).test(read(file))
  );
}

/**
 * What `text` names that doesn't exist: a file, a route, a decision, or a test's name
 * missing from the test file named last before it.
 */
function missing(text: string): string[] {
  const files = [...text.matchAll(FILE)];
  const testFileBefore = (index: number) =>
    files.findLast(
      ([, file], i) => /\.test\.tsx?$/.test(file!) && files[i]!.index! < index,
    )?.[1];
  return [
    ...files.map(([, file]) => file!).filter((file) => !existsSync(file)),
    ...[...text.matchAll(ROUTE)]
      .filter(
        ([, method, route, folder]) => !routeExists(method, route!, !!folder),
      )
      .map(([named]) => named.slice(1, -1)),
    ...[...text.matchAll(DECISION)]
      .map(([, n]) => n)
      .filter((n) => !decisions.has(n!))
      .map((n) => `D${n}`),
    ...[...text.matchAll(TEST_NAME)]
      .filter((match) => {
        const [, name, cut] = match;
        const file = testFileBefore(match.index!);
        const titles = file && existsSync(file) ? titlesOf(file) : [];
        return cut
          ? !titles.some((title) => title.startsWith(name!))
          : !titles.includes(name!);
      })
      .map(([quoted]) => quoted),
  ];
}

/** The rows of the table in the section headed `heading`, header and rule left out. */
function rows(heading: string): string[] {
  const section = doc.split(/^## /m).find((s) => s.startsWith(heading))!;
  return section
    .split("\n")
    .filter((line) => line.startsWith("|") && !/^\|\s*-/.test(line))
    .slice(1);
}

describe("docs/security.md", () => {
  it("has who can do what, what's below the model, storage, keys, providers and what isn't built", () => {
    expect([...doc.matchAll(/^## (.+)$/gm)].map(([, h]) => h)).toEqual([
      "Who can do what",
      "Decided below the model",
      "What is stored, where, and for how long",
      "Keys and secrets",
      "The outside providers",
      "Not built yet",
    ]);
  });

  it("names only files, routes, decisions and tests that exist", () => {
    expect(doc.match(FILE)!.length).toBeGreaterThan(20);
    expect(doc.match(TEST_NAME)!.length).toBeGreaterThan(3);
    expect(missing(doc)).toEqual([]);
  });

  it("catches a file, a route, a method, a decision or a test's name that is gone", () => {
    expect(
      missing(
        [
          "`src/lib/gone.ts`",
          "`/api/gone`",
          "`/api/gone/`",
          "`POST /api/health`",
          "D999",
          '`src/lib/tools.test.ts` "refuses a run below the tool\'s role, gone…"',
          // A real name, but of a test in another file than the one named before it.
          '`src/lib/tenancy.test.ts` "refuses a run below the tool\'s role…"',
        ].join(" "),
      ),
    ).toEqual([
      "src/lib/gone.ts",
      "/api/gone",
      "/api/gone/",
      "POST /api/health",
      "D999",
      '"refuses a run below the tool\'s role, gone…"',
      '"refuses a run below the tool\'s role…"',
    ]);
  });

  it("reads test titles from it( and test(, in any quotes", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "security-doc-"));
    const file = path.join(dir, "x.test.ts");
    writeFileSync(
      file,
      "it('one single-quoted test', () => {});\ntest(`one template test`, () => {});\n",
    );
    try {
      expect(titlesOf(file)).toEqual([
        "one single-quoted test",
        "one template test",
      ]);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it("gives a row to someone not signed in and to each role, in the code's order", () => {
    const roles = ROLES.map((role) => role[0]!.toUpperCase() + role.slice(1));
    expect(
      rows("Who can do what").map((line) => line.split("|")[1]!.trim()),
    ).toEqual(["Not signed in", ...roles]);
  });

  it("states every retention window as content/defaults.json sets it", () => {
    const { retention } = JSON.parse(read("content/defaults.json")) as {
      retention: Record<string, number>;
    };
    const rowNames: Record<string, string> = {
      traces: "Traces",
      cacheReads: "Cache reads",
      syncLog: "Ticket sync log",
      documents: "A document's original",
    };
    const stored = rows("What is stored");
    for (const [key, days] of Object.entries(retention)) {
      expect(rowNames[key], `a row for retention.${key}`).toBeDefined();
      const row = stored.find((line) => line.startsWith(`| ${rowNames[key]}`));
      expect(row, key).toContain(`${days} days`);
    }
  });

  it("has no key, token, email address or phone number", () => {
    for (const secret of [
      /sk-ant-|ghp_|github_pat_|phx_|phc_/,
      /wbk_[A-Za-z0-9]{6,}/,
      /[\w.+-]+@[\w-]+\.[\w.]+/,
      /\+?\d[\d\s().-]{8,}\d/,
    ]) {
      expect(doc).not.toMatch(secret);
    }
  });
});
