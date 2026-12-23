import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { EvalError } from "./eval-cases";
import { parseScoreboard, type Run } from "./eval-gate";

/**
 * What /admin/evals reads from the repository's files, each checked where it is read:
 * the scoreboard's runs, the fleet's numbers (`node scripts/fleet.mjs report --json`
 * writes them) and the framework comparison's table in docs/frameworks.md. A file that
 * isn't there yet reads as nothing; a malformed one throws an EvalError naming it.
 */

export const FLEET_FILE = "content/eval/fleet.json";
export const FRAMEWORKS_FILE = "docs/frameworks.md";

/** The fleet's numbers, as fleetNumbers in scripts/fleet.mjs writes them. */
export const FleetSchema = z.strictObject({
  at: z.iso.datetime(),
  tasks: z.int().nonnegative(),
  merged: z.int().nonnegative(),
  person: z.int().nonnegative(),
  failed: z.int().nonnegative(),
  closed: z.int().nonnegative(),
  mergesPerHour: z.number().nonnegative().nullable(),
  mergeMinutes: z.int().nonnegative().nullable(),
  reverts: z.int().nonnegative(),
  reverted: z.array(z.int().positive()),
  briefToMerge: z
    .strictObject({
      median: z.int().nonnegative(),
      p90: z.int().nonnegative(),
      merges: z.int().positive(),
    })
    .nullable(),
});
export type Fleet = z.infer<typeof FleetSchema>;

/** A Markdown table: its header's cells and each row's. */
export type Table = { header: string[]; rows: string[][] };

/**
 * A file, or null when it isn't there. Each caller names its own path in fixed
 * segments, so the build traces those 3 files and not the whole project.
 */
async function read(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** The scoreboard's runs, oldest first; none before the first is recorded. */
export async function scoreboard(): Promise<Run[]> {
  const text = await read(
    path.join(process.cwd(), "content", "eval", "scoreboard.jsonl"),
  );
  return text === null ? [] : parseScoreboard(text);
}

/** The fleet's numbers, checked; anything else throws an EvalError naming the file. */
export function parseFleet(text: string): Fleet {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new EvalError(`${FLEET_FILE} isn't JSON.`);
  }
  const fleet = FleetSchema.safeParse(value);
  if (!fleet.success) {
    throw new EvalError(
      `${FLEET_FILE}: ${fleet.error.issues.map((i) => `${i.path.join(".") || "file"} ${i.message}`).join("; ")}.`,
    );
  }
  return fleet.data;
}

/** The fleet's last report, or null before `report --json` first writes it. */
export async function fleet(): Promise<Fleet | null> {
  const text = await read(
    path.join(process.cwd(), "content", "eval", "fleet.json"),
  );
  return text === null ? null : parseFleet(text);
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());

/**
 * The framework comparison: the table whose header starts with a Framework cell and
 * has a Cost a run column (the averages, not the runs). Throws an EvalError when there
 * is none, or a row's cells don't match its header.
 */
export function parseComparison(markdown: string): Table {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => {
    const header = cells(line);
    return (
      line.trim().startsWith("|") &&
      header[0] === "Framework" &&
      header.includes("Cost a run")
    );
  });
  if (start === -1) {
    throw new EvalError(
      `${FRAMEWORKS_FILE} has no table starting with a Framework column and a Cost a run column.`,
    );
  }
  const header = cells(lines[start]!);
  const rows: string[][] = [];
  for (const [offset, line] of lines.slice(start + 2).entries()) {
    if (!line.trim().startsWith("|")) break;
    const row = cells(line);
    if (row.length !== header.length) {
      throw new EvalError(
        `${FRAMEWORKS_FILE} line ${start + 3 + offset} has ${row.length} cells; its table's header has ${header.length}.`,
      );
    }
    rows.push(row);
  }
  if (rows.length === 0) {
    throw new EvalError(`${FRAMEWORKS_FILE}'s comparison table has no rows.`);
  }
  return { header, rows };
}

/** The framework comparison from docs/frameworks.md, or null without the file. */
export async function comparison(): Promise<Table | null> {
  const text = await read(path.join(process.cwd(), "docs", "frameworks.md"));
  return text === null ? null : parseComparison(text);
}
