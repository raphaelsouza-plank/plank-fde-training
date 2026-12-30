// Keeps docs/security.md true to the repository: every file, route, decision and test
// it names exists, its roles are the code's, its retention windows are the defaults',
// and it holds no secret or personal detail (D24).
import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { ROLES } from "../src/lib/sign-in";

const read = (file: string) => readFileSync(file, "utf8");
const doc = read("docs/security.md");

/** A file path in backticks: folders and an extension, or a dotfile such as `.env.example`. */
const FILE =
  /`(\.?[\w-]+(?:\/[\w.-]+)*\.(?:ts|tsx|md|json|jsonc|toml|yml)|\.env\.example)`/g;
/** An API route in backticks, with or without a method: `/api/chat`, `POST /api/requests`. */
const ROUTE = /`(?:GET |POST )?(\/api\/[\w/-]+?)\/?`/g;
const DECISION = /\bD(\d+)\b/g;
/** A test's name, quoted in the doc; one ending in "…" is the start of the name. */
const TEST_NAME = /"([a-z][^"]{15,}?)(…)?"/g;

const decisions = new Set(
  [...read("brain/architecture/decisions.md").matchAll(/^## D(\d+)\. /gm)].map(
    ([, n]) => n,
  ),
);

/** Every test title in the test files `text` names. */
function testTitles(text: string): string[] {
  return [...text.matchAll(FILE)]
    .map(([, file]) => file)
    .filter((file) => /\.test\.tsx?$/.test(file) && existsSync(file))
    .flatMap((file) =>
      [...read(file).matchAll(/\bit\(\s*"((?:[^"\\]|\\.)*)"/g)].map(
        ([, t]) => t,
      ),
    );
}

/** What `text` names that doesn't exist: a file, a route, a decision or a test's name. */
function missing(text: string): string[] {
  const titles = testTitles(text);
  return [
    ...[...text.matchAll(FILE)]
      .map(([, file]) => file)
      .filter((file) => !existsSync(file)),
    ...[...text.matchAll(ROUTE)]
      .map(([, route]) => route)
      .filter((route) => !existsSync(`src/app${route}`)),
    ...[...text.matchAll(DECISION)]
      .map(([, n]) => n)
      .filter((n) => !decisions.has(n))
      .map((n) => `D${n}`),
    ...[...text.matchAll(TEST_NAME)]
      .filter(([, name, cut]) =>
        cut
          ? !titles.some((title) => title.startsWith(name))
          : !titles.includes(name),
      )
      .map(([quoted]) => quoted),
  ];
}

/** The rows of the Markdown table that follows `heading`, as their first cells. */
function firstCells(heading: string): string[] {
  const section = doc.split(/^## /m).find((s) => s.startsWith(heading))!;
  return section
    .split("\n")
    .filter((line) => line.startsWith("|") && !/^\|\s*-/.test(line))
    .slice(1)
    .map((line) => line.split("|")[1]!.trim());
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

  it("catches a file, a route, a decision or a test's name that is gone", () => {
    expect(
      missing(
        [
          "`src/lib/gone.ts`",
          "`/api/gone`",
          "D999",
          '`src/lib/tools.test.ts` "refuses a run below the tool\'s role, gone…"',
        ].join(" "),
      ),
    ).toEqual([
      "src/lib/gone.ts",
      "/api/gone",
      "D999",
      '"refuses a run below the tool\'s role, gone…"',
    ]);
  });

  it("gives a row to someone not signed in and to each role, in the code's order", () => {
    const roles = ROLES.map((role) => role[0]!.toUpperCase() + role.slice(1));
    expect(firstCells("Who can do what")).toEqual(["Not signed in", ...roles]);
  });

  it("states each retention window as content/defaults.json sets it", () => {
    const { retention } = JSON.parse(read("content/defaults.json"));
    const stored = doc
      .split(/^## /m)
      .find((s) => s.startsWith("What is stored"))!;
    const row = (name: string) =>
      stored.split("\n").find((line) => line.startsWith(`| ${name}`)) ?? "";
    expect(row("Traces")).toContain(`${retention.traces} days`);
    expect(row("Cache reads")).toContain(`${retention.cacheReads} days`);
    expect(row("Ticket sync log")).toContain(`${retention.syncLog} days`);
    expect(row("A document's original")).toContain(
      `${retention.documents} days`,
    );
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
