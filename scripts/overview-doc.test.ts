// docs/overview.md, written by /overview: its 8 sections in order, every path it names is
// in the repository, every decision it cites is in the brain, and it holds no ticket id or
// emoji.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

const SECTIONS = [
  "WorkBot in one paragraph",
  "What a person can do",
  "How it fits together",
  "The map of the repository",
  "The key decisions",
  "Safety and cost",
  "How it is built",
  "What is not built yet",
];

/** A repository path in backticks: no leading slash (that is a page), no spaces. */
const PATH = /^\.?[\w-]+(\.\w+)?(\/[\w.-]+)*\/?$/;
/** The folders the map of the repository must name, as /overview's skill lists them. */
const FOLDERS = [
  "src/app/",
  "src/lib/",
  "src/components/",
  "src/inngest/",
  "cli/",
  "mcp/",
  "site/",
  "content/",
  "brain/",
  "docs/",
  ".claude/",
  "scripts/",
  "e2e/",
];

/** A heading's anchor, as GitHub makes it. */
const slug = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .replace(/ /g, "-");

/** The text of one `## ` section of the doc. */
const section = (doc: string, title: string) =>
  doc.split(/^## /m).find((part) => part.startsWith(`${title}\n`)) ?? "";

describe("docs/overview.md", () => {
  const doc = read("docs/overview.md");

  it("has the 8 sections, in order", () => {
    expect([...doc.matchAll(/^## (.+)$/gm)].map(([, title]) => title)).toEqual(
      SECTIONS,
    );
  });

  it("names only paths that exist", () => {
    const paths = [...doc.matchAll(/`([^`\n]+)`/g)]
      .map(([, text]) => text)
      .filter((text) => PATH.test(text) && /[/.]/.test(text));
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) expect(existsSync(path), path).toBe(true);
  });

  it("names the terminal's document, web and video tools, and the console's assistant", () => {
    const can = section(doc, "What a person can do");
    for (const name of [
      "pnpm chat",
      "pnpm extract",
      "pnpm scrape",
      "pnpm browse",
      "pnpm video",
      "/admin/assistant",
    ])
      expect(can, name).toContain(`\`${name}\``);
  });

  it("maps every required folder", () => {
    const map = section(doc, "The map of the repository");
    for (const folder of FOLDERS) expect(map, folder).toContain(`\`${folder}`);
  });

  it("lists 8 to 10 key decisions", () => {
    const bullets = section(doc, "The key decisions").match(/^- \*\*/gm) ?? [];
    expect(bullets.length).toBeGreaterThanOrEqual(8);
    expect(bullets.length).toBeLessThanOrEqual(10);
  });

  it("cites each decision beside a word of its title", () => {
    const titles = new Map(
      [
        ...read("brain/architecture/decisions.md").matchAll(
          /^## (D\d+)\. (.+)$/gm,
        ),
      ].map(([, d, title]) => [d, title.toLowerCase()]),
    );
    // Each bullet or paragraph that cites a decision shares a word of 5 letters or more
    // with that decision's title, so a wrong number is caught.
    for (const chunk of doc.split(/\n(?=- )|\n\n/)) {
      for (const [d] of chunk.matchAll(/\bD\d+\b/g)) {
        const title = titles.get(d);
        expect(title, d).toBeDefined();
        const words = title!.match(/[\p{L}']{5,}/gu) ?? [];
        expect(
          words.some((word) => chunk.toLowerCase().includes(word)),
          `${d} (${title}) in: ${chunk.slice(0, 80)}`,
        ).toBe(true);
      }
    }
  });

  it("links only to files and headings that exist", () => {
    for (const [, target] of doc.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:/.test(target)) continue;
      const [file, anchor] = target.split("#");
      const resolved = path.join("docs", file);
      expect(existsSync(resolved), target).toBe(true);
      if (anchor) {
        const headings = [...read(resolved).matchAll(/^#+ (.+)$/gm)].map(
          ([, heading]) => slug(heading),
        );
        expect(headings, target).toContain(anchor);
      }
    }
  });

  it("holds no ticket id or emoji, and is shorter than the plain-words guide", () => {
    expect(doc).not.toMatch(/\bWB-\d+/);
    expect(doc).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(doc.split("\n").length).toBeLessThan(
      read("docs/explain-like-five.md").split("\n").length,
    );
  });
});
