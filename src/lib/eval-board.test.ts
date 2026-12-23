import { readFileSync } from "node:fs";

import path from "node:path";

import { describe, expect, it } from "vitest";

import { FLEET_FILE as WRITTEN } from "../../scripts/fleet.mjs";

import {
  comparison,
  FLEET_FILE,
  FRAMEWORKS_FILE,
  parseComparison,
  parseFleet,
  scoreboard,
} from "./eval-board";

/** What `node scripts/fleet.mjs report --json` writes, as scripts/fleet.test.ts pins it. */
const FLEET = {
  at: "2026-12-18T12:00:00.000Z",
  tasks: 11,
  merged: 10,
  person: 0,
  failed: 0,
  closed: 0,
  mergesPerHour: 3,
  mergeMinutes: 200,
  reverts: 1,
  reverted: [11],
  briefToMerge: { median: 70, p90: 110, merges: 10 },
};

describe("parseFleet", () => {
  it("reads the file report --json writes", () => {
    expect(WRITTEN).toBe(path.join(process.cwd(), FLEET_FILE));
  });

  it("reads the fleet's numbers, and nothing merged yet as nulls", () => {
    expect(parseFleet(JSON.stringify(FLEET))).toEqual(FLEET);
    const none = { ...FLEET, mergesPerHour: null, mergeMinutes: null };
    expect(
      parseFleet(JSON.stringify({ ...none, briefToMerge: null })),
    ).toMatchObject({ briefToMerge: null, mergesPerHour: null });
  });

  it.each([
    ["{", /fleet.json isn't JSON/],
    [JSON.stringify({ ...FLEET, merged: -1 }), /merged/],
    [JSON.stringify({ ...FLEET, extra: true }), /extra/],
    [JSON.stringify({ ...FLEET, at: "yesterday" }), /at/],
  ])("refuses a malformed file, naming it: %s", (text, message) => {
    expect(() => parseFleet(text)).toThrow(message);
    expect(() => parseFleet(text)).toThrow(/content\/eval\/fleet.json/);
  });
});

describe("parseComparison", () => {
  it("reads the averages table of docs/frameworks.md, a row per framework", async () => {
    const table = await comparison();
    expect(table?.header.slice(0, 3)).toEqual([
      "Framework",
      "Time a run",
      "Tool calls a run",
    ]);
    expect(table?.header).toContain("Cost a run");
    expect(table?.rows.map((row) => row[0])).toEqual([
      "LangGraph.js",
      "Claude Agent SDK",
      "OpenAI Agents SDK",
    ]);
    // The same as parsing the file directly.
    expect(parseComparison(readFileSync(FRAMEWORKS_FILE, "utf8"))).toEqual(
      table,
    );
  });

  it("refuses a file without the table, a row that doesn't fit its header, or no rows", () => {
    expect(() =>
      parseComparison("# Frameworks\n\n| Topic | Framework |\n| - | - |"),
    ).toThrow(/no table starting with a Framework column/);
    expect(() =>
      parseComparison(
        "| Framework | Cost a run |\n| - | - |\n| LangGraph | $1 | extra |",
      ),
    ).toThrow(/line 3 has 3 cells; its table's header has 2/);
    expect(() =>
      parseComparison("| Framework | Cost a run |\n| - | - |\n\nText."),
    ).toThrow(/has no rows/);
  });
});

describe("scoreboard", () => {
  it("reads the repository's scoreboard, every line checked", async () => {
    const runs = await scoreboard();
    expect(Array.isArray(runs)).toBe(true);
    for (const run of runs) expect(run.commit).toMatch(/^[0-9a-f]{40}$/);
  });
});
