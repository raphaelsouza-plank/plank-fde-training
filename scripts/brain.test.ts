// Keeps the company brain (brain/) honest: the index lists every note with a Reviewed
// date, the decisions are numbered with a way back, every link resolves, and the
// assistant that answers the customer never reads any of it.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.join(import.meta.dirname, "..");
const BRAIN = path.join(ROOT, "brain");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

/** Every Markdown file under brain/, as a path from brain/. */
const files = readdirSync(BRAIN, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".md"))
  .map((file) => file.split(path.sep).join("/"))
  .sort();
/** The notes the index must list: everything but the index and the archive. */
const notes = files.filter(
  (file) => file !== "README.md" && !file.startsWith("archive/"),
);
const index = read("brain/README.md");

/** The index table's rows, as { note, reviewed }. */
const rows = [
  ...index.matchAll(/^\| \[[^\]]+\]\(([^)]+)\)\s*\|[^|]*\|\s*([^|]*?)\s*\|$/gm),
].map(([, note, reviewed]) => ({ note, reviewed }));

/** GitHub's anchor for a heading. */
const slug = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N} -]/gu, "")
    .replace(/ /g, "-");

describe("the brain's index", () => {
  it("links every note, and only notes that exist", () => {
    expect(rows.map((row) => row.note).sort()).toEqual(notes);
  });

  it("gives each note a Reviewed date that is a real day, not in the future", () => {
    const today = new Date().toISOString().slice(0, 10);
    for (const { note, reviewed } of rows) {
      expect(reviewed, note).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(new Date(`${reviewed}T00:00:00Z`).toISOString().slice(0, 10)).toBe(
        reviewed,
      );
      expect(reviewed <= today, `${note} reviewed ${reviewed}`).toBe(true);
    }
  });

  it("states the retention rule and how to add a note", () => {
    expect(index).toMatch(/## Retention/);
    expect(index).toMatch(
      /90 days past its Reviewed date moves to `archive\/`/,
    );
    expect(index).toMatch(/Decisions are never archived/);
    expect(index).toMatch(/## Adding a note/);
  });
});

describe("the decisions", () => {
  const decisions = read("brain/architecture/decisions.md");
  const entries = decisions.split(/^## /m).slice(1);

  it("are never archived", () => {
    expect(files).toContain("architecture/decisions.md");
    expect(files.filter((file) => file.includes("decisions"))).toEqual([
      "architecture/decisions.md",
    ]);
  });

  it("are numbered D1, D2, … in order, each with its ticket and what reverses it", () => {
    expect(entries.length).toBeGreaterThan(0);
    entries.forEach((entry, i) => {
      expect(entry, entry.split("\n")[0]).toMatch(
        new RegExp(`^D${i + 1}\\. \\S`),
      );
      expect(entry, `D${i + 1}`).toMatch(/\*\*Decision:\*\* \S/);
      expect(entry, `D${i + 1}`).toMatch(/\*\*Ticket:\*\* \S/);
      expect(entry, `D${i + 1}`).toMatch(/\*\*To reverse:\*\* \S/);
    });
  });
});

describe("the brain's links", () => {
  it("each point to a file that exists, and an anchor to a heading in it", () => {
    for (const file of files) {
      const text = read(`brain/${file}`);
      for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^[a-z]+:/.test(target)) continue;
        const [linked, anchor] = target.split("#");
        const resolved = linked
          ? path.join(BRAIN, path.dirname(file), linked)
          : path.join(BRAIN, file);
        expect(existsSync(resolved), `${file} links ${target}`).toBe(true);
        if (anchor) {
          const headings = [
            ...readFileSync(resolved, "utf8").matchAll(/^#+ (.+)$/gm),
          ].map(([, heading]) => slug(heading));
          expect(headings, `${file} links ${target}`).toContain(anchor);
        }
      }
    }
  });
});

describe("the assistant", () => {
  it("never reads the brain: no app, terminal or server code names it", () => {
    // The chat, the knowledge tools and the search index all live in src/ and read
    // content/knowledge/ through src/lib/knowledge.ts; the terminal and MCP servers load
    // the same modules.
    const grep = spawnSync(
      "git",
      ["grep", "-l", "-i", "-w", "brain", "--", "src", "cli", "mcp"],
      { cwd: ROOT, encoding: "utf8" },
    );
    // git grep exits 1 when nothing matches, 0 with a match, more on an error.
    expect(grep.status, grep.stderr).toBe(1);
    expect(grep.stdout).toBe("");
  });

  it("answers from content/knowledge/, which links nothing in the brain", () => {
    expect(read("src/lib/knowledge.ts")).toMatch(
      /path\.join\(process\.cwd\(\), "content", "knowledge", section\)/,
    );
    for (const file of readdirSync(path.join(ROOT, "content/knowledge"), {
      recursive: true,
      encoding: "utf8",
    }).filter((name) => name.endsWith(".md"))) {
      expect(read(`content/knowledge/${file}`), file).not.toMatch(/brain\//);
    }
  });
});

describe("AGENTS.md", () => {
  it("has a Company brain section: read the index first, cite the note, and the knowledge base is another audience", () => {
    const section = read("AGENTS.md")
      .split(/^## /m)
      .find((part) => part.startsWith("Company brain\n"));
    expect(section).toBeDefined();
    expect(section).toMatch(/Read the index first/);
    expect(section).toMatch(/brain\/README\.md/);
    expect(section).toMatch(/Cite the note you relied on/);
    expect(section).toMatch(/`content\/knowledge\/` holds the customer's own/);
  });
});
