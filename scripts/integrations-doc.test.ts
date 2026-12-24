// The comparison of the ticketing routes in docs/integrations.md: every entry says where it
// came from, only the route WorkBot ran is measured, and D20 records the choice.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

const DIMENSIONS = [
  "Time to a first call",
  "Per-user auth",
  "Schema control",
  "What breaks when a token expires",
  "Coverage of GitHub issues",
  "Cost",
];
const ROUTES = ["GitHub's remote MCP server (built)", "Composio", "Nango"];
const SOURCE = /^\*\*(Measured|From documentation|Unknown):\*\* \S/;
/** What WorkBot ran: the live test, its issues, the sync, and the invalid-token call. */
const RAN =
  /pnpm test:live -t "GitHub tickets"|#251|#253|live runs|read-only sync|56 of 56|invalid[- ]token/;

function comparison() {
  const doc = read("docs/integrations.md");
  const section = doc.slice(
    doc.indexOf("## The 3 routes compared"),
    doc.indexOf("## The choice"),
  );
  const rows = section
    .split("\n")
    .filter((line) => line.startsWith("| "))
    .map((line) =>
      line
        .slice(2, -2)
        .split(" | ")
        .map((cell) => cell.trim()),
    );
  return { doc, header: rows[0], body: rows.slice(2) };
}

describe("the comparison in docs/integrations.md", () => {
  const { doc, header, body } = comparison();

  it("compares the 3 routes on the 6 dimensions", () => {
    expect(header).toEqual(["Dimension", ...ROUTES]);
    expect(body.map(([dimension]) => dimension)).toEqual(DIMENSIONS);
    for (const row of body) expect(row).toHaveLength(4);
  });

  it("marks every entry measured, from documentation or unknown", () => {
    for (const [dimension, ...cells] of body) {
      cells.forEach((cell, i) =>
        expect(cell, `${ROUTES[i]}, ${dimension}`).toMatch(SOURCE),
      );
    }
  });

  it("measures only what WorkBot ran, and gives each page read", () => {
    for (const [dimension, github, ...platforms] of body) {
      expect(github, dimension).toMatch(/^\*\*Measured:\*\*/);
      expect(github, dimension).toMatch(RAN);
      for (const cell of platforms) {
        expect(cell, dimension).not.toMatch(/\*\*Measured:\*\*/);
        expect(cell, dimension).toMatch(
          /\]\(https:\/\/(docs\.composio\.dev|composio\.dev|nango\.dev|www\.nango\.dev)\//,
        );
      }
    }
  });

  it("names the choice, its reasons and when to look again", () => {
    expect(doc).toMatch(/## The choice\n\nGitHub's own MCP server/);
    expect(doc).toMatch(/for 3 reasons:/);
    expect(doc).toMatch(/\*\*When to look again:\*\*/);
  });
});

describe("decision D20", () => {
  const decisions = read("brain/architecture/decisions.md");
  const d20 = decisions.slice(decisions.indexOf("## D20."));

  it("is the last decision, and says what was turned down and when to revisit", () => {
    expect(d20).toMatch(/^## D20\. /);
    expect(d20.slice(1)).not.toMatch(/^## D/m);
    for (const field of ["Turned down", "Price", "Revisit"])
      expect(d20).toMatch(new RegExp(`\\*\\*${field}:\\*\\* \\S`));
    expect(d20).toMatch(/Composio/);
    expect(d20).toMatch(/Nango/);
  });

  it("is cited where the route is described", () => {
    expect(read("docs/architecture.md")).toMatch(
      /GitHub's remote MCP server, with a sync of our own \(D20\)/,
    );
    expect(read("AGENTS.md")).toMatch(/\*\*Tickets: terminal only\.\*\*/);
    expect(read("README.md")).toMatch(/`GITHUB_TOKEN`.*\n?.*`GITHUB_REPO`/);
  });
});
